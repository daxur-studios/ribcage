/**
 * Purpose: meshes that tear along open seams (plan 009, phase 9.2). A skinned mesh is cut in advance
 * at every seam so each vertex copy belongs to one side of it; while a seam is closed every copy keeps
 * the uncut mesh's binding (so positions are the uncut mesh's, to the last bit), and once the seam is
 * open each copy is bound to nodes of its own side only, so the two sides move apart on their own nodes.
 * Value: the page's shader needs no change: it places vertices from four nodes per vertex, and a cut
 * mesh is the same attributes with some vertices copied and some rebound. `shadeVertexF32` on the cut
 * attributes is therefore the shader's maths for a torn mesh. Open state comes from the `SeamTracker`
 * (break events alone). Read-only: this file builds arrays and never touches a world or the core.
 *
 * Pieces that separate (plan 009, phase 9.11): a vessel split is not always a seam cut (the break can run
 * through a segment or through a seam whose beams are only partly broken), so a face can still be bound
 * to nodes of two vessels. A second, event-driven rule fixes that: when the vessel read changes, every
 * triangle bound across vessels is rebound whole to one of them (the one with most of its weight), through
 * the same nearest-own-side rebind. It needs a copy per triangle (`unshared`), so two triangles that
 * share a vertex can go to different vessels. One-way: a face never goes back (the rig is for craft that
 * break up; a dock would not re-join faces). Read-only, no core change.
 *
 * How a vertex gets a side: per seam, the weight a vertex puts on the seam's child-side nodes against
 * its parent-side nodes decides (ties go to the parent). A triangle takes the side most of its three
 * vertices have. Every triangle then owns copies of its vertices: copies are shared by the triangles
 * of the same sides, so a vertex used by triangles of both sides is two copies, and no copy is on both.
 */

import { FLAT_TET, bindVertex, newBinding, skinAttributes, type SkinAttributes, type SkinBinding, type Tet } from '../skin.ts';
import type { FrameInput } from './frame-input.ts';
import type { Effect } from './layer.ts';
import { SeamTracker, type SeamTable } from './seams.ts';

/** A copy's (or a node's) side of a seam. */
export const SIDE_PARENT = 0;
export const SIDE_CHILD = 1;
/** Not in the seam's tree at all (no restriction from this seam). */
export const SIDE_NONE = 2;

/** The uncut mesh and what it was bound against: rest nodes, rest vertex positions, normals, triangles, binding. */
export interface TearSource {
  /** Node rest positions (three per node). */
  readonly rest: ArrayLike<number>;
  /** Vertex rest positions (three per vertex). */
  readonly positions: ArrayLike<number>;
  /** Vertex rest normals (three per vertex). */
  readonly normals: ArrayLike<number>;
  /** Three vertex indices per triangle. */
  readonly indices: ArrayLike<number>;
  readonly binding: SkinBinding;
}

/** The vessel of a dead node slot or a node added since the last check (as the core's `NO_VESSEL`). */
const NO_VESSEL = 0xffff_ffff;

/** Options of a cut mesh. */
export interface TearOptions {
  /** One vertex copy per triangle corner (never shared), so each triangle can take its own vessel. */
  readonly unshared?: boolean;
}

/** Nearest-node counts tried, in turn, when a copy has to be bound to its own side's nodes. */
const REBIND_CANDIDATES = [8, 16, 24];

/** A rebound copy whose best tetrahedron needs weights summing (in magnitude) above this is clamped into the tetrahedron. */
export const MAX_WEIGHT_SUM = 1.5;

/** A mesh cut at every seam of a table, with a binding that follows the seams' open state. */
export class TearMesh {
  readonly seamCount: number;
  /** Vertex copies; each belongs to exactly one side of every seam it is in. */
  readonly vertexCount: number;
  /** The uncut vertex each copy was made from. */
  readonly source: Uint32Array;
  /** Triangles, over copies: same triangle count and order as the uncut mesh. */
  readonly indices: Uint32Array;
  /** Per copy and seam (`copy * seamCount + seam`): `SIDE_PARENT`, `SIDE_CHILD` or `SIDE_NONE`. */
  readonly sides: Uint8Array;
  /** Per triangle and seam (`tri * seamCount + seam`): the side the triangle took. */
  readonly triangleSides: Uint8Array;
  /** The binding while every seam is closed: the uncut vertices' bindings, copied. */
  readonly closedBinding: SkinBinding;
  /** The binding now. Replaced (a new object) whenever the open set changes; `version` counts the changes. */
  binding: SkinBinding;
  version = 0;

