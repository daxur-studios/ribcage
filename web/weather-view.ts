/**
 * Purpose: draws the wind and the water acting on a megastructure: streaks blown along, and a sea with its swells.
 * Value: one drawing for every megastructure page. The sea is the same surface the engine drags with.
 * Notes: the streaks are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter, type MegaCrash } from '../src/mega-crash.ts';
import { Water } from '../src/water.ts';

/** Scene units to a metre. */
const UNIT = 0.01;
const GRID = 180, STREAKS = 500;
/** Half the width and the height of the air the streaks fill, scene units. */
const WIDE = 18, HIGH = 9;

class WeatherView {
  readonly group = new T.Group();
  readonly #sea: T.Mesh<T.PlaneGeometry>;
  readonly #still: Float32Array;
  readonly #streaks: T.InstancedMesh;
  readonly #at: Float32Array;

  constructor() {
    const surface = new T.PlaneGeometry(2, 2, GRID, GRID).rotateX(-Math.PI / 2), p = surface.getAttribute('position').array as Float32Array;
    // Fine near the structure, and stretched to the horizon.
    for (let i = 0; i < p.length; i++) if (i % 3 !== 1) p[i] = 40 * p[i]! + 260 * p[i]! ** 7;
    this.#still = p.slice();
    this.#sea = new T.Mesh(surface, new T.MeshStandardMaterial({ color: 0x1d5f78, roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.88 }));
    this.#sea.frustumCulled = false;
    this.#sea.receiveShadow = true;
    this.#streaks = new T.InstancedMesh(new T.BoxGeometry(1, 0.008, 0.008), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4, depthWrite: false }), STREAKS);
    this.#streaks.frustumCulled = false;
    this.#at = Float32Array.from({ length: STREAKS * 3 }, (_, i) => i % 3 === 1 ? scatter(i) * HIGH : (scatter(i) * 2 - 1) * WIDE);
    this.group.add(this.#sea, this.#streaks);
  }

  /** `part` is how far between the last step and this one, 0 to 1; `dt` the simulated time since the last call, s. */
  update(sim: MegaCrash, part: number, dt: number): void {
    const level = sim.seaLevel;
    this.#sea.visible = level !== null;
    if (level !== null) this.#swell(sim, level, part);
    const [x, z] = sim.windNow, speed = Math.hypot(x, z);
    this.#streaks.visible = speed > 1;
    if (speed <= 1) return;
    const at = this.#at, m = new T.Matrix4().makeRotationY(Math.atan2(-z, x)).scale(new T.Vector3(speed * 0.012, 1, 1));
    const wrap = (v: number): number => v - 2 * WIDE * Math.floor((v + WIDE) / (2 * WIDE));
    for (let i = 0; i < STREAKS; i++) {
      at[i * 3] = wrap(at[i * 3]! + x * dt * UNIT);
      at[i * 3 + 2] = wrap(at[i * 3 + 2]! + z * dt * UNIT);
      this.#streaks.setMatrixAt(i, m.setPosition(at[i * 3]!, at[i * 3 + 1]!, at[i * 3 + 2]!));
    }
    this.#streaks.instanceMatrix.needsUpdate = true;
  }

  /** The engine's own surface: each point rides a circle, so no search is needed to draw it. */
  #swell(sim: MegaCrash, level: number, part: number): void {
    const { scale } = sim, metre = UNIT * scale, water = new Water(), step = Number(sim.world.stepCount) - 1 + part;
    water.set(level / scale);
    for (const s of sim.swells) water.addWave(s.x, s.z, s.length / scale, s.height * sim.swelling / 2 / scale, s.steepness);
    const geometry = this.#sea.geometry, p = geometry.getAttribute('position'), n = geometry.getAttribute('normal'), still = this.#still;
    for (let i = 0; i < p.count; i++) {
      const x = still[i * 3]!, z = still[i * 3 + 2]!, far = Math.max(Math.abs(x), Math.abs(z)), share = Math.max(0, Math.min(1, (70 - far) / 30));
      let dx = 0, dy = 0, dz = 0, sx = 0, sz = 0;
      if (share) for (const w of water.waves) {
        const angle = w.k * (w.dx * x + w.dz * z) / metre - w.omega * (step % w.period) / 60, a = w.amp * share, s = Math.sin(angle), c = Math.cos(angle);
        dx -= w.q * a * w.dx * s; dz -= w.q * a * w.dz * s; dy += a * c;
        sx += a * w.k * w.dx * s; sz += a * w.k * w.dz * s;
      }
      p.setXYZ(i, x + dx * metre, level * UNIT + dy * metre, z + dz * metre);
      const l = Math.hypot(sx, 1, sz);
      n.setXYZ(i, sx / l, 1 / l, sz / l);
    }
    p.needsUpdate = n.needsUpdate = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const m of [this.#sea, this.#streaks]) { m.geometry.dispose(); (m.material as T.Material).dispose(); }
    this.#streaks.dispose();
  }
}

/** The weather every megastructure page offers. Wind speeds are sustained, m/s, and gust by 30%. */
const WEATHER = {
  hurricane: { label: 'Hurricane', wind: 80, said: 'Hurricane: 80 m/s wind.' },
  violent: { label: 'Violent wind', wind: 160, said: 'Violent wind: 160 m/s, more than the strongest tornado measured.' },
  extreme: { label: 'Extreme wind', wind: 220, said: 'Extreme wind: 220 m/s, beyond any storm on Earth.' },
  flood: { label: 'Flood', wind: 0, said: 'Flood: 60 m of water with 40 m waves.' },
} as const;
type Weather = keyof typeof WEATHER;
const GUST = 0.3, FLOOD = 60;
/** The same button for something afloat: the water keeps its level and waves build. */
const AFLOAT = { label: 'High waves', said: 'Waves 12 m high.' };
const HEAD_SEA = [{ x: 1, z: 0.2, length: 250, height: 12, steepness: 0.5 }];
const SWELLS = [{ x: 0.3, z: 1, length: 600, height: 30, steepness: 0.6 }, { x: -0.5, z: 1, length: 260, height: 10, steepness: 0.6 }];

/** The weather buttons, put before `spot`, and what they bring. A flood and a wind can come together, and with anything else. */
export class Skies {
  readonly #scene: T.Scene;
  readonly #on = new Set<Weather>();
  readonly #buttons = new Map<Weather, HTMLButtonElement>();
  #view: WeatherView | null = null;

