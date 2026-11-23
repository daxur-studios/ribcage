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
 * How a vertex gets a side: per seam, the weight a vertex puts on the seam's child-side nodes against
 * its parent-side nodes decides (ties go to the parent). A triangle takes the side most of its three
 * vertices have. Every triangle then owns copies of its vertices: copies are shared by the triangles
 * of the same sides, so a vertex used by triangles of both sides is two copies, and no copy is on both.
 */

import { bindVertex, newBinding, skinAttributes, type SkinAttributes, type SkinBinding, type Tet } from '../skin.ts';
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

/** Nearest-node counts tried, in turn, when a copy has to be bound to its own side's nodes. */
const REBIND_CANDIDATES = [8, 16, 24];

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

  constructor(src: TearSource, table: SeamTable) {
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
        const key = `${vs[j]}|${signature}`;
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
   * Brings the binding in line with which seams are open. Returns whether anything changed. Seams
   * only open, so a closed seam never re-closes through the tracker, but the call accepts any set.
   */
  sync(isOpen: (seam: number) => boolean): boolean {
    const open: boolean[] = [];
    let same = true;
    for (let k = 0; k < this.seamCount; k++) {
      open.push(isOpen(k));
      if (open[k] !== this.#open[k]) same = false;
    }
    if (same) return false;
    this.#open = open;
    const next = cloneBinding(this.closedBinding);
    const allowedCache = new Map<string, Int32Array>();
    const scratch = newBinding(1);
    for (let c = 0; c < this.vertexCount; c++) {
      const limits: number[] = [];
      for (let k = 0; k < this.seamCount; k++) if (open[k] && this.side(c, k) !== SIDE_NONE) limits.push(k, this.side(c, k));
      if (limits.length === 0) continue;
      const fits = (n: number): boolean => {
        for (let i = 0; i < limits.length; i += 2) if (this.#nodeSide[limits[i]! * this.#nodes + n] !== limits[i + 1]) return false;
        return true;
      };
      let ok = true;
      for (let j = 0; j < 4; j++) if (!fits(next.nodes[c * 4 + j]!)) ok = false;
      if (ok) continue;
      const key = limits.join(',');
      let allowed = allowedCache.get(key);
      if (!allowed) {
        const list: number[] = [];
        for (let n = 0; n < this.#nodes; n++) if (fits(n)) list.push(n);
        allowed = Int32Array.from(list);
        allowedCache.set(key, allowed);
      }
      this.#rebind(c, allowed, scratch, next);
    }
    this.binding = next;
    this.version++;
    return true;
  }

  /** The shader's vertex attributes for the current binding (32-bit, as the page uploads them). */
  attributes(): SkinAttributes {
    return skinAttributes(this.binding);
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
              const tet: Tet = [near[a]!, near[b]!, near[cc]!, near[d]!];
              try {
                bindVertex(src.rest, tet, x, y, z, src.normals[v * 3]!, src.normals[v * 3 + 1]!, src.normals[v * 3 + 2]!, scratch, 0);
              } catch {
                continue;
              }
              const score = Math.abs(scratch.weights[0]!) + Math.abs(scratch.weights[1]!) + Math.abs(scratch.weights[2]!) + Math.abs(scratch.weights[3]!);
              if (score < best - 1e-12) {
                best = score;
                bestTet = tet;
              }
            }
      if (bestTet) {
        bindVertex(src.rest, bestTet, x, y, z, src.normals[v * 3]!, src.normals[v * 3 + 1]!, src.normals[v * 3 + 2]!, scratch, 0);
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
    for (const m of this.meshes) m.sync((k) => this.tracker.isOpen(k));
  }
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