  readonly #src: TearSource;
  readonly #nodes: number;
  readonly #nodeSide: Uint8Array;
  #open: boolean[];
  /** The binding the seams alone give (the vessel rule is applied on top of it). */
  #seamBinding: SkinBinding;
  /** The vessel read the binding was last made for. */
  #vessel: Uint32Array | null = null;
  /** Triangles still bound across vessels after the last pass (no usable nodes in any of their vessels). */
  unresolved = 0;
  /** Vertex copies the vessel rule rebound, over the mesh's life. */
  vesselRebinds = 0;
  readonly #unshared: boolean;

  constructor(src: TearSource, table: SeamTable, options: TearOptions = {}) {
    this.#unshared = options.unshared === true;
    this.#src = src;
    const seams = table.seams;
    const K = seams.length;
    const nodes = src.rest.length / 3;
    const V = src.binding.vertexCount;
    this.seamCount = K;
    this.#nodes = nodes;
    this.#open = new Array<boolean>(K).fill(false);

    const nodeSide = new Uint8Array(K * nodes).fill(SIDE_NONE);
    for (let k = 0; k < K; k++) {
      for (const n of seams[k]!.parentVertices) if (n < nodes) nodeSide[k * nodes + n] = SIDE_PARENT;
      for (const n of seams[k]!.childVertices) if (n < nodes) nodeSide[k * nodes + n] = SIDE_CHILD;
    }
    this.#nodeSide = nodeSide;

    // The side each uncut vertex leans to, per seam: the heavier of its child-side and parent-side weight.
    const vSide = new Uint8Array(V * K);
    for (let v = 0; v < V; v++) {
      for (let k = 0; k < K; k++) {
        let wp = 0;
        let wc = 0;
        for (let j = 0; j < 4; j++) {
          const w = Math.abs(src.binding.weights[v * 4 + j]!);
          const s = nodeSide[k * nodes + src.binding.nodes[v * 4 + j]!];
          if (s === SIDE_PARENT) wp += w;
          else if (s === SIDE_CHILD) wc += w;
        }
        vSide[v * K + k] = wc > wp ? SIDE_CHILD : wp > 0 ? SIDE_PARENT : SIDE_NONE;
      }
    }

    // Each triangle takes the side most of its vertices have; copies are keyed by vertex and triangle sides.
    const tris = Math.floor(src.indices.length / 3);
    const triangleSides = new Uint8Array(tris * K);
    const copyOf = new Map<string, number>();
    const source: number[] = [];
    const sides: number[] = [];
    const indices = new Uint32Array(tris * 3);
    for (let t = 0; t < tris; t++) {
      const vs = [src.indices[t * 3]!, src.indices[t * 3 + 1]!, src.indices[t * 3 + 2]!];
      let signature = '';
      for (let k = 0; k < K; k++) {
        let c0 = 0;
        let c1 = 0;
        for (const v of vs) {
          const s = vSide[v * K + k];
          if (s === SIDE_PARENT) c0++;
          else if (s === SIDE_CHILD) c1++;
        }
        const side = c1 > c0 ? SIDE_CHILD : c0 > 0 ? SIDE_PARENT : SIDE_NONE;
        triangleSides[t * K + k] = side;
        signature += side;
      }
      for (let j = 0; j < 3; j++) {
        const key = this.#unshared ? `${vs[j]}|${signature}|${t}|${j}` : `${vs[j]}|${signature}`;
        let c = copyOf.get(key);
        if (c === undefined) {
          c = source.length;
          copyOf.set(key, c);
          source.push(vs[j]!);
          for (let k = 0; k < K; k++) sides.push(triangleSides[t * K + k]!);
        }
        indices[t * 3 + j] = c;
      }
    }
    this.vertexCount = source.length;
    this.source = Uint32Array.from(source);
    this.sides = Uint8Array.from(sides);
    this.triangleSides = triangleSides;
    this.indices = indices;

    const closed = newBinding(this.vertexCount);
    for (let c = 0; c < this.vertexCount; c++) copyBinding(src.binding, this.source[c]!, closed, c);
    this.closedBinding = closed;
    this.binding = cloneBinding(closed);
    this.#seamBinding = this.binding;
  }

  /** The side of vertex copy `copy` for seam `seam`. */
  side(copy: number, seam: number): number {
    return this.sides[copy * this.seamCount + seam]!;
  }

