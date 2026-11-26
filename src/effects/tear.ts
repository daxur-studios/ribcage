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
 * Faces across a gap (plan 010, phase 10.3b): vessel connectivity alone cannot say where a face is stretched (a thread
 * of surviving beams keeps two far pieces in one vessel, and a face rebound whole to its own side sticks out into the
 * gap). So every frame, a face on a broken beam (one the core's own flags list, with both ends among the nodes the
 * face hangs on, the ends themselves more than `STRETCH_HIDE` times their rest distance apart, and no two alive beams
 * joining them) is hidden when the binding it had before any cut would draw an edge longer than `STRETCH_HIDE` times
 * its rest length plus `STRETCH_SLACK`; a rebound face is hidden when its own binding would. A face far from every
 * broken beam is not touched by this rule, so a wing that flexes keeps its skin. Decided per frame from the drawn
 * geometry, never sticky, so a face whose pieces come back is drawn again.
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
/** The core's `BEAM_*` flags (`core.ts` is a type-only import here). */
const BEAM_ALIVE = 1;
const BEAM_BROKEN = 2;

/** Options of a cut mesh. */
export interface TearOptions {
  /** One vertex copy per triangle corner (never shared), so each triangle can take its own vessel. */
  readonly unshared?: boolean;
  /** Test only: replaces `MAX_WEIGHT_SUM` (`Infinity` turns the weight-sum limit and its hiding off). */
  readonly maxWeightSum?: number;
  /** Test only: replaces `STRETCH_HIDE` (`Infinity` turns the stretch hiding off). */
  readonly stretchHide?: number;
  /** The two nodes of every beam slot, as the core lists them: with a frame's beam flags they say which faces hang on a broken beam. */
  readonly beamEnds?: Uint32Array;
}

/** Nearest-node counts tried, in turn, when a copy has to be bound to its own side's nodes. */
const REBIND_CANDIDATES = [8, 16, 24];

/**
 * The largest sum of weight magnitudes a rebound copy may have (1 inside its tetrahedron). Above it the copy
 * would follow its nodes with a lever arm, so its triangle is hidden (a crack) instead of drawn stretched.
 */
export const MAX_WEIGHT_SUM = 3;

/** A rebinding tetrahedron whose node pair is this many times its rest distance apart (or nearer) is torn. */
const TORN_STRETCH = 1.25;
/** Added to a torn tetrahedron's score, so it is a last resort (and its triangle is hidden). */
const TORN_PENALTY = 1000;
/**
 * A triangle is hidden once an edge of the face its original (or current) binding draws is longer than this many times
 * its rest length (plus `STRETCH_SLACK`): the nodes it hangs on have moved apart, so the face would stretch across the gap.
 */
export const STRETCH_HIDE = 1.02;
/** Metres an edge may grow beyond `STRETCH_HIDE` times its rest length before its triangle is hidden. */
const STRETCH_SLACK = 0.004;
/**
 * The largest weight sum a face rebound whole to its home piece may have (plan 010, phase 10.3c). A small piece (a nose
 * pod of five nodes) has no tetrahedron near its skin, so its faces need a lever arm; an affine binding still follows a
 * rigid piece exactly, and the per-frame stretch rule hides a face the moment its piece deforms under it. The plane's
 * nose faces need at most 3.2; 8 leaves room for other small pieces while a node's jitter is amplified at most 8 times.
 */
