/**
 * Purpose: draws the Rubble page's world: ground with its craters and ruts, and every piece and rover
 * from its live nodes. A face is drawn while all three of its beams hold; a beam no face covers is
 * drawn as a strut, so torn pieces show their frames.
 * Value: what is on screen is the physics and nothing else: no rigid stand-ins. Node positions are
 * the vertex buffer, so a frame costs a copy, and faces are listed again only when a beam breaks.
 */
import * as T from 'three/webgpu';
import { beamIsLive, NODE_ALIVE, NODE_PARKED } from '../src/core.ts';
import { RUBBLE_SAND, type RubbleScene } from '../src/rubble-scene.ts';
import type { Snapshot } from '../src/world.ts';

const SLEEP = { awake: new T.Color(0xff8a14), rigid: new T.Color(0x3f97ff) };
/** Seconds a cleared piece takes to shrink away. */
const SHRINK = 0.6;
/** The deform grid's vertices a side. */
const GRID = 65;

interface Going { nodes: number[]; at: number; from: Float32Array; x: number; y: number; z: number }

export class RubbleView {
  readonly group = new T.Group();
  /** Colour awake and rigid pieces. */
  colours = true;
  readonly #n: number;
  readonly #geometry = new T.BufferGeometry();
  readonly #pos: Float32Array;
  readonly #from: Float32Array;
  readonly #to: Float32Array;
  readonly #col: Float32Array;
  readonly #own: Float32Array;
  readonly #index: Uint32Array;
  /** Three nodes and three beams for every face there could be. */
  readonly #faces: number[] = [];
  readonly #struts: T.InstancedMesh;
  /** The player's rover keeps its own colour: these first nodes are never tinted. */
  readonly #plain: number;
  readonly #ends: Uint32Array;
  readonly #live: Uint8Array;
  readonly #radius: Float32Array;
  #strutList: number[] = [];
  #going: Going[] = [];
  #flags: ArrayLike<number> = [];
  readonly #sand: T.BufferGeometry;
  readonly #sandHeights = new Float64Array(GRID * GRID);

