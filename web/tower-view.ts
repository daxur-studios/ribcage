/**
 * Purpose: draws a TowerCrash, a unit to 100 m: glass on the four faces and the roof, the columns, loose panes and dust.
 * Value: about 250 real joints carry 4,000 panes, so the fall reads as a tower and not as a frame.
 * Notes: panes let go beside beams that really broke. Loose panes and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import { ROUND, STOREYS, at, type TowerCrash } from '../src/tower-crash.ts';
import { Dust, RubbleMesh, canvas, groundMap } from './wreck-view.ts';

export const UNIT = 0.01;
/** Panes per bay and storey, each way. */
const FINE = 4;
/** The faces, then the roof as three strips from one side to the other. */
const CELLS = STOREYS * ROUND + 3;
const PANES = CELLS * FINE * FINE;

/** Joints at the corners of a cell, going round it. */
function corners(c: number): [number, number, number, number] {
  if (c < STOREYS * ROUND) {
    const i = Math.floor(c / ROUND), k = c % ROUND;
    return [at(i, k), at(i, k + 1), at(i + 1, k + 1), at(i + 1, k)];
  }
  // Across the roof: the south face's joints and their opposites on the north.
  const s = c - STOREYS * ROUND;
  return [at(STOREYS, s), at(STOREYS, s + 1), at(STOREYS, 8 - s), at(STOREYS, 9 - s)];
}

export class TowerView {
  readonly group = new T.Group();
  readonly #panes = new Float32Array(PANES * 12);
  readonly #geometry = new T.BufferGeometry();
  readonly #loose = new Uint8Array(PANES);
  readonly #speed = new Float32Array(PANES * 3);
  readonly #spin = new Float32Array(PANES);
  readonly #gone = new Uint8Array(CELLS);
  readonly #cellsOf: number[][];
  readonly #girders: T.InstancedMesh;
  readonly #glass: T.Mesh;
  readonly #dust = new Dust(UNIT, 3);
  readonly #rubble = new RubbleMesh(UNIT, 0.35);
  #seed = 1;
  /** Shows the live beams, coloured by load, in place of the glass. */
  structure = false;

