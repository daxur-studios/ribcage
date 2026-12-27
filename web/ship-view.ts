/**
 * Purpose: draws a ShipCrash, a unit to 100 m: the hull and cabins, funnels, the iceberg, spray and smoke, and the
 * colour of the water when the camera is under it.
 * Value: a torn plate is a hole you can see into, exactly where a live beam broke.
 * Notes: funnels, masts, the ice's fine shape, spray and smoke are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import type { ShipCrash } from '../src/ship-crash.ts';
import { Dust, canvas, createGirderMesh, disposeGroup, updateGirders } from './wreck-view.ts';

const UNIT = 0.01;
/** Pieces along and up each stretch of plating. */
const FINE = 6;
/** Bands of the one picture all plating is cut from, bottom up: red bottom, side, deck, cabin wall, cabin roof. */
type Band = 'bottom' | 'side' | 'deck' | 'wall' | 'roof';
const BANDS: Band[] = ['bottom', 'side', 'deck', 'wall', 'roof'];
/** Plating tears away once stretched this far. */
const TORN = 1.12;
/** Funnels, as frames along the ship, and masts. */
const FUNNELS = [5, 6.8, 8.6, 10.4], MASTS = [2, 13.5];
/** Pieces along each edge of an ice face, and how rough they are, m. */
const FACETS = 5, ROUGH = 7;

type Four = readonly [number, number, number, number];
interface Cell { joints: Four; band: Band; beams: number[] }

const ATLAS = 1280, STRIP = ATLAS / BANDS.length;

function plating(): T.CanvasTexture {
  return canvas(256, ATLAS, g => {
    const strip = (band: Band, paint: (bottom: number) => void): void => paint(ATLAS - BANDS.indexOf(band) * STRIP);
    const box = (colour: string, x: number, bottom: number, w: number, h: number): void => { g.fillStyle = colour; g.fillRect(x, bottom - h, w, h); };
    strip('bottom', y => { box('#7a2a22', 0, y, 256, STRIP); for (let x = 0; x < 256; x += 64) box('#6a231c', x, y, 2, STRIP); });
    strip('side', y => {
      // 16 m from the bilge up: red to the waterline, black, then white.
      box('#7a2a22', 0, y, 256, STRIP * 0.44);
      box('#14161b', 0, y - STRIP * 0.44, 256, STRIP * 0.4);
      box('#e9e6da', 0, y - STRIP * 0.84, 256, STRIP * 0.16);
      for (let x = 0; x < 256; x += 64) box('#0c0d10', x, y, 2, STRIP * 0.84);
      for (const up of [0.56, 0.7]) for (let x = 10; x < 256; x += 21) box('#ffd98c', x, y - STRIP * up, 6, 8);
      for (let x = 6; x < 256; x += 16) box('#33404f', x, y - STRIP * 0.89, 8, 14);
    });
    strip('deck', y => { box('#a98a5e', 0, y, 256, STRIP); for (let k = 0; k < STRIP; k += 8) box('#97794f', 0, y - k, 256, 1); });
    strip('wall', y => {
      box('#efece1', 0, y, 256, STRIP);
      for (const up of [0.12, 0.42, 0.72]) for (let x = 5; x < 256; x += 17) box('#3a4654', x, y - STRIP * up, 9, 30);
    });
    strip('roof', y => { box('#b9ab8c', 0, y, 256, STRIP); for (let x = 0; x < 256; x += 32) box('#a5987b', x, y, 1, STRIP); });
  });
}

