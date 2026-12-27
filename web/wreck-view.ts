/**
 * Purpose: the drawing every MegaCrash shares: the plain it stands on, lumps on the rubble ground, and dust.
 * Value: a new megastructure draws only its own shape; its wreck and dust come from here.
 * Notes: drawing only: nothing here pushes on the physics.
 */
import * as T from 'three/webgpu';
import { attribute, texture } from 'three/tsl';
import type { Cladding } from '../src/cladding.ts';
import { scatter, type MegaCrash } from '../src/mega-crash.ts';

const PUFFS = 1500;
/** Rubble: most raised ground cells drawn, and facets along each. */
const HEAPS = 4000, LUMPS = 4;
const RUBBLE = [0x8d8a84, 0x6f6a62, 0xa5a19a, 0x54504a, 0x7a6a55, 0x27384a, 0x9a8468].map(c => new T.Color(c));

const EARTH = [0x5f4a33, 0x6d5539, 0x4e3d2b, 0x55603a, 0x7b6345, 0x46382a, 0x5d6b3c].map(c => new T.Color(c));

/** Height on the engine's own two triangles, at grid position (u, v). */
function between(g: Float64Array, side: number, u: number, v: number): number {
  const i = Math.min(side - 2, Math.floor(u)), j = Math.min(side - 2, Math.floor(v)), a = u - i, c = v - j, k = i + j * side;
  return a >= c ? g[k]! + a * (g[k + 1]! - g[k]!) + c * (g[k + side + 1]! - g[k + 1]!) : g[k]! + a * (g[k + side + 1]! - g[k + side]!) + c * (g[k + side]! - g[k]!);
}

export function canvas(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void): T.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  paint(c.getContext('2d')!);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  t.anisotropy = 8;
  t.wrapS = t.wrapT = T.RepeatWrapping;
  return t;
}

export function groundMap(): T.CanvasTexture {
  return canvas(2048, 2048, g => {
    g.fillStyle = '#6f7059';
    g.fillRect(0, 0, 2048, 2048);
    for (let k = 0; k < 9000; k++) {
      const s = 8 + 34 * scatter(k * 5), x = scatter(k * 5 + 1) * 2048, y = scatter(k * 5 + 2) * 2048;
      g.fillStyle = `hsl(${42 + scatter(k * 5 + 3) * 38} ${10 + scatter(k * 5 + 4) * 14}% ${36 + scatter(k * 5 + 3) * 14}% / .32)`;
      g.fillRect(x, y, s, s * (0.4 + scatter(k * 5 + 4)));
    }
  });
}

/** The raised ground, with lumps finer than the physics knows about. `scale` is scene units a metre, `jagged` how far lumps stand out of the ground. */
export class RubbleMesh {
  readonly mesh: T.Mesh;
  readonly #heap = new T.BufferGeometry();
  readonly #scale: number;
  #heapTick = 0;

  readonly #jagged: number;

  readonly #soil: ((k: number) => number) | undefined;