  /** Whether seam `seam` is open in the current binding. */
  isOpen(seam: number): boolean {
    return this.#open[seam] === true;
  }

  /**
   * Brings the binding in line with which seams are open and, when `nodeVessel` is given, with the vessels
   * the nodes are in. Returns whether anything changed. Seams only open, so a closed seam never re-closes
   * through the tracker, but the call accepts any set.
   */
  sync(isOpen: (seam: number) => boolean, nodeVessel?: ArrayLike<number>): boolean {
    const open: boolean[] = [];
    let same = true;
    for (let k = 0; k < this.seamCount; k++) {
      open.push(isOpen(k));
      if (open[k] !== this.#open[k]) same = false;
    }
    let vesselsChanged = false;
    if (nodeVessel) {
      const last = this.#vessel;
      if (!last || last.length !== nodeVessel.length) vesselsChanged = true;
      else
        for (let i = 0; i < last.length; i++)
          if (last[i] !== nodeVessel[i]) {
            vesselsChanged = true;
            break;
          }
      if (vesselsChanged) this.#vessel = Uint32Array.from(nodeVessel);
    }
    if (same && !vesselsChanged) return false;
    let base = this.binding;
    if (!same) {
      this.#open = open;
      this.#seamBinding = this.#seamPass(open);
      base = this.#seamBinding;
    }
    let next = base;
    let rebound = 0;
    if (this.#vessel) {
      next = cloneBinding(base);
      rebound = this.#vesselPass(next, this.#vessel);
    }
    if (same && rebound === 0) return false;
    this.binding = next;
    this.version++;
    return true;
  }

  /** The binding the open seams alone give: every copy on its own side of every open seam. */
  #seamPass(open: readonly boolean[]): SkinBinding {
    const next = cloneBinding(this.closedBinding);
    const allowedCache = new Map<string, Int32Array>();
    const memo = new Map<string, SkinBinding | null>();
    const scratch = newBinding(1);
    for (let c = 0; c < this.vertexCount; c++) {
      const limits = this.#limits(c, open);
      if (limits.length === 0) continue;
      let ok = true;
      for (let j = 0; j < 4; j++) if (!this.#fits(limits, next.nodes[c * 4 + j]!)) ok = false;
      if (ok) continue;
      const key = limits.join(',');
      let allowed = allowedCache.get(key);
      if (!allowed) {
        const list: number[] = [];
        for (let n = 0; n < this.#nodes; n++) if (this.#fits(limits, n)) list.push(n);
        allowed = Int32Array.from(list);
        allowedCache.set(key, allowed);
      }
      this.#rebindMemo(c, key, allowed, scratch, next, memo);
    }
    return next;
  }

  /** Flat (seam, side) pairs that restrict copy `c` while `open` seams are open. */
  #limits(c: number, open: readonly boolean[]): number[] {
    const limits: number[] = [];
    for (let k = 0; k < this.seamCount; k++) if (open[k] && this.side(c, k) !== SIDE_NONE) limits.push(k, this.side(c, k));
    return limits;
  }

  #fits(limits: readonly number[], n: number): boolean {
    for (let i = 0; i < limits.length; i += 2) if (this.#nodeSide[limits[i]! * this.#nodes + n] !== limits[i + 1]) return false;
    return true;
  }

  /**
   * The vessel rule: every triangle whose copies are bound to nodes of more than one vessel has all its
   * copies rebound to nodes of one vessel (most weight first; ties to the lower vessel id; a vessel with
   * no usable tetrahedron is skipped). Returns the copies rebound.
   */
  #vesselPass(b: SkinBinding, nv: ArrayLike<number>): number {
    const tris = this.indices.length / 3;
    const open = this.#open;
    const scratch = newBinding(1);
    const allowedCache = new Map<string, Int32Array>();
    const memo = new Map<string, SkinBinding | null>();
    let rebound = 0;
    let unresolved = 0;
    const vesselOf = (n: number): number => (n < nv.length ? nv[n]! : NO_VESSEL);
    for (let t = 0; t < tris; t++) {
      const weight = new Map<number, number>();
      for (let j = 0; j < 3; j++) {
        const c = this.indices[t * 3 + j]!;
        for (let i = 0; i < 4; i++) {
          const v = vesselOf(b.nodes[c * 4 + i]!);
          weight.set(v, (weight.get(v) ?? 0) + Math.abs(b.weights[c * 4 + i]!));
        }
      }
      if (weight.size <= 1) continue;
      const order = [...weight.entries()]
        .sort((p, q) => (p[0] === NO_VESSEL ? 1 : 0) - (q[0] === NO_VESSEL ? 1 : 0) || q[1] - p[1] || p[0] - q[0])
        .map((e) => e[0]);
      let done = false;
      for (const target of order) {
        if (target === NO_VESSEL) continue;
        let ok = true;
        for (let j = 0; j < 3 && ok; j++) {
          const c = this.indices[t * 3 + j]!;
          let inside = true;
          for (let i = 0; i < 4; i++) if (vesselOf(b.nodes[c * 4 + i]!) !== target) inside = false;
          if (inside) continue;
          const limits = this.#limits(c, open);
          const key = `${limits.join(',')}|${target}`;
          let allowed = allowedCache.get(key);
          if (!allowed) {
            const list: number[] = [];
            for (let n = 0; n < this.#nodes; n++) if (vesselOf(n) === target && this.#fits(limits, n)) list.push(n);
            allowed = Int32Array.from(list);
            allowedCache.set(key, allowed);
          }
          try {
            this.#rebindMemo(c, key, allowed, scratch, b, memo);
            rebound++;
          } catch {
            ok = false;
          }
        }
        if (ok) {
          done = true;
          break;
        }
      }
      if (!done) unresolved++;
    }
    this.unresolved = unresolved;
    this.vesselRebinds += rebound;
    return rebound;
  }

  /** The shader's vertex attributes for the current binding (32-bit, as the page uploads them). */
  attributes(): SkinAttributes {
    return skinAttributes(this.binding);
  }

  /** `#rebind`, remembered per source vertex and allowed set (copies of one vertex bind the same way). */
  #rebindMemo(c: number, allowedKey: string, allowed: Int32Array, scratch: SkinBinding, out: SkinBinding, memo: Map<string, SkinBinding | null>): void {
    const key = `${this.source[c]}|${allowedKey}`;
    const hit = memo.get(key);
    if (hit === null) throw new Error('no tetrahedron (remembered)');
    if (hit) {
      copyBinding(hit, 0, out, c);
      return;
    }
    try {
      this.#rebind(c, allowed, scratch, out);
    } catch (e) {
      memo.set(key, null);
      throw e;
    }
    const kept = newBinding(1);
    copyBinding(out, c, kept, 0);
    memo.set(key, kept);
  }