  constructor(scene: RubbleScene, ends: Uint32Array) {
    const n = (this.#n = scene.nodes);
    this.#plain = scene.player.span.node0 + scene.player.span.nodes;
    this.#pos = new Float32Array(n * 3);
    this.#from = new Float32Array(n * 3);
    this.#to = new Float32Array(n * 3);
    this.#col = new Float32Array(n * 3);
    this.#own = new Float32Array(n * 3);
    this.#ends = ends.slice();
    this.#live = new Uint8Array(scene.beams).fill(1);
    this.#radius = new Float32Array(scene.beams).fill(0.022);

    const c = new T.Color();
    const paint = (from: number, count: number): void => {
      for (let i = from; i < from + count; i++) c.toArray(this.#own, i * 3);
    };
    const beamsOf = (from: number, count: number): Map<number, number> => {
      const m = new Map<number, number>();
      for (let b = from; b < from + count; b++) {
        const [p, q] = [ends[b * 2]!, ends[b * 2 + 1]!];
        m.set(Math.min(p, q) * n + Math.max(p, q), b);
      }
      return m;
    };
    const face = (m: Map<number, number>, p: number, q: number, r: number): void => {
      const beam = (i: number, j: number): number => m.get(Math.min(i, j) * n + Math.max(i, j)) ?? -1;
      const [a, b, d] = [beam(p, q), beam(q, r), beam(r, p)];
      if (a >= 0 && b >= 0 && d >= 0) this.#faces.push(p, q, r, a, b, d);
    };
    /** A box of two rings of four: both ways of splitting each side, so one snapped diagonal leaves the other. */
    const box = (m: Map<number, number>, o: number): void => {
      const quads = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]] as const;
      for (const [p, q, r, s] of quads) {
        face(m, o + p, o + q, o + r);
        face(m, o + p, o + r, o + s);
      }
    };
    scene.pieces.forEach((p, k) => {
      const tone = ((k * 7919) % 101) / 101;
      if (p.rock) c.setHSL(0.07 + 0.04 * tone, 0.1, 0.36 + 0.16 * tone);
      else c.setHSL(0.09, 0.42, 0.42 + 0.12 * tone);
      paint(p.node0, p.nodes);
      box(beamsOf(p.beam0, p.beams), p.node0);
    });
    [scene.player, ...scene.crash].forEach((r, k) => {
      const s = r.span;
      const m = beamsOf(s.beam0, s.beams);
      c.set([0xc8452f, 0x2f7f8f, 0x8f7a2f][k]!);
      paint(s.node0, 12);
      box(m, s.node0);
      c.set(0x2a2d31);
      const wheel = (s.nodes - 12) / 4;
      const rim = wheel - 2;
      paint(s.node0 + 12, wheel * 4);
      for (let w = 0; w < 4; w++) {
        const o = s.node0 + 12 + w * wheel;
        for (let i = 0; i < rim; i++) for (const hub of [rim, rim + 1]) face(m, o + i, o + ((i + 1) % rim), o + hub);
      }
      // Tyres: the rim's own beams, thick.
      for (let b = s.beam0; b < s.beam0 + s.beams; b++) {
        const [i, j] = [ends[b * 2]! - s.node0 - 12, ends[b * 2 + 1]! - s.node0 - 12];
        const tyre = i >= 0 && j >= 0 && i % wheel < rim && j % wheel < rim;
        this.#radius[b] = tyre ? (k === 0 ? 0.13 : 0.08) : 0.035;
      }
    });

    this.#index = new Uint32Array((this.#faces.length / 6) * 3);
    this.#geometry.setAttribute('position', new T.BufferAttribute(this.#pos, 3).setUsage(T.DynamicDrawUsage));
    this.#geometry.setAttribute('color', new T.BufferAttribute(this.#col, 3).setUsage(T.DynamicDrawUsage));
    this.#geometry.setIndex(new T.BufferAttribute(this.#index, 1).setUsage(T.DynamicDrawUsage));
    const skin = new T.Mesh(this.#geometry, new T.MeshStandardMaterial({ vertexColors: true, flatShading: true, side: T.DoubleSide, roughness: 0.92 }));
    skin.castShadow = skin.receiveShadow = true;
    skin.frustumCulled = false;
    const rod = new T.CylinderGeometry(1, 1, 1, 6, 1);
    this.#struts = new T.InstancedMesh(rod, new T.MeshStandardMaterial({ roughness: 0.8 }), scene.beams);
    this.#struts.instanceMatrix.setUsage(T.DynamicDrawUsage);
    this.#struts.setColorAt(0, c);
    this.#struts.castShadow = true;
    this.#struts.frustumCulled = false;
    this.group.add(skin, this.#struts);
    this.#sand = this.#ground(scene);
    this.#list();
  }

  /** The still ground with a hole where the sand bed is, and the sand bed as its own mesh. */
  #ground(scene: RubbleScene): T.BufferGeometry {
    const t = scene.terrain;
    const inSand = (x: number, z: number): boolean => Math.abs(x) < RUBBLE_SAND && Math.abs(z) < RUBBLE_SAND;
    const make = (nx: number, nz: number, x0: number, z0: number, y: (i: number, j: number) => number, keep: (x: number, z: number) => boolean, colour: (x: number, y: number, z: number) => T.Color): T.BufferGeometry => {
      const pos = new Float32Array(nx * nz * 3), col = new Float32Array(nx * nz * 3), idx: number[] = [];
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
          const k = i + j * nx, x = x0 + i * t.cell, z = z0 + j * t.cell;
          pos.set([x, y(i, j), z], k * 3);
          colour(x, y(i, j), z).toArray(col, k * 3);
          if (i + 1 < nx && j + 1 < nz && keep(x + t.cell / 2, z + t.cell / 2)) idx.push(k, k + nx, k + 1, k + 1, k + nx, k + nx + 1);
        }
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(pos, 3));
      g.setAttribute('color', new T.BufferAttribute(col, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      const mesh = new T.Mesh(g, new T.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return g;
    };
    const c = new T.Color();
    const speck = (x: number, z: number): number => { const s = Math.sin(x * 12.99 + z * 78.23) * 43758.5; return s - Math.floor(s); };
    make(t.nx, t.nz, t.x0, t.z0, (i, j) => t.heights[i + j * t.nx]!, (x, z) => !inSand(x, z),
      (x, y, z) => c.setHSL(0.13 + Math.min(0.1, y * 0.03), 0.2, 0.43 + 0.05 * speck(x, z)));
    return make(GRID, GRID, -RUBBLE_SAND, -RUBBLE_SAND, () => 0, () => true, (x, _y, z) => c.setHSL(0.105, 0.38, 0.58 + 0.04 * speck(x, z)));
  }

  /** Lists the faces that hold and the struts no face covers. */
  #list(): void {
    const f = this.#faces, covered = new Uint8Array(this.#live.length);
    let n = 0;
    for (let k = 0; k < f.length; k += 6) {
      const [a, b, d] = [f[k + 3]!, f[k + 4]!, f[k + 5]!];
      if (!this.#live[a] || !this.#live[b] || !this.#live[d]) continue;
      this.#index[n++] = f[k]!; this.#index[n++] = f[k + 1]!; this.#index[n++] = f[k + 2]!;
      covered[a] = covered[b] = covered[d] = 1;
    }
    this.#geometry.setDrawRange(0, n);
    this.#geometry.index!.needsUpdate = true;
    this.#strutList = [];
    for (let b = 0; b < covered.length; b++) {
      if (!this.#live[b]) continue;
      // Inside a whole piece the other diagonals stay hidden: only a piece with something broken shows them.
      if (this.#radius[b]! > 0.05 || (!covered[b] && this.#torn.has(this.#root(b)))) this.#strutList.push(b);
    }
  }
  /** Pieces and rovers with a broken beam. */
  readonly #torn = new Set<number>();
  #root(b: number): number {
    return this.#owner[this.#ends[b * 2]!]!;
  }
  #owner: Int32Array = new Int32Array(0);

  /** Which piece each node was built in. Call once, before the first `take`. */
  own(scene: RubbleScene): void {
    this.#owner = new Int32Array(this.#n).fill(-1);
    [scene.player.span, ...scene.crash.map((r) => r.span), ...scene.pieces].forEach((s, k) => this.#owner.fill(k, s.node0, s.node0 + s.nodes));
  }

  /** The newest state from the simulation; `heights` is the deform grid's. */
  take(snap: Snapshot, asleep: ArrayLike<number>, nodeSegment: ArrayLike<number>, heights: Float64Array | null, first: boolean): void {
    this.#from.set(first ? snap.positions.subarray(0, this.#n * 3) : this.#to);
    this.#flags = snap.nodeFlags;
    const going = new Set(this.#going.flatMap((g) => g.nodes));
    for (let i = 0; i < this.#n; i++) {
      if ((snap.nodeFlags[i]! & NODE_ALIVE) === 0) continue;
      this.#to.set(snap.positions.subarray(i * 3, i * 3 + 3), i * 3);
    }
    let changed = false;
    for (let b = 0; b < this.#live.length; b++) {
      const on = beamIsLive(snap.beams.flags[b]!) ? 1 : 0;
      if (on === this.#live[b]) continue;
      if (going.has(this.#ends[b * 2]!)) continue; // drawn until it has shrunk away
      this.#live[b] = on;
      if (!on) this.#torn.add(this.#root(b));
      changed = true;
    }
    if (changed || first) this.#list();
    for (let i = 0; i < this.#n; i++) {
      const parked = (snap.nodeFlags[i]! & NODE_PARKED) !== 0;
      const s = nodeSegment[i]!;
      const tint = !this.colours || i < this.#plain || parked || going.has(i) ? null : asleep[s] === 1 ? SLEEP.rigid : SLEEP.awake;
      for (let a = 0; a < 3; a++) {
        const own = this.#own[i * 3 + a]!;
        this.#col[i * 3 + a] = tint === null ? own : own * 0.25 + tint.toArray()[a]! * 0.75;
      }
    }
    this.#geometry.attributes['color']!.needsUpdate = true;
    if (heights !== null) this.#dig(heights);
  }

  #dig(h: Float64Array): void {
    let moved = false;
    const p = this.#sand.attributes['position'] as T.BufferAttribute;
    for (let k = 0; k < h.length; k++) if (h[k] !== this.#sandHeights[k]) { this.#sandHeights[k] = h[k]!; p.setY(k, h[k]!); moved = true; }
    if (!moved) return;
    p.needsUpdate = true;
    this.#sand.computeVertexNormals();
    const c = this.#sand.attributes['color'] as T.BufferAttribute;
    const tone = new T.Color();
    for (let k = 0; k < h.length; k++) { tone.setHSL(0.1, 0.38, Math.max(0.3, 0.6 + Math.min(0.06, h[k]! * 0.35))); c.setXYZ(k, tone.r, tone.g, tone.b); }
    c.needsUpdate = true;
  }

  /** A piece the policy has just picked: it shrinks to its middle while the core takes it away. */
  clear(nodes: number[], x: number, y: number, z: number, now: number): void {
    const from = new Float32Array(nodes.length * 3);
    nodes.forEach((i, k) => from.set(this.#to.subarray(i * 3, i * 3 + 3), k * 3));
    this.#going.push({ nodes, at: now, from, x, y, z });
  }

  /** Draws the state `alpha` of the way from the last take to this one, at `now` seconds. */
  frame(alpha: number, now: number): void {
    for (let i = 0; i < this.#pos.length; i++) this.#pos[i] = this.#from[i]! + (this.#to[i]! - this.#from[i]!) * alpha;
    let ended = false;
    this.#going = this.#going.filter((g) => {
      const k = Math.max(0, 1 - (now - g.at) / SHRINK);
      g.nodes.forEach((i, j) => {
        this.#pos[i * 3] = g.x + (g.from[j * 3]! - g.x) * k;
        this.#pos[i * 3 + 1] = g.y * k + (g.from[j * 3 + 1]! - g.y) * k;
        this.#pos[i * 3 + 2] = g.z + (g.from[j * 3 + 2]! - g.z) * k;
      });
      // The core may refuse one: then its nodes are still alive and it is drawn as before.
      if (k > 0) return true;
      const dead = new Set(g.nodes.filter((i) => (this.#flags[i]! & NODE_ALIVE) === 0));
      for (let b = 0; b < this.#live.length; b++) if (dead.has(this.#ends[b * 2]!)) this.#live[b] = 0;
      ended = true;
      return false;
    });
    if (ended) this.#list();
    this.#geometry.attributes['position']!.needsUpdate = true;

    const m = this.#struts.instanceMatrix.array as Float32Array;
    const col = this.#struts.instanceColor!.array as Float32Array;
    const p = this.#pos;
    let n = 0;
    for (const b of this.#strutList) {
      const i = this.#ends[b * 2]! * 3, j = this.#ends[b * 2 + 1]! * 3;
      const dx = p[j]! - p[i]!, dy = p[j + 1]! - p[i + 1]!, dz = p[j + 2]! - p[i + 2]!;
      const len = Math.hypot(dx, dy, dz) || 1e-6;
      const ux = dx / len, uy = dy / len, uz = dz / len, r = this.#radius[b]!;
      // Any two directions across the rod: a cylinder looks the same whichever way it is turned.
      const flat = Math.abs(uy) < 0.9;
      let ax = flat ? uz : 0, ay = flat ? 0 : -uz, az = flat ? -ux : uy;
      const al = Math.hypot(ax, ay, az);
      ax /= al; ay /= al; az /= al;
      const bx = ay * uz - az * uy, by = az * ux - ax * uz, bz = ax * uy - ay * ux;
      m.set([ax * r, ay * r, az * r, 0, dx, dy, dz, 0, bx * r, by * r, bz * r, 0, (p[i]! + p[j]!) / 2, (p[i + 1]! + p[j + 1]!) / 2, (p[i + 2]! + p[j + 2]!) / 2, 1], n * 16);
      col.set(this.#col.subarray(i, i + 3), n * 3);
      n++;
    }
    this.#struts.count = n;
    this.#struts.instanceMatrix.needsUpdate = true;
    this.#struts.instanceColor!.needsUpdate = true;
  }

  /** The middle of `count` nodes from `node`, as drawn. */
  middle(node: number, count: number, out: T.Vector3): T.Vector3 {
    out.set(0, 0, 0);
    for (let i = node; i < node + count; i++) out.add(new T.Vector3().fromArray(this.#pos, i * 3));
    return out.divideScalar(count);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse((o) => {
      const mesh = o as T.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      (mesh.material as T.Material).dispose();
    });
  }
}