  constructor(sim: TowerCrash) {
    const uv = new Float32Array(PANES * 8), index = new Uint32Array(PANES * 6);
    for (let p = 0; p < PANES; p++) {
      uv.set([0, 0, 1, 0, 1, 1, 0, 1], p * 8);
      index.set([p * 4, p * 4 + 1, p * 4 + 2, p * 4, p * 4 + 2, p * 4 + 3], p * 6);
    }
    this.#geometry.setAttribute('position', new T.BufferAttribute(this.#panes, 3).setUsage(T.DynamicDrawUsage));
    this.#geometry.setAttribute('uv', new T.BufferAttribute(uv, 2));
    this.#geometry.setIndex(new T.BufferAttribute(index, 1));
    const window_ = canvas(64, 64, g => {
      g.fillStyle = '#c3c8cc'; g.fillRect(0, 0, 64, 64);
      const sky = g.createLinearGradient(0, 0, 40, 64);
      sky.addColorStop(0, '#7fa9c4'); sky.addColorStop(1, '#27455f');
      g.fillStyle = sky; g.fillRect(3, 9, 58, 52);
      g.fillStyle = '#9fb3c0'; g.fillRect(31, 9, 2, 52);
    });
    this.#glass = new T.Mesh(this.#geometry, new T.MeshStandardMaterial({ map: window_, side: T.DoubleSide, flatShading: true, roughness: 0.3, metalness: 0.45 }));
    this.#glass.frustumCulled = false;
    this.#glass.castShadow = this.#glass.receiveShadow = true;

    this.#cellsOf = sim.hull.beams.map(() => []);
    const byPair = new Map<string, number>();
    const key = (a: number, b: number): string => a < b ? `${a},${b}` : `${b},${a}`;
    sim.hull.beams.forEach((b, n) => byPair.set(key(b.a, b.b), n));
    for (let c = 0; c < CELLS; c++) {
      const [a, b, d, e] = corners(c);
      for (const [p, q] of [[a, b], [b, d], [d, e], [e, a], [a, d], [b, e]] as const) {
        const n = byPair.get(key(p, q));
        if (n !== undefined) this.#cellsOf[n]!.push(c);
      }
    }

    this.#girders = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0, 0.5), new T.MeshStandardMaterial({ roughness: 0.7, metalness: 0.2 }), sim.hull.beams.length);
    this.#girders.frustumCulled = false;
    this.#girders.castShadow = true;

    const ground = groundMap();
    ground.repeat.set(30, 30);
    const plain = new T.Mesh(new T.PlaneGeometry(600, 600).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
    plain.receiveShadow = true;
    this.group.add(this.#glass, this.#girders, this.#dust.mesh, plain, this.#rubble.mesh);
  }

  #random(): number { return scatter(this.#seed++); }

  /** Lets go of panes beside broken beams, and raises dust. Call after every step. */
  sample(sim: TowerCrash): void {
    const p = sim.pos, w = sim.was;
    for (const n of sim.fresh) {
      const { a, b } = sim.hull.beams[n]!;
      for (const c of this.#cellsOf[n]!) this.#release(sim, c, 0.35);
      if (this.#cellsOf[n]!.length && this.#random() < 0.5) this.#dust.emit(
        (p[a * 3]! + p[b * 3]!) / 2, (p[a * 3 + 1]! + p[b * 3 + 1]!) / 2, (p[a * 3 + 2]! + p[b * 3 + 2]!) / 2,
        0, 4, 0, 25 + 20 * this.#random(), 6 + 6 * this.#random(), false);
    }
    const far = (at_: Float64Array, a: number, b: number): number => Math.hypot(at_[a * 3]! - at_[b * 3]!, at_[a * 3 + 1]! - at_[b * 3 + 1]!, at_[a * 3 + 2]! - at_[b * 3 + 2]!);
    for (let c = 0; c < CELLS; c++) {
      if (this.#gone[c]) continue;
      const [a, b, d, e] = corners(c);
      // Glass is not rubber.
      if ([[a, b], [b, d], [d, e], [e, a], [a, d], [b, e]].some(([i, j]) => far(sim.pos, i!, j!) > 1.12 * far(sim.hull.nodes, i!, j!))) {
        this.#gone[c] = 1;
        this.#release(sim, c, 1);
      }
    }
    if (!sim.impact) return;
    for (let n = 0; n < p.length / 3; n++) {
      if (sim.settled[n] || p[n * 3 + 1]! > sim.rest[n]! + 30 + sim.groundAt(p[n * 3]!, p[n * 3 + 2]!)) continue;
      const vx = (p[n * 3]! - w[n * 3]!) / sim.dt, vy = (p[n * 3 + 1]! - w[n * 3 + 1]!) / sim.dt, vz = (p[n * 3 + 2]! - w[n * 3 + 2]!) / sim.dt;
      const speed = Math.hypot(vx, vy, vz);
      if (speed < 8 || this.#random() > speed / 200) continue;
      const a = this.#random() * 6.283, out = 10 + 0.5 * speed * this.#random();
      this.#dust.emit(p[n * 3]!, 20, p[n * 3 + 2]!, vx * 0.3 + out * Math.cos(a), 4 + 0.2 * speed * this.#random(), vz * 0.3 + out * Math.sin(a), 35 + 45 * this.#random(), 10 + 14 * this.#random(), false);
    }
  }

  /** Lets each pane of a cell go with this chance. */
  #release(sim: TowerCrash, c: number, chance: number): void {
    const joints = corners(c);
    for (let k = 0; k < FINE * FINE; k++) {
      const pane = c * FINE * FINE + k;
      if (this.#loose[pane] || this.#random() >= chance) continue;
      this.#loose[pane] = 1;
      for (let q = 0; q < 3; q++) {
        let v = 0;
        for (const n of joints) v += (sim.pos[n * 3 + q]! - sim.was[n * 3 + q]!) / sim.dt / 4;
        this.#speed[pane * 3 + q] = v + (this.#random() - 0.5) * 14;
      }
      this.#spin[pane] = (this.#random() - 0.5) * 4;
    }
  }

  /** A loose pane falls, turning about its upright middle line, and lies where it lands. */
  #fall(sim: TowerCrash, pane: number, dt: number): void {
    const s = this.#panes, o = pane * 12, v = this.#speed, q = pane * 3;
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) { x += s[o + k * 3]! / 4; y += s[o + k * 3 + 1]! / 4; z += s[o + k * 3 + 2]! / 4; }
    v[q + 1]! -= 9.81 * dt;
    const floor = (sim.groundAt(x / UNIT, z / UNIT) + 1 + 6 * scatter(pane)) * UNIT, down = y + v[q + 1]! * dt * UNIT <= floor;
    const dy = down ? floor - y : v[q + 1]! * dt * UNIT, turn = this.#spin[pane]! * dt, c = Math.cos(turn), n = Math.sin(turn);
    for (let k = 0; k < 4; k++) {
      const i = o + k * 3, rx = s[i]! - x, ry = s[i + 1]! - y, rz = s[i + 2]! - z;
      s[i] = x + v[q]! * dt * UNIT + rx * c - rz * n;
      s[i + 1] = y + dy + ry * (down ? 0.1 : 1);
      s[i + 2] = z + v[q + 2]! * dt * UNIT + rx * n + rz * c;
    }
    if (down) this.#loose[pane] = 2;
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: TowerCrash, camera: T.Camera, dt: number): void {
    const p = sim.shown, s = this.#panes;
    const corner = (j: readonly number[], u: number, v: number, k: number): number => {
      const low = p[j[0]! * 3 + k]! + (p[j[1]! * 3 + k]! - p[j[0]! * 3 + k]!) * u, high = p[j[3]! * 3 + k]! + (p[j[2]! * 3 + k]! - p[j[3]! * 3 + k]!) * u;
      return (low + (high - low) * v) * UNIT;
    };
    for (let c = 0; c < CELLS; c++) {
      const j = corners(c);
      for (let k = 0; k < FINE * FINE; k++) {
        const pane = c * FINE * FINE + k;
        if (this.#loose[pane]) { if (this.#loose[pane] === 1 && dt > 0) this.#fall(sim, pane, dt); continue; }
        const u = Math.floor(k / FINE), v = k % FINE, o = pane * 12;
        for (let q = 0; q < 4; q++) {
          const a = (u + (q === 1 || q === 2 ? 1 : 0)) / FINE, b = (v + (q > 1 ? 1 : 0)) / FINE;
          for (let n = 0; n < 3; n++) s[o + q * 3 + n] = corner(j, a, b, n);
        }
      }
    }
    (this.#geometry.getAttribute('position') as T.BufferAttribute).needsUpdate = true;
    this.#glass.visible = this.#dust.mesh.visible = !this.structure;
    this.#beams(sim);
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
  }

  #beams(sim: TowerCrash): void {
    const { ratio } = sim.world.snapshot().beams, p = sim.shown, m = new T.Matrix4(), colour = new T.Color();
    const a = new T.Vector3(), b = new T.Vector3(), z = new T.Vector3(), x = new T.Vector3(), y = new T.Vector3();
    let n = 0;
    for (let k = 0; k < sim.hull.beams.length; k++) {
      const s = sim.hull.beams[k]!;
      // With the glass on, only the outer frame shows.
      if (sim.broken[k] || sim.settled[s.a] || sim.settled[s.b] || (!this.structure && !s.skin)) continue;
      a.fromArray(p, s.a * 3).multiplyScalar(UNIT);
      b.fromArray(p, s.b * 3).multiplyScalar(UNIT);
      z.subVectors(b, a);
      x.set(z.z + 1e-3, 0.3 * z.x, -z.x).cross(z).normalize();
      y.crossVectors(z, x).normalize();
      const width = this.structure ? 0.05 : 0.07;
      m.makeBasis(x.multiplyScalar(width), y.multiplyScalar(width), z).setPosition(a);
      if (this.structure) { const load = Math.min(1, Math.abs(ratio[k]!)); colour.setHSL(0.55 - 0.55 * load, 0.85, 0.45 + 0.1 * load); }
      else colour.set(0x8a9198);
      this.#girders.setMatrixAt(n, m);
      this.#girders.setColorAt(n++, colour);
    }
    this.#girders.count = n;
    this.#girders.instanceMatrix.needsUpdate = true;
    if (this.#girders.instanceColor) this.#girders.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse(o => {
      if (!(o instanceof T.Mesh)) return;
      o.geometry.dispose();
      const m = o.material as T.MeshStandardMaterial;
      m.map?.dispose();
      m.dispose();
    });
  }
}