  /** `soil`: how much of what lies at ground point `k` is soil, 0 to 1. */
  constructor(scale: number, jagged = 1.3, soil?: (k: number) => number) {
    this.#scale = scale;
    this.#jagged = jagged;
    this.#soil = soil;
    for (const name of ['position', 'color']) this.#heap.setAttribute(name, new T.BufferAttribute(new Float32Array(HEAPS * LUMPS * LUMPS * 18), 3).setUsage(T.DynamicDrawUsage));
    this.#heap.setDrawRange(0, 0);
    this.mesh = new T.Mesh(this.#heap, new T.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 }));
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = this.mesh.castShadow = true;
  }

  update(sim: MegaCrash): void {
    const g = sim.ground, was = sim.relief;
    if (!g || sim.groundTick < this.#heapTick + 4) return;
    const risen = (k: number): number => was ? g[k]! - was[k]! : g[k]!;
    this.#heapTick = sim.groundTick;
    const at = this.#heap.getAttribute('position') as T.BufferAttribute, tint = this.#heap.getAttribute('color') as T.BufferAttribute;
    const p = at.array as Float32Array, c = tint.array as Float32Array, cell = sim.heap.cell, side = sim.heap.points, half = cell * (side - 1) / 2, wide = side * LUMPS;
    let n = 0;
    const put = (i: number, j: number, colour: T.Color): void => {
      const x = i / LUMPS * cell - half, z = j / LUMPS * cell - half, base = was ? between(was, side, i / LUMPS, j / LUMPS) : 0, high = sim.groundAt(x, z) - base, k = i + j * wide;
      const lump = scatter(k + 3e6);
      p[n] = (x + (scatter(k + 1e6) - 0.5) * 0.18 * cell) * this.#scale;
      p[n + 1] = (base + high * (1.1 - this.#jagged / 2 + this.#jagged * lump * lump) - 0.006 * cell) * this.#scale;
      p[n + 2] = (z + (scatter(k + 2e6) - 0.5) * 0.18 * cell) * this.#scale;
      c[n++] = colour.r; c[n++] = colour.g; c[n++] = colour.b;
    };
    for (let j = 0; j < side - 1; j++) for (let i = 0; i < side - 1; i++) {
      const k = i + j * side;
      if (Math.max(risen(k), risen(k + 1), risen(k + side), risen(k + side + 1)) < 0.004 * cell || n + LUMPS * LUMPS * 18 > p.length) continue;
      for (let v = j * LUMPS; v < (j + 1) * LUMPS; v++) for (let u = i * LUMPS; u < (i + 1) * LUMPS; u++) {
        const pick = (seed: number): T.Color => (this.#soil && scatter(seed + 7e6) < this.#soil(k) ? EARTH : RUBBLE)[Math.floor(scatter(seed) * RUBBLE.length)]!;
        const one = pick(u + v * wide), two = pick(u + v * wide + 5e6);
        put(u, v, one); put(u, v + 1, one); put(u + 1, v + 1, one);
        put(u, v, two); put(u + 1, v + 1, two); put(u + 1, v, two);
      }
    }
    this.#heap.setDrawRange(0, n / 3);
    at.needsUpdate = tint.needsUpdate = true;
  }
}

/** Billows of dust, and sparks. Sizes and speeds are in metres; `scale` is scene units a metre, `spread` how fast a billow grows, m/s. */
export class Dust {
  readonly mesh: T.InstancedMesh;
  readonly #fade = new Float32Array(PUFFS * 4);
  readonly #puff = new Float32Array(PUFFS * 9);
  readonly #scale: number;
  #nextPuff = 0;

  readonly #spread: number;

  readonly #tint: readonly [number, number, number];

  /** `colour`: that of a billow that is not fire. */
  constructor(scale: number, spread = 55, colour: readonly [number, number, number] = [0.5, 0.41, 0.31]) {
    this.#scale = scale;
    this.#tint = colour;
    this.#spread = spread;
    // One billow: many small lumps, lit from above, so overlapping puffs keep their shape.
    const soft = canvas(256, 256, g => {
      for (let k = 0; k < 70; k++) {
        const a = scatter(k + 70) * 6.283, d = 78 * Math.sqrt(scatter(k + 170)), size = 22 + 26 * scatter(k + 270);
        const x = 128 + d * Math.cos(a), y = 128 + d * Math.sin(a), light = Math.round(250 - 0.62 * y + 30 * scatter(k + 370));
        const blob = g.createRadialGradient(x, y - size * 0.2, 1, x, y, size);
        blob.addColorStop(0, `rgb(${light} ${light} ${light} / .5)`);
        blob.addColorStop(1, `rgb(${light - 45} ${light - 45} ${light - 45} / 0)`);
        g.fillStyle = blob;
        g.fillRect(0, 0, 256, 256);
      }
    });
    const quad = new T.PlaneGeometry(1, 1);
    quad.setAttribute('tint', new T.InstancedBufferAttribute(this.#fade, 4).setUsage(T.DynamicDrawUsage));
    const dust = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const tint = attribute<'vec4'>('tint', 'vec4');
    const billow = texture(soft);
    dust.colorNode = tint.xyz.mul(billow.rgb);
    dust.opacityNode = billow.a.mul(tint.w);
    this.mesh = new T.InstancedMesh(quad, dust, PUFFS);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;

  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, hot: boolean): void {
    this.#puff.set([x, y, z, vx, vy, vz, size, life, hot ? -life : life], this.#nextPuff * 9);
    this.#nextPuff = (this.#nextPuff + 1) % PUFFS;
  }

  update(camera: T.Camera, dt: number): void {
    const f = this.#puff, m = new T.Matrix4(), size = new T.Vector3(), at = new T.Vector3();
    for (let n = 0; n < PUFFS; n++) {
      const o = n * 9, life = Math.abs(f[o + 8]!), hot = f[o + 8]! < 0;
      if (f[o + 7]! > 0) {
        f[o + 7]! -= dt;
        const drag = Math.exp(-(hot ? 0.3 : 0.11) * dt);
        for (let k = 0; k < 3; k++) { f[o + k]! += f[o + 3 + k]! * dt; f[o + 3 + k]! *= drag; }
        f[o + 6]! += this.#spread * (hot ? 1.64 : 1) * dt;
      }
      const left = life > 0 ? Math.max(0, f[o + 7]! / life) : 0, s = left > 0 ? f[o + 6]! * this.#scale * 2 : 0;
      m.compose(at.set(f[o]!, Math.max(f[o + 1]!, f[o + 6]! * 0.35), f[o + 2]!).multiplyScalar(this.#scale), camera.quaternion, size.set(s, s, s));
      this.mesh.setMatrixAt(n, m);
      const shade = 0.75 + 0.35 * scatter(n);
      this.#fade.set(hot ? [3, 0.7 + left * 0.8, 0.15, left] : [this.#tint[0] * shade, this.#tint[1] * shade, this.#tint[2] * shade, 0.75 * Math.min(1, left * 1.4, (1 - left) * 12)], n * 4);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    (this.mesh.geometry.getAttribute('tint') as T.InstancedBufferAttribute).needsUpdate = true;
  }
}

/**
 * Flat cladding stretched between four joints, `fine` pieces each way. A piece lets go beside a beam that broke,
 * or when its cell is pulled out of shape, then falls and lies where it lands. Drawing only.
 */
export class Panels {
  readonly mesh: T.Mesh;
  readonly #cells: readonly (readonly [number, number, number, number])[];
  readonly #fine: number;
  readonly #scale: number;
  readonly #chance: number;
  readonly #at: Float32Array;
  readonly #geometry = new T.BufferGeometry();
  readonly #loose: Uint8Array;
  readonly #speed: Float32Array;
  readonly #spin: Float32Array;
  readonly #gone: Uint8Array;
  readonly #cellsOf = new Map<number, number[]>();
  #seed = 1;

  readonly #clad: Cladding | null;

  /** `chance`: how likely each piece is to let go when a beam of its cell breaks. With `clad`, pieces go when the simulation's own panels do, and blow away. `part`: the run of beams the cells hang on, all of them by default. */
  constructor(sim: MegaCrash, cells: readonly (readonly [number, number, number, number])[], fine: number, scale: number, material: T.Material, chance: number, clad: Cladding | null = null, part = { beam: 0, beams: sim.hull.beams.length }) {
    this.#clad = clad;
    this.#cells = cells;
    this.#fine = fine;
    this.#scale = scale;
    this.#chance = chance;
    const count = cells.length * fine * fine;
    this.#at = new Float32Array(count * 12);
    this.#loose = new Uint8Array(count);
    this.#speed = new Float32Array(count * 3);
    this.#spin = new Float32Array(count);
    this.#gone = new Uint8Array(cells.length);
    const uv = new Float32Array(count * 8), index = new Uint32Array(count * 6);
    for (let p = 0; p < count; p++) {
      uv.set([0, 0, 1, 0, 1, 1, 0, 1], p * 8);
      index.set([p * 4, p * 4 + 1, p * 4 + 2, p * 4, p * 4 + 2, p * 4 + 3], p * 6);
    }
    this.#geometry.setAttribute('position', new T.BufferAttribute(this.#at, 3).setUsage(T.DynamicDrawUsage));
    this.#geometry.setAttribute('uv', new T.BufferAttribute(uv, 2));
    this.#geometry.setIndex(new T.BufferAttribute(index, 1));
    this.mesh = new T.Mesh(this.#geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    const byPair = new Map<string, number>();
    const key = (a: number, b: number): string => a < b ? `${a},${b}` : `${b},${a}`;
    for (let n = part.beam; n < part.beam + part.beams; n++) byPair.set(key(sim.hull.beams[n]!.a, sim.hull.beams[n]!.b), n);
    cells.forEach(([a, b, d, e], c) => {
      for (const [p, q] of [[a, b], [b, d], [d, e], [e, a], [a, d], [b, e]] as const) {
        const n = byPair.get(key(p, q));
        if (n === undefined) continue;
        const there = this.#cellsOf.get(n);
        if (there) there.push(c); else this.#cellsOf.set(n, [c]);
      }
    });
  }

  #random(): number { return scatter(this.#seed++); }

  /** Lets go of pieces. Call after every step. */
  sample(sim: MegaCrash): void {
    if (this.#clad) {
      for (const pane of this.#clad.fresh) this.#free(sim, pane);
      return;
    }
    for (const n of sim.fresh) for (const c of this.#cellsOf.get(n) ?? []) this.#release(sim, c, this.#chance);
    const far = (at: Float64Array, a: number, b: number): number => Math.hypot(at[a * 3]! - at[b * 3]!, at[a * 3 + 1]! - at[b * 3 + 1]!, at[a * 3 + 2]! - at[b * 3 + 2]!);
    this.#cells.forEach(([a, b, d, e], c) => {
      // Glass and tarmac are not rubber.
      if (!this.#gone[c] && [[a, b], [b, d], [d, e], [e, a], [a, d], [b, e]].some(([i, j]) => far(sim.pos, i!, j!) > 1.12 * far(sim.hull.nodes, i!, j!))) {
        this.#gone[c] = 1;
        this.#release(sim, c, 1);
      }
    });
  }

  /** Whether beam `n` has cladding beside it. */
  beside(n: number): boolean { return this.#cellsOf.has(n); }

  #release(sim: MegaCrash, c: number, chance: number): void {
    const each = this.#fine * this.#fine;
    for (let pane = c * each; pane < (c + 1) * each; pane++) if (!this.#loose[pane] && this.#random() < chance) this.#free(sim, pane);
  }

  #free(sim: MegaCrash, pane: number): void {
    const joints = this.#cells[Math.floor(pane / (this.#fine * this.#fine))]!;
    this.#loose[pane] = 1;
    for (let q = 0; q < 3; q++) {
      let v = 0;
      for (const n of joints) v += (sim.pos[n * 3 + q]! - sim.was[n * 3 + q]!) / sim.dt / 4;
      this.#speed[pane * 3 + q] = v + (this.#random() - 0.5) * 14;
    }
    this.#spin[pane] = (this.#random() - 0.5) * 4;
  }

  /** A loose piece falls, turning about its upright middle line, and lies where it lands. */
  #fall(sim: MegaCrash, pane: number, dt: number): void {
    const s = this.#at, o = pane * 12, v = this.#speed, q = pane * 3, unit = this.#scale;
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) { x += s[o + k * 3]! / 4; y += s[o + k * 3 + 1]! / 4; z += s[o + k * 3 + 2]! / 4; }
    v[q + 1]! -= 9.81 * dt;
    if (this.#clad) {
      // Drag of a tumbling panel of about 50 kg/m², which soon goes with the wind.
      const [east, south] = sim.windNow, a = v[q]! - east, b = v[q + 1]!, c = v[q + 2]! - south, drag = 0.01 * Math.hypot(a, b, c) * dt, keep = 1 / (1 + drag);
      v[q] = east + a * keep; v[q + 1] = b * keep; v[q + 2] = south + c * keep;
    }
    const floor = (sim.groundAt(x / unit, z / unit) + 1 + 6 * scatter(pane)) * unit, down = y + v[q + 1]! * dt * unit <= floor;
    const dy = down ? floor - y : v[q + 1]! * dt * unit, turn = this.#spin[pane]! * dt, c = Math.cos(turn), n = Math.sin(turn);
    for (let k = 0; k < 4; k++) {
      const i = o + k * 3, rx = s[i]! - x, ry = s[i + 1]! - y, rz = s[i + 2]! - z;
      s[i] = x + v[q]! * dt * unit + rx * c - rz * n;
      s[i + 1] = y + dy + ry * (down ? 0.1 : 1);
      s[i + 2] = z + v[q + 2]! * dt * unit + rx * n + rz * c;
    }
    if (down) this.#loose[pane] = 2;
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: MegaCrash, dt: number): void {
    const p = sim.shown, s = this.#at, fine = this.#fine;
    const corner = (j: readonly number[], u: number, v: number, k: number): number => {
      const low = p[j[0]! * 3 + k]! + (p[j[1]! * 3 + k]! - p[j[0]! * 3 + k]!) * u, high = p[j[3]! * 3 + k]! + (p[j[2]! * 3 + k]! - p[j[3]! * 3 + k]!) * u;
      return (low + (high - low) * v) * this.#scale;
    };
    this.#cells.forEach((j, c) => {
      for (let k = 0; k < fine * fine; k++) {
        const pane = c * fine * fine + k;
        if (this.#loose[pane]) { if (this.#loose[pane] === 1 && dt > 0) this.#fall(sim, pane, dt); continue; }
        const u = Math.floor(k / fine), v = k % fine, o = pane * 12;
        for (let q = 0; q < 4; q++) {
          const a = (u + (q === 1 || q === 2 ? 1 : 0)) / fine, b = (v + (q > 1 ? 1 : 0)) / fine;
          for (let n = 0; n < 3; n++) s[o + q * 3 + n] = corner(j, a, b, n);
        }
      }
    });
    (this.#geometry.getAttribute('position') as T.BufferAttribute).needsUpdate = true;
  }
}

const GROUND_SIZE = 600;
const GROUND_REPEAT = 30;
const BLAST_PUFFS = 160;
const BLAST_HOT_PUFFS = 60;
const FULL_TURN = 6.283;
const GROUND_CLEARANCE_M = 30;
const GROUND_MIN_SPEED_MPS = 8;
const GROUND_SPEED_CHANCE_DIV = 200;

const GIRDER_MATRIX = new T.Matrix4();
const GIRDER_COLOR = new T.Color();
const GIRDER_A = new T.Vector3();
const GIRDER_B = new T.Vector3();
const GIRDER_Z = new T.Vector3();
const GIRDER_X = new T.Vector3();
const GIRDER_Y = new T.Vector3();

/** Purpose: build the shared 64x64 office-window facade texture. Value: avoids repeating identical canvas setup in Arcology and Dome views. */
export function windowFacadeMap(): T.CanvasTexture {
  return canvas(64, 64, g => {
    g.fillStyle = '#8b8e95'; g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#33404f';
    for (let x = 6; x < 64; x += 20) for (let y = 8; y < 64; y += 18) g.fillRect(x, y, 12, 10);
  });
}

/** Purpose: create an instanced beam mesh oriented along +Z from 0 to 1. Value: shared girder setup across megastructure views. */
export function createGirderMesh(count: number, material: T.MeshStandardMaterialParameters = { roughness: 0.6, metalness: 0.25 }): T.InstancedMesh {
  const mesh = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0, 0.5), new T.MeshStandardMaterial(material), count);
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  return mesh;
}

/** Purpose: create the standard textured flat ground plane under a megastructure. Value: removes duplicated ground mesh setup across views. */
export function createGroundPlain(): T.Mesh {
  const ground = groundMap();
  ground.repeat.set(GROUND_REPEAT, GROUND_REPEAT);
  const plain = new T.Mesh(new T.PlaneGeometry(GROUND_SIZE, GROUND_SIZE).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
  plain.receiveShadow = true;
  return plain;
}

/** Purpose: update instanced girder transforms and load-or-paint colours from the current sim snapshot. Value: unifies beam rendering across all megastructure views. */
export function updateGirders(
  mesh: T.InstancedMesh,
  sim: MegaCrash,
  unit: number,
  structure: boolean,
  styleOf: (beamIndex: number) => readonly [number, number] | null,
): void {
  const { ratio } = sim.world.snapshot().beams;
  const p = sim.shown;
  let n = 0;
  for (const k of sim.bars) {
    if (n >= mesh.instanceMatrix.count) break;
    const s = sim.hull.beams[k]!;
    if (sim.broken[k] || sim.settled[s.a] || sim.settled[s.b]) continue;
    const style = styleOf(k);
    if (!style) continue;
    GIRDER_A.fromArray(p, s.a * 3).multiplyScalar(unit);
    GIRDER_B.fromArray(p, s.b * 3).multiplyScalar(unit);
    GIRDER_Z.subVectors(GIRDER_B, GIRDER_A);
    GIRDER_X.set(GIRDER_Z.z + 1e-3, 0.3 * GIRDER_Z.x, -GIRDER_Z.x).cross(GIRDER_Z).normalize();
    GIRDER_Y.crossVectors(GIRDER_Z, GIRDER_X).normalize();
    const [width, paint] = style;
    GIRDER_MATRIX.makeBasis(GIRDER_X.multiplyScalar(width), GIRDER_Y.multiplyScalar(width), GIRDER_Z).setPosition(GIRDER_A);
    if (structure) {
      const load = Math.min(1, Math.abs(ratio[sim.slotOf(k)]!));
      GIRDER_COLOR.setHSL(0.55 - 0.55 * load, 0.85, 0.45 + 0.1 * load);
    } else {
      GIRDER_COLOR.set(paint);
    }
    mesh.setMatrixAt(n, GIRDER_MATRIX);
    mesh.setColorAt(n++, GIRDER_COLOR);
  }
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

/** Purpose: emit dust puffs from beams that broke on the current step. Value: removes repeated break-dust loops across megastructure views. */
export function emitBreakDust(
  dust: Dust,
  sim: MegaCrash,
  random: () => number,
  options: { chance?: number; minSize?: number; spreadSize?: number; minLife?: number; spreadLife?: number; filter?: (beamIndex: number) => boolean } = {},
): void {
  const { chance = 0.3, minSize = 14, spreadSize = 12, minLife = 4, spreadLife = 4, filter } = options;
  const p = sim.pos;
  for (const n of sim.fresh) {
    if (filter && !filter(n)) continue;
    if (random() >= chance) continue;
    const { a, b } = sim.hull.beams[n]!;
    dust.emit(
      (p[a * 3]! + p[b * 3]!) / 2,
      (p[a * 3 + 1]! + p[b * 3 + 1]!) / 2,
      (p[a * 3 + 2]! + p[b * 3 + 2]!) / 2,
      0, 4, 0,
      minSize + spreadSize * random(),
      minLife + spreadLife * random(),
      false,
    );
  }
}

/** Purpose: emit the hot-and-dust fireball plume when a demolition charge fires. Value: shares the blast burst across Arcology, Dome, and Bridge views. */
export function emitBlastPlume(dust: Dust, charge: readonly [number, number, number], random: () => number): void {
  const [x, y, z] = charge;
  for (let k = 0; k < BLAST_PUFFS; k++) {
    const a = random() * FULL_TURN;
    const up = random();
    const speed = 40 + 120 * random();
    const hot = k < BLAST_HOT_PUFFS;
    dust.emit(
      x, y, z,
      speed * Math.cos(a) * (1 - up * 0.6),
      speed * up,
      speed * Math.sin(a) * (1 - up * 0.6),
      (hot ? 25 : 40) + 30 * random(),
      (hot ? 1.5 : 6) + 3 * random(),
      hot,
    );
  }
}

/** Purpose: emit ground-impact dust clouds from fast-moving low nodes after impact. Value: shares ground-billow logic across all megastructure views. */
export function emitGroundDust(
  dust: Dust,
  sim: MegaCrash,
  random: () => number,
  options: { y?: number; minSize?: number; spreadSize?: number; minLife?: number; spreadLife?: number } = {},
): void {
  if (!sim.impact) return;
  const { y = 15, minSize = 25, spreadSize = 30, minLife = 8, spreadLife = 10 } = options;
  const p = sim.pos;
  const w = sim.was;
  for (let n = 0; n < p.length / 3; n++) {
    if (sim.settled[n] || p[n * 3 + 1]! > sim.rest[n]! + GROUND_CLEARANCE_M + sim.groundAt(p[n * 3]!, p[n * 3 + 2]!)) continue;
    const vx = (p[n * 3]! - w[n * 3]!) / sim.dt;
    const vy = (p[n * 3 + 1]! - w[n * 3 + 1]!) / sim.dt;
    const vz = (p[n * 3 + 2]! - w[n * 3 + 2]!) / sim.dt;
    const speed = Math.hypot(vx, vy, vz);
    if (speed < GROUND_MIN_SPEED_MPS || random() > speed / GROUND_SPEED_CHANCE_DIV) continue;
    const a = random() * FULL_TURN;
    const out = 10 + 0.5 * speed * random();
    dust.emit(
      p[n * 3]!, y, p[n * 3 + 2]!,
      vx * 0.3 + out * Math.cos(a),
      4 + 0.2 * speed * random(),
      vz * 0.3 + out * Math.sin(a),
      minSize + spreadSize * random(),
      minLife + spreadLife * random(),
      false,
    );
  }
}

/** Purpose: remove a view group from the scene and dispose its geometries, textures, and materials. Value: avoids duplicated GPU cleanup across megastructure views. */
export function disposeGroup(group: T.Group): void {
  group.removeFromParent();
  group.traverse(o => {
    if (!(o instanceof T.Mesh)) return;
    o.geometry.dispose();
    const m = o.material as T.MeshStandardMaterial;
    m.map?.dispose();
    m.dispose();
  });
}