export const HOME_WEIGHT_SUM = 8;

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
  /** Node positions now (when the caller gives them): a tetrahedron already pulled apart is not rebound to. */
  #pos: ArrayLike<number> | null = null;
  /** `#score` for the seam binding. */
  #seamScore: Float64Array;
  /** The binding before the geometric hiding (seams, vessels, weight sum). */
  #base: SkinBinding;
  /** Per triangle: 1 while the geometric rule hides it in `binding`. */
  #shown: Uint8Array;
  /** Per triangle: 1 when a broken beam has both ends among the nodes its corners hang on (before any cut). */
  #tornTris: Uint8Array;
  /** Flat (triangle, dead beam) pairs behind `#tornTris`. */
  #tornPairs: Int32Array = new Int32Array(0);
  /** The broken beam slots last seen, so the torn set is made again only when they change. */
  #broken: Uint32Array = new Uint32Array(0);
  readonly #beamEnds: Uint32Array | null;
  /** Per node: the triangles whose corners hang on it (before any cut); made on the first broken beam. */
  #nodeTris: Int32Array[] | null = null;
  /** Whether the last vessel pass rebound anything. */
  #lastRebound = 0;
  readonly #scratch = new Float64Array(9);
  /** The vessel read the binding was last made for. */
  #vessel: Uint32Array | null = null;
  /** Triangles still bound across vessels after the last pass (no usable nodes in any of their vessels). */
  unresolved = 0;
  /** Vertex copies the vessel rule rebound, over the mesh's life. */
  vesselRebinds = 0;
  /** Triangles hidden in the current binding: a corner could not be bound to its own nodes without a lever arm. */
  hidden = 0;
  /** Per copy: the weight-magnitude sum of its rebinding in the binding being built (0 when not rebound). */
  #score: Float64Array;
  /** Per copy: the node nearest its rest position, whose vessel is the piece the copy lies on (10.3c). */
  readonly #homeNode: Uint32Array;
  /** Per triangle: 1 when the vessel rule bound it whole to the piece all three corners lie on. */
  #homeBound: Uint8Array;
  readonly #unshared: boolean;
  readonly #maxWeightSum: number;
  readonly #stretchHide: number;

  constructor(src: TearSource, table: SeamTable, options: TearOptions = {}) {
    this.#unshared = options.unshared === true;
    this.#maxWeightSum = options.maxWeightSum ?? MAX_WEIGHT_SUM;
    this.#stretchHide = options.stretchHide ?? STRETCH_HIDE;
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
    this.#base = this.binding;
    // Sized for every copy from the start: scores are written whether or not a seam ever opens (10.3b).
    this.#seamScore = new Float64Array(this.vertexCount);
    this.#score = this.#seamScore;
    this.#shown = new Uint8Array(tris);
    this.#tornTris = new Uint8Array(tris);
    this.#homeBound = new Uint8Array(tris);
    this.#beamEnds = options.beamEnds ?? null;
    // The piece a copy lies on is the one of its nearest node at rest (ties to the lower node), not the one its binding
    // leans on: a small piece's skin is often bound mostly to its neighbour's nodes.
    const homeOf = new Map<number, number>();
    this.#homeNode = new Uint32Array(this.vertexCount);
    for (let c = 0; c < this.vertexCount; c++) {
      const v = this.source[c]!;
      let best = homeOf.get(v);
      if (best === undefined) {
        let bd = Infinity;
        best = 0;
        const x = src.positions[v * 3]!;
        const y = src.positions[v * 3 + 1]!;
        const z = src.positions[v * 3 + 2]!;
        for (let n = 0; n < nodes; n++) {
          const dx = src.rest[n * 3]! - x;
          const dy = src.rest[n * 3 + 1]! - y;
          const dz = src.rest[n * 3 + 2]! - z;
          const d = dx * dx + dy * dy + dz * dz;
          if (d < bd) {
            bd = d;
            best = n;
          }
        }
        homeOf.set(v, best);
      }
      this.#homeNode[c] = best;
    }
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
  sync(isOpen: (seam: number) => boolean, nodeVessel?: ArrayLike<number>, positions?: ArrayLike<number>, beamFlags?: ArrayLike<number>): boolean {
    this.#pos = positions ?? null;
    const tornChanged = beamFlags ? this.#tornPass(beamFlags) : false;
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
    let baseChanged = false;
    if (!same || vesselsChanged) {
      if (!same) {
        this.#open = open;
        this.#seamScore = new Float64Array(this.vertexCount);
        this.#score = this.#seamScore;
        this.#seamBinding = this.#seamPass(open);
      }
      const next = cloneBinding(this.#seamBinding);
      this.#score = Float64Array.from(this.#seamScore);
      let rebound = 0;
      if (this.#vessel) rebound = this.#vesselPass(next, this.#vessel);
      if (!same || rebound > 0 || this.#lastRebound > 0) {
        this.#hidePass(next);
        this.#base = next;
        baseChanged = true;
      }
      this.#lastRebound = rebound;
    }
    const shown = this.#pos ? this.#stretchSet() : new Uint8Array(this.#shown.length);
    let differs = baseChanged || tornChanged;
    if (!differs) for (let t = 0; t < shown.length; t++) if (shown[t] !== this.#shown[t]) differs = true;
    if (!differs) return false;
    this.#shown = shown;
    const b = cloneBinding(this.#base);
    let hidden = 0;
    for (let t = 0; t < shown.length; t++) {
      if (shown[t]) collapse(b, this.indices, t);
      if (isCollapsed(b, this.indices[t * 3]!)) hidden++;
    }
    this.hidden = hidden;
    this.binding = b;
    this.version++;
    return true;
  }

  /**
   * The triangles to hide for stretch now: those whose pre-cut binding (the one every face has before a break) or
   * current binding draws an edge past `STRETCH_HIDE` times its rest length. A triangle the base already hides is
   * left alone.
   */
  #stretchSet(): Uint8Array {
    const out = new Uint8Array(this.indices.length / 3);
    if (!(this.#stretchHide < Infinity)) return out;
    const parted = this.#partedTris();
    const base = this.#base;
    const closed = this.closedBinding;
    for (let t = 0; t < out.length; t++) {
      const c0 = this.indices[t * 3]!;
      if (isCollapsed(base, c0)) continue;
      const rebound = this.#score[c0]! > 0;
      // A face bound whole to the piece it lies on is drawn by that piece alone, wherever its pre-cut binding would put it.
      if (this.#homeBound[t] === 1) {
        if (this.#stretched(base, t)) out[t] = 1;
      } else if (parted[t] === 1 && this.#stretched(closed, t)) out[t] = 1;
      else if (rebound && this.#stretched(base, t)) out[t] = 1;
    }
    return out;
  }

  /**
   * Marks the triangles that hang on a broken beam: one whose slot is dead (broken, or removed) in `flags` and whose two
   * nodes are both among the nodes the triangle's corners are bound to before any cut. Made again only when the set of
   * dead slots changes. Returns whether it did.
   */
  #tornPass(flags: ArrayLike<number>): boolean {
    const ends = this.#beamEnds;
    if (!ends) return false;
    const n = Math.min(flags.length, ends.length / 2);
    const dead: number[] = [];
    for (let k = 0; k < n; k++) if ((flags[k]! & BEAM_ALIVE) === 0 || (flags[k]! & BEAM_BROKEN) !== 0) dead.push(k);
    const last = this.#broken;
    let same = last.length === dead.length;
    if (same) for (let i = 0; i < dead.length; i++) if (last[i] !== dead[i]) { same = false; break; }
    if (same) return false;
    this.#broken = Uint32Array.from(dead);
    if (!this.#nodeTris) {
      const lists: number[][] = Array.from({ length: this.#nodes }, () => []);
      const closed = this.closedBinding;
      for (let t = 0; t < this.indices.length / 3; t++)
        for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
          const node = closed.nodes[this.indices[t * 3 + j]! * 4 + i]!;
          const l = lists[node];
          if (l && l[l.length - 1] !== t) l.push(t);
        }
      this.#nodeTris = lists.map((l) => Int32Array.from(l));
    }
    // Two alive beams joining the ends of a dead one (a triangle of the lattice still holds) keep the break shut: the
    // beam is only a crack inside one piece, and its faces are drawn as before.
    const adj: number[][] = Array.from({ length: this.#nodes }, () => []);
    for (let k = 0; k < n; k++) {
      if ((flags[k]! & BEAM_ALIVE) === 0 || (flags[k]! & BEAM_BROKEN) !== 0) continue;
      adj[ends[k * 2]!]?.push(ends[k * 2 + 1]!);
      adj[ends[k * 2 + 1]!]?.push(ends[k * 2]!);
    }
    const torn = new Uint8Array(this.#tornTris.length);
    const pairs: number[] = [];
    const closed = this.closedBinding;
    for (const k of dead) {
      const a = ends[k * 2]!;
      const b = ends[k * 2 + 1]!;
      const near = this.#nodeTris[a];
      if (!near) continue;
      const na = adj[a]!;
      const nb = adj[b]!;
      if (na.some((c) => nb.includes(c))) continue;
      for (const t of near) {
        hit: for (let j = 0; j < 3; j++)
          for (let i = 0; i < 4; i++)
            if (closed.nodes[this.indices[t * 3 + j]! * 4 + i] === b) {
              torn[t] = 1;
              pairs.push(t, k);
              break hit;
            }
      }
    }
    this.#tornTris = torn;
    this.#tornPairs = Int32Array.from(pairs);
    return true;
  }

  /**
   * The torn triangles with a dead beam whose two ends have moved apart now (past `STRETCH_HIDE` times its rest length plus
   * `STRETCH_SLACK`): a break whose sides are still together, or that only crumples inside one piece, hides nothing.
   */
  #partedTris(): Uint8Array {
    const out = new Uint8Array(this.#tornTris.length);
    const ends = this.#beamEnds;
    const pos = this.#pos;
    if (!ends || !pos) return out;
    const rest = this.#src.rest;
    const state = new Map<number, boolean>();
    const p = this.#tornPairs;
    for (let i = 0; i < p.length; i += 2) {
      const t = p[i]!;
      if (out[t] === 1) continue;
      const k = p[i + 1]!;
      let apart = state.get(k);
      if (apart === undefined) {
        const a = ends[k * 2]! * 3;
        const b = ends[k * 2 + 1]! * 3;
        const r = Math.hypot(rest[a]! - rest[b]!, rest[a + 1]! - rest[b + 1]!, rest[a + 2]! - rest[b + 2]!);
        const lim = this.#stretchHide * r + STRETCH_SLACK;
        const dx = pos[a]! - pos[b]!;
        const dy = pos[a + 1]! - pos[b + 1]!;
        const dz = pos[a + 2]! - pos[b + 2]!;
        apart = dx * dx + dy * dy + dz * dz > lim * lim;
        state.set(k, apart);
      }
      if (apart) out[t] = 1;
    }
    return out;
  }

  /** The binding the open seams alone give: every copy on its own side of every open seam. */
  #seamPass(open: readonly boolean[]): SkinBinding {
    const next = cloneBinding(this.closedBinding);
    const allowedCache = new Map<string, Int32Array>();
    const memo = new Map<string, { b: SkinBinding; score: number } | null>();
    const scratch = newBinding(1);
    if (this.#unshared) {
      // One copy per corner: a triangle with a corner on the wrong side is rebound whole, all three corners to one
      // tetrahedron of its own side, so it moves as one piece (corners on different node sets would pull it apart).
      for (let t = 0; t < this.indices.length / 3; t++) {
        const c0 = this.indices[t * 3]!;
        const limits = this.#limits(c0, open);
        if (limits.length === 0) continue;
        let ok = true;
        for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) if (!this.#fits(limits, next.nodes[this.indices[t * 3 + j]! * 4 + i]!)) ok = false;
        if (ok) continue;
        const key = limits.join(',');
        let allowed = allowedCache.get(key);
        if (!allowed) {
          const list: number[] = [];
          for (let n = 0; n < this.#nodes; n++) if (this.#fits(limits, n)) list.push(n);
          allowed = Int32Array.from(list);
          allowedCache.set(key, allowed);
        }
        const score = this.#rebindTri(t, allowed, next, true);
        for (let j = 0; j < 3; j++) this.#score[this.indices[t * 3 + j]!] = score;
      }
      return next;
    }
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
      this.#score[c] = this.#rebindMemo(c, key, allowed, scratch, next, c, memo);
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
    const memo = new Map<string, { b: SkinBinding; score: number } | null>();
    let rebound = 0;
    let unresolved = 0;
    const tri = newBinding(3);
    const bestTri = newBinding(3);
    const triScore = new Float64Array(3);
    const bestScore = new Float64Array(3);
    const vesselOf = (n: number): number => (n < nv.length ? nv[n]! : NO_VESSEL);
    const homeCap = Math.max(HOME_WEIGHT_SUM, this.#maxWeightSum);
    this.#homeBound = new Uint8Array(tris);
    for (let t = 0; t < tris; t++) {
      const weight = new Map<number, number>();
      for (let j = 0; j < 3; j++) {
        const c = this.indices[t * 3 + j]!;
        for (let i = 0; i < 4; i++) {
          const v = vesselOf(b.nodes[c * 4 + i]!);
          weight.set(v, (weight.get(v) ?? 0) + Math.abs(b.weights[c * 4 + i]!));
        }
      }
      // The piece the face lies on, when all three corners lie on one (10.3c).
      const h = vesselOf(this.#homeNode[this.indices[t * 3]!]!);
      const home = h !== NO_VESSEL && vesselOf(this.#homeNode[this.indices[t * 3 + 1]!]!) === h && vesselOf(this.#homeNode[this.indices[t * 3 + 2]!]!) === h ? h : NO_VESSEL;
      if (weight.size <= 1 && (home === NO_VESSEL || weight.has(home))) {
        // Already on its own piece (the seams put it there): it keeps a lever arm up to `HOME_WEIGHT_SUM` too.
        if (home !== NO_VESSEL && weight.has(home)) {
          let worst = 0;
          for (let j = 0; j < 3; j++) worst = Math.max(worst, this.#score[this.indices[t * 3 + j]!]!);
          if (worst > 0 && worst <= homeCap) this.#homeBound[t] = 1;
        }
        continue;
      }
      const order = [...weight.entries()]
        .sort((p, q) => (p[0] === NO_VESSEL ? 1 : 0) - (q[0] === NO_VESSEL ? 1 : 0) || q[1] - p[1] || p[0] - q[0])
        .map((e) => e[0])
        .filter((v) => v !== home);
      if (home !== NO_VESSEL) order.unshift(home);
      // The face's own piece is tried first and keeps it while it holds the face with at most `HOME_WEIGHT_SUM`; else each
      // vessel in turn (most weight first) is tried; the first that holds every corner without a lever arm takes the
      // triangle, else the one whose worst corner is held best (the triangle is then hidden).
      let bestWorst = Infinity;
      let bestRebound = 0;
      let bestTarget = NO_VESSEL;
      for (const target of order) {
        if (target === NO_VESSEL) continue;
        let ok = true;
        let worst = 0;
        let count = 0;
        let inside = true;
        for (let j = 0; j < 3; j++) {
          const c = this.indices[t * 3 + j]!;
          copyBinding(b, c, tri, j);
          triScore[j] = this.#score[c]!;
          worst = Math.max(worst, triScore[j]!);
          for (let i = 0; i < 4; i++) if (vesselOf(b.nodes[c * 4 + i]!) !== target) inside = false;
        }
        if (!inside) {
          // All three corners onto one tetrahedron of the target's nodes (on every corner's side of the open seams).
          const lim = [0, 1, 2].map((j) => this.#limits(this.indices[t * 3 + j]!, open));
          const key = `${lim.map((l) => l.join(',')).join(';')}|${target}`;
          let allowed = allowedCache.get(key);
          if (!allowed) {
            const list: number[] = [];
            for (let n = 0; n < this.#nodes; n++) if (vesselOf(n) === target && lim.every((l) => this.#fits(l, n))) list.push(n);
            allowed = Int32Array.from(list);
            allowedCache.set(key, allowed);
          }
          const memoKey = `${t}|${key}`;
          const hit = memo.get(memoKey);
          if (hit === null) ok = false;
          else if (hit) {
            for (let j = 0; j < 3; j++) copyBinding(hit.b, j, tri, j);
            worst = hit.score;
          } else {
            try {
              worst = this.#rebindTri(t, allowed, tri, false);
              const kept = newBinding(3);
              for (let j = 0; j < 3; j++) copyBinding(tri, j, kept, j);
              memo.set(memoKey, { b: kept, score: worst });
            } catch {
              memo.set(memoKey, null);
              ok = false;
            }
          }
          triScore.fill(worst);
          count = 3;
        }
        if (target === home && ok && worst <= homeCap) {
          bestWorst = worst;
          bestRebound = count;
          bestTarget = target;
          for (let j = 0; j < 3; j++) copyBinding(tri, j, bestTri, j);
          bestScore.set(triScore);
          break;
        }
        if (!ok || !(worst < bestWorst)) continue;
        bestWorst = worst;
        bestRebound = count;
        bestTarget = target;
        for (let j = 0; j < 3; j++) copyBinding(tri, j, bestTri, j);
        bestScore.set(triScore);
        if (worst <= this.#maxWeightSum) break;
      }
      if (bestWorst === Infinity) {
        unresolved++;
        continue;
      }
      if (bestTarget === home) this.#homeBound[t] = 1;
      for (let j = 0; j < 3; j++) {
        const c = this.indices[t * 3 + j]!;
        copyBinding(bestTri, j, b, c);
        this.#score[c] = bestScore[j]!;
      }
      rebound += bestRebound;
    }
    this.unresolved = unresolved;
    this.vesselRebinds += rebound;
    return rebound;
  }

  /** The shader's vertex attributes for the current binding (32-bit, as the page uploads them). */
  attributes(): SkinAttributes {
    return skinAttributes(this.binding);
  }

  /**
   * `#rebind` of copy `c` into slot `slot` of `out`, remembered per source vertex and allowed set (copies of one
   * vertex bind the same way). Returns the binding's weight-magnitude sum.
   */
  #rebindMemo(c: number, allowedKey: string, allowed: Int32Array, scratch: SkinBinding, out: SkinBinding, slot: number, memo: Map<string, { b: SkinBinding; score: number } | null>): number {
    const key = `${this.source[c]}|${allowedKey}`;
    const hit = memo.get(key);
    if (hit === null) throw new Error('no tetrahedron (remembered)');
    if (hit) {
      copyBinding(hit.b, 0, out, slot);
      return hit.score;
    }
    let score: number;
    try {
      score = this.#rebind(c, allowed, scratch);
    } catch (e) {
      memo.set(key, null);
      throw e;
    }
    const kept = newBinding(1);
    copyBinding(scratch, 0, kept, 0);
    memo.set(key, { b: kept, score });
    copyBinding(scratch, 0, out, slot);
    return score;
  }

  /**
   * Binds the three corners of triangle `t` to one tetrahedron of `allowed` nodes: the one among the nodes
   * nearest the triangle's rest centre whose worst corner has the smallest weight-magnitude sum. Writes the
   * corners to their copies' slots of `out` (`inPlace`) or to slots 0..2. Returns that worst sum.
   */
  #rebindTri(t: number, allowed: Int32Array, out: SkinBinding, inPlace: boolean): number {
    const src = this.#src;
    const vs = [0, 1, 2].map((j) => this.source[this.indices[t * 3 + j]!]!);
    const p = vs.map((v) => [src.positions[v * 3]!, src.positions[v * 3 + 1]!, src.positions[v * 3 + 2]!] as const);
    const cx = (p[0]![0] + p[1]![0] + p[2]![0]) / 3;
    const cy = (p[0]![1] + p[1]![1] + p[2]![1]) / 3;
    const cz = (p[0]![2] + p[1]![2] + p[2]![2]) / 3;
    const d2 = (n: number): number => {
      const dx = src.rest[n * 3]! - cx;
      const dy = src.rest[n * 3 + 1]! - cy;
      const dz = src.rest[n * 3 + 2]! - cz;
      return dx * dx + dy * dy + dz * dz;
    };
    const order = Array.from(allowed).sort((a, b) => d2(a) - d2(b) || a - b);
    let best = Infinity;
    let bestTet: Tet | null = null;
    for (const want of REBIND_CANDIDATES) {
      const near = order.slice(0, want);
      if (near.length < 4) break;
      for (let a = 0; a < near.length; a++)
        for (let b = a + 1; b < near.length; b++)
          for (let cc = b + 1; cc < near.length; cc++)
            for (let d = cc + 1; d < near.length; d++) {
              let score = 0;
              for (let j = 0; j < 3 && score < best; j++) score = Math.max(score, tetScore(src.rest, near[a]!, near[b]!, near[cc]!, near[d]!, p[j]![0], p[j]![1], p[j]![2]));
              if (score < best) score += this.#torn(near[a]!, near[b]!, near[cc]!, near[d]!);
              if (score < best - 1e-12) {
                best = score;
                bestTet = [near[a]!, near[b]!, near[cc]!, near[d]!];
              }
            }
      if (best <= this.#maxWeightSum || near.length < want) break;
    }
    if (!bestTet) throw new Error(`triangle ${t} has no tetrahedron of its own side's nodes to bind to`);
    for (let j = 0; j < 3; j++) {
      const v = vs[j]!;
      bindVertex(src.rest, bestTet, p[j]![0], p[j]![1], p[j]![2], src.normals[v * 3]!, src.normals[v * 3 + 1]!, src.normals[v * 3 + 2]!, out, inPlace ? this.indices[t * 3 + j]! : j);
    }
    return best;
  }

  /** Whether triangle `t`, drawn from `b` at the current positions, has an edge past `STRETCH_HIDE` times its rest length. */
  #stretched(b: SkinBinding, t: number): boolean {
    const pos = this.#pos!;
    const src = this.#src.positions;
    const q = this.#scratch;
    for (let j = 0; j < 3; j++) {
      const c = this.indices[t * 3 + j]! * 4;
      let x = 0;
      let y = 0;
      let z = 0;
      for (let i = 0; i < 4; i++) {
        const w = b.weights[c + i]!;
        const n = b.nodes[c + i]! * 3;
        x += w * pos[n]!;
        y += w * pos[n + 1]!;
        z += w * pos[n + 2]!;
      }
      q[j * 3] = x;
      q[j * 3 + 1] = y;
      q[j * 3 + 2] = z;
    }
    const limit = this.#stretchHide;
    for (let j = 0; j < 3; j++) {
      const k = (j + 1) % 3;
      const u = this.source[this.indices[t * 3 + j]!]! * 3;
      const v = this.source[this.indices[t * 3 + k]!]! * 3;
      const rest = Math.hypot(src[u]! - src[v]!, src[u + 1]! - src[v + 1]!, src[u + 2]! - src[v + 2]!);
      const lim = limit * rest + STRETCH_SLACK;
      const dx = q[j * 3]! - q[k * 3]!;
      const dy = q[j * 3 + 1]! - q[k * 3 + 1]!;
      const dz = q[j * 3 + 2]! - q[k * 3 + 2]!;
      if (dx * dx + dy * dy + dz * dz > lim * lim) return true;
    }
    return false;
  }

  /**
   * `TORN_PENALTY` when the four nodes are already pulled apart (a pair more than `TORN_STRETCH` times its rest
   * distance apart, or nearer than its inverse: the piece is torn between them), else 0. Such a tetrahedron is
   * only used when nothing else holds the copy, and then its triangle is hidden.
   */
  #torn(i0: number, i1: number, i2: number, i3: number): number {
    const pos = this.#pos;
    if (!pos) return 0;
    const rest = this.#src.rest;
    const ids = [i0, i1, i2, i3];
    for (let a = 0; a < 4; a++)
      for (let b = a + 1; b < 4; b++) {
        const m = ids[a]! * 3;
        const n = ids[b]! * 3;
        const r = Math.hypot(rest[m]! - rest[n]!, rest[m + 1]! - rest[n + 1]!, rest[m + 2]! - rest[n + 2]!);
        const d = Math.hypot(pos[m]! - pos[n]!, pos[m + 1]! - pos[n + 1]!, pos[m + 2]! - pos[n + 2]!);
        if (d > TORN_STRETCH * r || d * TORN_STRETCH < r) return TORN_PENALTY;
      }
    return 0;
  }

  /**
   * Hides every triangle with a corner rebound with a weight sum above `MAX_WEIGHT_SUM`: its three copies are
   * bound wholly to one node (the first node of its first corner), so it has no area. A crack, not a spike.
   */
  #hidePass(b: SkinBinding): number {
    let hidden = 0;
    const homeCap = Math.max(HOME_WEIGHT_SUM, this.#maxWeightSum);
    for (let t = 0; t < this.indices.length / 3; t++) {
      const cap = this.#homeBound[t] ? homeCap : this.#maxWeightSum;
      let bad = false;
      for (let j = 0; j < 3; j++) if (this.#score[this.indices[t * 3 + j]!]! > cap) bad = true;
      if (!bad) continue;
      hidden++;
      collapse(b, this.indices, t);
    }
    return hidden;
  }

  /**
   * Binds copy `c` to four of `allowed` nodes: the best-conditioned non-flat tetrahedron among the
   * nodes nearest its rest position (smallest sum of weight magnitudes, which is 1 when the point is inside).
   */
  #rebind(c: number, allowed: Int32Array, scratch: SkinBinding): number {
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
    let best = Infinity;
    let bestTet: Tet | null = null;
    for (const want of REBIND_CANDIDATES) {
      const near = order.slice(0, want);
      if (near.length < 4) break;
      for (let a = 0; a < near.length; a++)
        for (let b = a + 1; b < near.length; b++)
          for (let cc = b + 1; cc < near.length; cc++)
            for (let d = cc + 1; d < near.length; d++) {
              let score = tetScore(src.rest, near[a]!, near[b]!, near[cc]!, near[d]!, x, y, z);
              if (score === Infinity) continue;
              score += this.#torn(near[a]!, near[b]!, near[cc]!, near[d]!);
              const tet: Tet = [near[a]!, near[b]!, near[cc]!, near[d]!];
              if (score < best - 1e-12) {
                best = score;
                bestTet = tet;
              }
            }
      // A tetrahedron that holds the copy without a lever arm ends the search; otherwise more nodes are tried.
      if (best <= this.#maxWeightSum || near.length < want) break;
    }
    if (bestTet) {
      bindVertex(src.rest, bestTet, x, y, z, src.normals[v * 3]!, src.normals[v * 3 + 1]!, src.normals[v * 3 + 2]!, scratch, 0);
      return best;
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
    for (const m of this.meshes) m.sync((k) => this.tracker.isOpen(k), input.vessels.nodeVessel, input.positions, input.beamFlags);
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

/** Binds the three copies of triangle `t` wholly to one node (its first corner's first), so it has no area. */
function collapse(b: SkinBinding, indices: Uint32Array, t: number): void {
  const n = b.nodes[indices[t * 3]! * 4]!;
  for (let j = 0; j < 3; j++) {
    const c = indices[t * 3 + j]!;
    for (let i = 0; i < 4; i++) {
      b.nodes[c * 4 + i] = n;
      b.weights[c * 4 + i] = i === 0 ? 1 : 0;
    }
  }
}

/** Whether copy `c` is bound wholly to one node (a hidden triangle's corner). */
function isCollapsed(b: SkinBinding, c: number): boolean {
  const n = b.nodes[c * 4]!;
  return b.weights[c * 4] === 1 && b.nodes[c * 4 + 1] === n && b.nodes[c * 4 + 2] === n && b.nodes[c * 4 + 3] === n;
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