export class ShipView {
  readonly group = new T.Group();
  readonly #cells: Cell[];
  readonly #cellsOf = new Map<number, number[]>();
  readonly #gone: Uint8Array;
  /** Joints beside torn plating: the frame shows only there. */
  readonly #bare = new Set<number>();
  readonly #hull: T.Mesh<T.BufferGeometry>;
  readonly #ice: T.Mesh<T.BufferGeometry> | null = null;
  /** Per corner of an ice facet: three joints, their shares and how far it is moved. */
  readonly #facets: { joints: [number, number, number]; share: [number, number, number]; rough: [number, number, number] }[] = [];
  readonly #girders: T.InstancedMesh;
  readonly #funnels: T.Mesh[];
  readonly #masts: T.Mesh[];
  readonly #spray = new Dust(UNIT, 3, [0.95, 0.98, 1]);
  readonly #smoke = new Dust(UNIT, 2.5, [0.42, 0.42, 0.44]);
  readonly #ceiling: T.Mesh;
  #air: { background: T.Scene['background']; fog: T.Scene['fog'] } | null = null;
  #seed = 1;
  /** Shows every beam by its load instead of plating and ice. */
  structure = false;

  constructor(sim: ShipCrash) {
    const { hull, ice } = sim, { beams } = hull;
    this.#cells = this.#plates(sim);
    this.#gone = new Uint8Array(this.#cells.length * FINE * FINE);
    this.#cells.forEach(({ beams: near }, c) => near.forEach(k => { const there = this.#cellsOf.get(k); if (there) there.push(c); else this.#cellsOf.set(k, [c]); }));

    const pieces = this.#cells.length * FINE * FINE, shape = new T.BufferGeometry(), uv = new Float32Array(pieces * 8), index = new Uint32Array(pieces * 6);
    this.#cells.forEach(({ band }, c) => {
      for (let k = 0; k < FINE * FINE; k++) {
        const o = c * FINE * FINE + k, u = Math.floor(k / FINE), v = k % FINE, base = BANDS.indexOf(band);
        [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([a, b], q) => uv.set([(u + a!) / FINE, (base + 0.004 + 0.992 * (v + b!) / FINE) / BANDS.length], o * 8 + q * 2));
        index.set([o * 4, o * 4 + 1, o * 4 + 2, o * 4, o * 4 + 2, o * 4 + 3], o * 6);
      }
    });
    shape.setAttribute('position', new T.BufferAttribute(new Float32Array(pieces * 12), 3).setUsage(T.DynamicDrawUsage));
    shape.setAttribute('uv', new T.BufferAttribute(uv, 2));
    shape.setIndex(new T.BufferAttribute(index, 1));
    this.#hull = new T.Mesh(shape, new T.MeshStandardMaterial({ map: plating(), side: T.DoubleSide, flatShading: true, roughness: 0.6 }));
    this.#hull.frustumCulled = false;
    this.#hull.castShadow = this.#hull.receiveShadow = true;
    this.#girders = createGirderMesh(beams.length);

    const outside = hull.floats.panels.filter(p => p.room >= ice.room && p.wet);
    if (outside.length) {
      const at = hull.nodes, corner = (joints: [number, number, number], i: number, j: number): void => {
        const share: [number, number, number] = [1 - (i + j) / FACETS, i / FACETS, j / FACETS];
        const [x, y, z] = [0, 1, 2].map(k => joints.reduce((s, n, q) => s + at[n * 3 + k]! * share[q]!, 0)) as [number, number, number];
        this.#facets.push({ joints, share, rough: [bumps(x, y, z, 1), 0.6 * bumps(x, y, z, 2), bumps(x, y, z, 3)] });
      };
      for (const { a, b, c } of outside) for (let i = 0; i < FACETS; i++) for (let j = 0; i + j < FACETS; j++) {
        const joints: [number, number, number] = [a, b, c];
        corner(joints, i, j); corner(joints, i + 1, j); corner(joints, i, j + 1);
        if (i + j < FACETS - 1) { corner(joints, i + 1, j); corner(joints, i + 1, j + 1); corner(joints, i, j + 1); }
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(new Float32Array(this.#facets.length * 3), 3).setUsage(T.DynamicDrawUsage));
      this.#ice = new T.Mesh(g, new T.MeshStandardMaterial({ color: 0xe4f1f8, flatShading: true, roughness: 0.45, side: T.DoubleSide }));
      this.#ice.frustumCulled = false;
      this.#ice.castShadow = this.#ice.receiveShadow = true;
      this.group.add(this.#ice);
    }

    const buff = new T.MeshStandardMaterial({ color: 0xc98a45, roughness: 0.7 }), black = new T.MeshStandardMaterial({ color: 0x15161a, roughness: 0.7 });
    this.#funnels = FUNNELS.map(() => {
      const funnel = new T.Mesh(new T.CylinderGeometry(0.036, 0.036, 0.17, 20).scale(1.25, 1, 1).translate(0, 0.085, 0), buff);
      funnel.add(new T.Mesh(new T.CylinderGeometry(0.037, 0.037, 0.04, 20).scale(1.25, 1, 1).translate(0, 0.19, 0), black));
      return funnel;
    });
    this.#masts = MASTS.map(() => new T.Mesh(new T.CylinderGeometry(0.003, 0.005, 0.4, 8).translate(0, 0.2, 0), buff));
    for (const m of [...this.#funnels, ...this.#masts]) m.castShadow = true;
    // The surface seen from below.
    this.#ceiling = new T.Mesh(new T.PlaneGeometry(400, 400).rotateX(Math.PI / 2), new T.MeshBasicMaterial({ color: 0x4d9db4, transparent: true, opacity: 0.75 }));
    this.#ceiling.position.y = sim.seaLevel! * UNIT - 0.01;
    this.group.add(this.#hull, this.#girders, ...this.#funnels, ...this.#masts, this.#spray.mesh, this.#smoke.mesh, this.#ceiling);
  }

  /** The stretches of plating between two frames, and the beams round each. */
  #plates(sim: ShipCrash): Cell[] {
    const { frames, beams, cabins } = sim.hull, cells: Cell[] = [], pair = new Map<string, number>();
    const key = (a: number, b: number): string => a < b ? `${a} ${b}` : `${b} ${a}`;
    beams.forEach((s, k) => { if (k < sim.ice.beam) pair.set(key(s.a, s.b), k); });
    const add = (a: number, b: number, c: number, d: number, band: Band): void => {
      cells.push({ joints: [a, b, c, d], band, beams: [[a, b], [b, c], [c, d], [d, a], [a, c], [b, d]].flatMap(([p, q]) => pair.get(key(p!, q!)) ?? []) });
    };
    for (let i = 0; i + 1 < frames.length; i++) {
      const f = frames[i]!, g = frames[i + 1]!;
      // Along the ship first, then up.
      add(f[0]!, g[0]!, g[5]!, f[5]!, 'bottom');
      add(f[0]!, g[0]!, g[1]!, f[1]!, 'bottom');
      add(f[5]!, g[5]!, g[4]!, f[4]!, 'bottom');
      add(f[1]!, g[1]!, g[2]!, f[2]!, 'side');
      add(f[4]!, g[4]!, g[3]!, f[3]!, 'side');
      add(f[2]!, g[2]!, g[3]!, f[3]!, 'deck');
      if (!cabins[i] || !cabins[i + 1]) continue;
      const [p, s] = cabins[i] as [number, number], [q, t] = cabins[i + 1] as [number, number];
      add(f[2]!, g[2]!, q, p, 'wall');
      add(f[3]!, g[3]!, t, s, 'wall');
      add(p, q, t, s, 'roof');
      if (!cabins[i - 1]) add(f[2]!, f[3]!, s, p, 'wall');
      if (!cabins[i + 2]) add(g[2]!, g[3]!, t, q, 'wall');
    }
    return cells;
  }

  #random = (): number => scatter(this.#seed++);

  /** Tears plating, and raises spray and smoke. Call after every step. */
  sample(sim: ShipCrash): void {
    const p = sim.pos, { nodes, beams } = sim.hull, sea = sim.seaLevel!, each = FINE * FINE;
    for (const k of sim.fresh) {
      for (const c of this.#cellsOf.get(k) ?? []) for (let n = c * each; n < (c + 1) * each; n++) if (this.#random() < 0.3) this.#tear(n);
      const { a, b } = beams[k]!, y = (p[a * 3 + 1]! + p[b * 3 + 1]!) / 2;
      if (y > sea - 25) for (let n = 0; n < 4; n++) this.#spray.emit((p[a * 3]! + p[b * 3]!) / 2, sea + 2, (p[a * 3 + 2]! + p[b * 3 + 2]!) / 2, 14 * (this.#random() - 0.5), 8 + 10 * this.#random(), 14 * (this.#random() - 0.5), 4 + 4 * this.#random(), 2 + 2 * this.#random(), false);
    }
    const far = (o: Float64Array, a: number, b: number): number => Math.hypot(o[a * 3]! - o[b * 3]!, o[a * 3 + 1]! - o[b * 3 + 1]!, o[a * 3 + 2]! - o[b * 3 + 2]!);
    if (sim.brokenCount) this.#cells.forEach(({ joints: [a, b, c, d] }, n) => {
      if (([[a, b], [b, c], [c, d], [d, a], [a, c], [b, d]] as const).some(([i, j]) => far(p, i, j) > TORN * far(nodes, i, j))) for (let k = n * each; k < (n + 1) * each; k++) this.#tear(k);
    });
    const { ahead } = sim, bow = sim.hull.frames[0]![1]! * 3;
    if (ahead > 4 && p[bow + 1]! < sea) for (const side of [-1, 1]) this.#spray.emit(p[bow]! + 4, sea + 0.5, p[bow + 2]! + side * 2, -2, 2, side * (3 + 2 * this.#random()), 1.5 + this.#random(), 2.5, false);
    if (sim.tick % 4 === 0) for (const f of this.#funnels.slice(0, 3)) {
      const at = new T.Vector3(0, 0.22, 0).applyMatrix4(f.matrixWorld).divideScalar(UNIT);
      if (sim.steaming && at.y > sea) this.#smoke.emit(at.x, at.y, at.z, 2, 7, 2, 2.5, 5, false);
    }
    // Air driven out as a hull goes under.
    if (sim.brokenCount) for (const ring of sim.hull.frames) {
      const n = ring[2 + Math.floor(this.#random() * 2)]! * 3;
      if (Math.abs(p[n + 1]! - sea) < 5 && this.#random() < 0.3) this.#spray.emit(p[n]!, sea + 0.5, p[n + 2]!, 6 * (this.#random() - 0.5), 3, 6 * (this.#random() - 0.5), 3 + 3 * this.#random(), 3, false);
    }
  }

  #tear(piece: number): void {
    if (this.#gone[piece]) return;
    this.#gone[piece] = 1;
    for (const n of this.#cells[Math.floor(piece / (FINE * FINE))]!.joints) this.#bare.add(n);
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: ShipCrash, camera: T.Camera, dt: number): void {
    this.#plating(sim);
    this.#berg(sim);
    updateGirders(this.#girders, sim, UNIT, this.structure, k => this.structure ? [k < sim.ice.beam ? 0.01 : 0.014, 0] : k < sim.ice.beam && (this.#bare.has(sim.hull.beams[k]!.a) || this.#bare.has(sim.hull.beams[k]!.b)) ? [0.006, 0x4b3a33] : null);
    for (const m of [this.#hull, this.#ice, ...this.#funnels, ...this.#masts]) if (m) m.visible = !this.structure;
    this.#stand(sim, this.#funnels, FUNNELS, true);
    this.#stand(sim, this.#masts, MASTS, false);
    this.#spray.update(camera, dt);
    this.#smoke.update(camera, dt);
    this.#dive(sim, camera);
  }

  #plating(sim: ShipCrash): void {
    const p = sim.shown, geometry = this.#hull.geometry, at = geometry.getAttribute('position') as T.BufferAttribute, out = at.array as Float32Array;
    this.#cells.forEach(({ joints: [a, b, c, d] }, n) => {
      for (let k = 0; k < FINE * FINE; k++) {
        const o = n * FINE * FINE + k;
        if (this.#gone[o]) { out.fill(0, o * 12, o * 12 + 12); continue; }
        const u = Math.floor(k / FINE), v = k % FINE;
        for (let q = 0; q < 4; q++) {
          const s = (u + (q === 1 || q === 2 ? 1 : 0)) / FINE, t = (v + (q > 1 ? 1 : 0)) / FINE;
          for (let i = 0; i < 3; i++) out[o * 12 + q * 3 + i] = UNIT * ((1 - t) * (p[a * 3 + i]! * (1 - s) + p[b * 3 + i]! * s) + t * (p[d * 3 + i]! * (1 - s) + p[c * 3 + i]! * s));
        }
      }
    });
    at.needsUpdate = true;
  }

  #berg(sim: ShipCrash): void {
    if (!this.#ice) return;
    const p = sim.shown, at = this.#ice.geometry.getAttribute('position') as T.BufferAttribute, out = at.array as Float32Array;
    this.#facets.forEach(({ joints: [a, b, c], share: [u, v, w], rough }, n) => {
      for (let i = 0; i < 3; i++) out[n * 3 + i] = UNIT * (p[a * 3 + i]! * u + p[b * 3 + i]! * v + p[c * 3 + i]! * w + rough[i]!);
    });
    at.needsUpdate = true;
  }

  /** Stands things on the cabins or the deck, square to them. */
  #stand(sim: ShipCrash, things: T.Mesh[], spots: readonly number[], cabins: boolean): void {
    const p = sim.shown, roof = this.#cells.filter(c => c.band === 'roof'), v = (n: number): T.Vector3 => new T.Vector3().fromArray(p, n * 3).multiplyScalar(UNIT);
    things.forEach((m, i) => {
      const spot = spots[i]!, bay = Math.floor(spot), t = spot - bay, [a, b, c, d] = (cabins ? roof[bay - 4]! : this.#cells.filter(q => q.band === 'deck')[bay]!).joints;
      const fore = v(a).add(v(d)).multiplyScalar(0.5), aft = v(b).add(v(c)).multiplyScalar(0.5), x = aft.clone().sub(fore).normalize();
      const y = v(d).sub(v(a)).cross(x).normalize(), z = x.clone().cross(y);
      m.matrixAutoUpdate = false;
      m.matrix.makeBasis(x, y, z).setPosition(fore.lerp(aft, t));
      m.matrixWorldNeedsUpdate = true;
    });
  }

  /** Blue and murky when the camera is under water. */
  #dive(sim: ShipCrash, camera: T.Camera): void {
    const scene = this.group.parent as T.Scene | null, under = camera.position.y < sim.seaLevel! * UNIT;
    this.#ceiling.visible = under;
    if (!scene || under === (this.#air !== null)) return;
    if (under) {
      this.#air = { background: scene.background, fog: scene.fog };
      const deep = new T.Color(0x0f4a63);
      scene.background = deep;
      scene.fog = new T.Fog(deep, 2, 16);
    } else this.#surface(scene);
  }

  #surface(scene: T.Scene): void {
    if (!this.#air) return;
    scene.background = this.#air.background;
    scene.fog = this.#air.fog;
    this.#air = null;
  }

  dispose(): void {
    if (this.group.parent) this.#surface(this.group.parent as T.Scene);
    disposeGroup(this.group);
  }
}

/** Smooth bumps in space, -1 to 1 times `ROUGH` m: the same wherever two faces meet. */
function bumps(x: number, y: number, z: number, seed: number): number {
  let sum = 0;
  for (const [size, tall] of [[24, 0.6], [9, 0.4]] as const) {
    const [i, j, k] = [x, y, z].map(v => Math.floor(v / size)) as [number, number, number], [u, v, w] = [x / size - i, y / size - j, z / size - k];
    for (let q = 0; q < 8; q++) {
      const [a, b, c] = [q & 1, (q >> 1) & 1, q >> 2];
      sum += tall * (2 * scatter((i + a) * 7919 + (j + b) * 104_729 + (k + c) * 1_299_709 + seed * 31) - 1) * (a ? u : 1 - u) * (b ? v : 1 - v) * (c ? w : 1 - w);
    }
  }
  return sum * ROUGH;
}