  /**
   * Binds copy `c` to four of `allowed` nodes: the best-conditioned non-flat tetrahedron among the
   * nodes nearest its rest position (smallest sum of weight magnitudes, which is 1 when the point is inside).
   */
  #rebind(c: number, allowed: Int32Array, scratch: SkinBinding, out: SkinBinding): void {
    const src = this.#src;
    const v = this.source[c]!;
    const x = src.positions[v * 3]!;
    const y = src.positions[v * 3 + 1]!;
    const z = src.positions[v * 3 + 2]!;
    const d2 = (n: number): number => {
      const dx = src.rest[n * 3]! - x;
      const dy = src.rest[n * 3 + 1]! - y;
      const dz = src.rest[n * 3 + 2]! - z;
      return dx * dx + dy * dy + dz * dz;
    };
    const order = Array.from(allowed).sort((a, b) => d2(a) - d2(b) || a - b);
    for (const want of REBIND_CANDIDATES) {
      const near = order.slice(0, want);
      if (near.length < 4) break;
      let best = Infinity;
      let bestTet: Tet | null = null;
      for (let a = 0; a < near.length; a++)
        for (let b = a + 1; b < near.length; b++)
          for (let cc = b + 1; cc < near.length; cc++)
            for (let d = cc + 1; d < near.length; d++) {
              const score = tetScore(src.rest, near[a]!, near[b]!, near[cc]!, near[d]!, x, y, z);
              if (score === Infinity) continue;
              const tet: Tet = [near[a]!, near[b]!, near[cc]!, near[d]!];
              if (score < best - 1e-12) {
                best = score;
                bestTet = tet;
              }
            }
      if (bestTet) {
        bindVertex(src.rest, bestTet, x, y, z, src.normals[v * 3]!, src.normals[v * 3 + 1]!, src.normals[v * 3 + 2]!, scratch, 0);
        // A vertex far outside its tetrahedron would fly with a lever arm as the nodes move: clamp it into the hull
        // of the four nodes (non-negative weights summing to one), so it sticks to them and at worst cracks.
        if (best > MAX_WEIGHT_SUM) {
          let sum = 0;
          for (let j = 0; j < 4; j++) {
            const w = Math.max(0, scratch.weights[j]!);
            scratch.weights[j] = w;
            sum += w;
          }
          if (sum > 0) for (let j = 0; j < 4; j++) scratch.weights[j] = scratch.weights[j]! / sum;
          else scratch.weights[0] = 1;
        }
        copyBinding(scratch, 0, out, c);
        return;
      }
    }
    throw new Error(`vertex ${v} has no tetrahedron of its own side's nodes to bind to`);
  }
}