  /** `sim` gives the structure standing now; it is asked at each press. */
  constructor(scene: T.Scene, spot: Element, sim: () => MegaCrash) {
    this.#scene = scene;
    const group = document.createElement('div');
    for (const kind of Object.keys(WEATHER) as Weather[]) {
      if (kind === 'flood' && sim().airborne) continue;
      const b = document.createElement('button');
      b.textContent = kind === 'flood' && sim().floating ? AFLOAT.label : WEATHER[kind].label;
      b.onclick = () => this.#toggle(kind, sim());
      this.#buttons.set(kind, b);
      group.append(b);
    }
    this.#press();
    spot.before(group);
  }

  get said(): string { return [...this.#on].map(k => (k === 'flood' && this.#floating ? AFLOAT : WEATHER[k]).said + ' ').join(''); }
  #floating = false;

  #press(): void { for (const [kind, b] of this.#buttons) b.setAttribute('aria-pressed', String(this.#on.has(kind))); }

  #toggle(kind: Weather, sim: MegaCrash): void {
    const on = !this.#on.has(kind);
    this.#floating = sim.floating;
    if (kind === 'flood' && sim.floating) sim.flood(sim.seaLevel!, on ? HEAD_SEA : []);
    else if (kind === 'flood') sim.flood(on ? FLOOD : 0, on ? SWELLS : []);
    else {
      for (const k of ['hurricane', 'violent', 'extreme'] as const) this.#on.delete(k);
      sim.wind(0, on ? WEATHER[kind].wind : 0, on ? GUST : 0);
    }
    if (on) this.#on.add(kind); else this.#on.delete(kind);
    this.#press();
    this.#show();
  }

  #show(): void { if (!this.#view) this.#scene.add((this.#view = new WeatherView()).group); }

  /** Clears the sky, for a structure built afresh. */
  reset(): void {
    this.#view?.dispose();
    this.#view = null;
    this.#on.clear();
    this.#press();
  }

  /** See `WeatherView.update`. */
  update(sim: MegaCrash, part: number, dt: number): void {
    if (sim.floating) this.#show();
    this.#view?.update(sim, part, dt);
  }
}