/** The tear effect: feeds a tracker every frame and keeps its meshes' bindings in line with the open seams. */
export class TearEffect implements Effect {
  readonly name = 'tear';
  readonly tracker: SeamTracker;
  readonly meshes: readonly TearMesh[];

  constructor(tracker: SeamTracker, meshes: readonly TearMesh[]) {
    this.tracker = tracker;
    this.meshes = meshes;
  }

  update(input: FrameInput): void {
    this.tracker.update(input);
    for (const m of this.meshes) m.sync((k) => this.tracker.isOpen(k), input.vessels.nodeVessel);
  }
}

/**
 * The sum of the weight magnitudes a point gets from four nodes (1 when it is inside), or Infinity for a flat
 * tetrahedron. The same arithmetic as `bindVertex` (so the same choices), without its allocations or throw.
 */
function tetScore(rest: ArrayLike<number>, i0: number, i1: number, i2: number, i3: number, x: number, y: number, z: number): number {
  const p0x = rest[i0 * 3]!;
  const p0y = rest[i0 * 3 + 1]!;
  const p0z = rest[i0 * 3 + 2]!;
  const e1x = rest[i1 * 3]! - p0x;
  const e1y = rest[i1 * 3 + 1]! - p0y;
  const e1z = rest[i1 * 3 + 2]! - p0z;
  const e2x = rest[i2 * 3]! - p0x;
  const e2y = rest[i2 * 3 + 1]! - p0y;
  const e2z = rest[i2 * 3 + 2]! - p0z;
  const e3x = rest[i3 * 3]! - p0x;
  const e3y = rest[i3 * 3 + 1]! - p0y;
  const e3z = rest[i3 * 3 + 2]! - p0z;
  const c1x = e2y * e3z - e2z * e3y;
  const c1y = e2z * e3x - e2x * e3z;
  const c1z = e2x * e3y - e2y * e3x;
  const det = e1x * c1x + e1y * c1y + e1z * c1z;
  const scale = Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z) * Math.sqrt(e2x * e2x + e2y * e2y + e2z * e2z) * Math.sqrt(e3x * e3x + e3y * e3y + e3z * e3z);
  if (!(Math.abs(det) > FLAT_TET * scale)) return Infinity;
  const c2x = e3y * e1z - e3z * e1y;
  const c2y = e3z * e1x - e3x * e1z;
  const c2z = e3x * e1y - e3y * e1x;
  const c3x = e1y * e2z - e1z * e2y;
  const c3y = e1z * e2x - e1x * e2z;
  const c3z = e1x * e2y - e1y * e2x;
  const dx = x - p0x;
  const dy = y - p0y;
  const dz = z - p0z;
  const w1 = (c1x * dx + c1y * dy + c1z * dz) / det;
  const w2 = (c2x * dx + c2y * dy + c2z * dz) / det;
  const w3 = (c3x * dx + c3y * dy + c3z * dz) / det;
  return Math.abs(1 - w1 - w2 - w3) + Math.abs(w1) + Math.abs(w2) + Math.abs(w3);
}

function copyBinding(from: SkinBinding, v: number, to: SkinBinding, c: number): void {
  for (let j = 0; j < 4; j++) {
    to.nodes[c * 4 + j] = from.nodes[v * 4 + j]!;
    to.weights[c * 4 + j] = from.weights[v * 4 + j]!;
  }
  for (let j = 0; j < 3; j++) to.restNormal[c * 3 + j] = from.restNormal[v * 3 + j]!;
}

function cloneBinding(b: SkinBinding): SkinBinding {
  return { vertexCount: b.vertexCount, nodes: Uint32Array.from(b.nodes), weights: Float64Array.from(b.weights), restNormal: Float64Array.from(b.restNormal) };
}
