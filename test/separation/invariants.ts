/**
 * Purpose: plan 010, phase 10.1. The invariants I1 to I7 of the mesh separation test family, measured on what
 * the page's shader draws: every drawn corner comes from `shadeVertexF32` over `packNodeTexture` of lerped node
 * positions and the attributes the page holds (`rig.tearAttributes()` output), at lerp alpha 0, 0.5 and 1. The
 * expected place of a corner comes from the rigid-fit oracle (`oracle.ts`), which reads nodes only.
 * Value: a face drawn across the gap between separated pieces fails a named invariant with a number, whatever
 * the binding says; every violating triangle is classified by cause so a fix can choose with counts.
 *
 * Choices the plan leaves open (logged in the engineering record):
 * - A triangle belongs to the piece its rest corners lie in (by rest x against the cut planes); one whose rest
 *   corners lie in different pieces is "straddling".
 * - I4 compares drawn and rest area over the visible one-piece triangles of a piece, so hiding is judged by I3
 *   alone; straddling visible area is reported on its own.
 * - The gap region of I5 lies between the cut plane carried by the piece on its side and by the piece on the other
 *   (plane `x = c` in each piece's rigid frame), shrunk by 1 cm each side: width `gap - 0.02` for a translation.
 * - I6 supports a sample by the surface of a piece (every rest triangle with a corner in it, moved by its fit) or a
 *   surviving beam across a cut, within `R = max(0.4 * gap, 0.02)`.
 */

import { lerpPositions } from '../../src/render3d.ts';
import { NODE_TEXTURE_WIDTH, nodeTextureRows, packNodeTexture, shadeVertexF32 } from '../../src/skin.ts';
import { applyFit, fitRigid, type RigidFit } from './oracle.ts';
import { nodePieces, pieceAtX, pieceCount, type Checkpoint, type DrawnMesh, type Scenario } from './scenarios.ts';

export type InvariantId = 'I1' | 'I2' | 'I3' | 'I4' | 'I5' | 'I6' | 'I7';

/** The limits the plan names. */
export const LIMITS = {
  /** I1 and the gap-axis half of I5: longest drawn edge over rest edge. */
  edgeRatio: 1.5,
  /** I2: metres a corner may lie from the oracle position of its piece. */
  oracleEps: 0.15,
  /** I4: area per piece within this fraction of rest, and at most `areaMax` of it. */
  areaTol: 0.05,
  areaMax: 1.01,
  /** I5: shrink of the empty region on each side, and the area allowed inside it. */
  shrink: 0.01,
  gapArea: 1e-6,
  /** I6: the support radius is `supportFactor * gap`, at least `supportFloor`. */
  supportFactor: 0.4,
  supportFloor: 0.02,
  /** I7: f32 against f64 corner positions. */
  f32f64: 1e-3,
  /** A corner whose weights sum (in absolute value) above this is extrapolated. */
  weightSum: 3,
} as const;

export const ALPHAS: readonly number[] = [0, 0.5, 1];

/** What the page holds at one step: positions now and one step before, the vessels, and the drawn mesh. */
export type Frame = Pick<Checkpoint, 'step' | 'positions' | 'prev' | 'nodeVessel' | 'mesh'>;

export function frameOf(cp: Checkpoint, mesh: DrawnMesh = cp.mesh): Frame {
  return { step: cp.step, positions: cp.positions, prev: cp.prev, nodeVessel: cp.nodeVessel, mesh };
}

export type CauseClass = 'one-vessel' | 'two-vessels' | 'torn-tet' | 'hidden' | 'extrapolated' | 'lerp-only';

export const CAUSES: readonly CauseClass[] = ['one-vessel', 'two-vessels', 'torn-tet', 'hidden', 'extrapolated', 'lerp-only'];

const B_I1 = 1;
const B_I2 = 2;
const B_I3 = 4;
const B_I5 = 8;
const B_I6 = 16;
/** The bits that put a visible triangle into the cause classification. */
const B_SHOWN = B_I1 | B_I2 | B_I5 | B_I6;

export interface AlphaMeasure {
  readonly alpha: number;
  readonly triangles: { total: number; visible: number; hidden: number; straddling: number; allowedHidden: number; hiddenOutside: number; lost: number };
  readonly i1: { checked: number; violations: number; straddlingViolations: number; worstRatio: number };
  readonly i2: { checked: number; violations: number; worst: number; farFromAll: number; spanning: number };
  readonly i3: { violations: number };
  readonly i4: { pieces: { piece: number; drawn: number; rest: number; ratio: number }[]; violations: number; straddleArea: number };
  readonly i5: { violatingTriangles: number; areaInside: number; worstAxisRatio: number; axisViolations: number; maxDepth: number };
  readonly i6: { samples: number; unsupported: number; violatingTriangles: number };
  /** Largest distance between the f32 shader corner and the f64 weighted sum, over every drawn vertex. */
  readonly f32f64: number;
  /** Per triangle: the invariant bits it violates here. */
  readonly bits: Uint8Array;
}

export interface Failure {
  readonly invariant: InvariantId;
  /** The alphas at which it fails. */
  readonly alphas: readonly number[];
  /** Triangles in violation at the worst alpha (for I3: 1 if the accounting fails). */
  readonly count: number;
  /** The worst number (ratio, metres, square metres), the one the invariant limits. */
  readonly worst: number;
}

export interface Measure {
  readonly step: number;
  readonly alphas: readonly AlphaMeasure[];
  readonly failures: readonly Failure[];
  /** Distinct violating triangles (I1, I2, I5, I6 at any alpha, or hidden outside the allowed set) by cause. */
  readonly causes: Readonly<Record<CauseClass, number>>;
  readonly failed: ReadonlySet<InvariantId>;
}

type V3 = [number, number, number];

// ---- geometry helpers -----------------------------------------------------------------------

function dist3(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number {
  return Math.hypot(a[ao]! - b[bo]!, a[ao + 1]! - b[bo + 1]!, a[ao + 2]! - b[bo + 2]!);
}

export function triArea(a: V3, b: V3, c: V3): number {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

export function polyArea(p: V3[]): number {
  let a = 0;
  for (let i = 1; i + 1 < p.length; i++) a += triArea(p[0]!, p[i]!, p[i + 1]!);
  return a;
}

/** Sutherland-Hodgman against the half-space `sign * (n . (q - t) - off) >= 0`. */
export function clipHalf(poly: V3[], n: V3, t: readonly number[], off: number, sign: 1 | -1): V3[] {
  const out: V3[] = [];
  const d = (q: V3): number => sign * (n[0] * (q[0] - t[0]!) + n[1] * (q[1] - t[1]!) + n[2] * (q[2] - t[2]!) - off);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const da = d(a);
    const db = d(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const s = da / (da - db);
      out.push([a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1]), a[2] + s * (b[2] - a[2])]);
    }
  }
  return out;
}

/** Distance from `p` to the segment `a b`. */
export function pointSegment(p: V3, a: V3, b: V3): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const len2 = abx * abx + aby * aby + abz * abz;
  let s = len2 > 0 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / len2 : 0;
  s = s < 0 ? 0 : s > 1 ? 1 : s;
  return Math.hypot(p[0] - a[0] - s * abx, p[1] - a[1] - s * aby, p[2] - a[2] - s * abz);
}

/** Distance from `p` to the triangle `a b c` (closest point on a triangle, Ericson). */
export function pointTriangle(p: V3, a: V3, b: V3, c: V3): number {
  const sub = (u: V3, v: V3): V3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: V3, v: V3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  const at = (x: V3): number => Math.hypot(p[0] - x[0], p[1] - x[1], p[2] - x[2]);
  if (d1 <= 0 && d2 <= 0) return at(a);
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return at([a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]);
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return at([a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at([b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return at([a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
}

// ---- static facts about a frame -------------------------------------------------------------

interface Geometry {
  readonly triCount: number;
  /** Rest piece of each corner (by drawn vertex), and of each triangle (-1 when its corners straddle). */
  readonly vertexPiece: Int32Array;
  readonly triPiece: Int32Array;
  readonly straddle: Uint8Array;
  readonly ring: Uint8Array;
  readonly restEdge: Float64Array;
  readonly restArea: Float64Array;
  readonly pieces: number;
  readonly pieceOfNode: Int32Array;
  readonly nodesOfPiece: Int32Array[];
  readonly brokenBeams: ReadonlySet<number>;
}

function brokenAt(s: Scenario, step: number): Set<number> {
  const out = new Set<number>();
  for (const [at, list] of s.breaks) if (at <= step) for (const b of list) out.add(b);
  return out;
}

function geometry(s: Scenario, f: Frame): Geometry {
  const { indices, restPositions, attr } = f.mesh;
  const triCount = indices.length / 3;
  const vertexCount = attr.nodes.length / 4;
  const pieces = f.step >= s.cutStep ? pieceCount(s) : 1;
  const vertexPiece = new Int32Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) vertexPiece[v] = pieceAtX(s, restPositions[v * 3]!, f.step);
  const triPiece = new Int32Array(triCount);
  const straddle = new Uint8Array(triCount);
  const restEdge = new Float64Array(triCount * 3);
  const restArea = new Float64Array(triCount);
  const key = (v: number): string => `${Math.round(restPositions[v * 3]! * 1e5)},${Math.round(restPositions[v * 3 + 1]! * 1e5)},${Math.round(restPositions[v * 3 + 2]! * 1e5)}`;
  const straddleKeys = new Set<string>();
  for (let t = 0; t < triCount; t++) {
    const a = indices[t * 3]!;
    const b = indices[t * 3 + 1]!;
    const c = indices[t * 3 + 2]!;
    const pa = vertexPiece[a]!;
    triPiece[t] = pa === vertexPiece[b] && pa === vertexPiece[c] ? pa : -1;
    if (triPiece[t] < 0) {
      straddle[t] = 1;
      for (const v of [a, b, c]) straddleKeys.add(key(v));
    }
    restEdge[t * 3] = dist3(restPositions, a * 3, restPositions, b * 3);
    restEdge[t * 3 + 1] = dist3(restPositions, b * 3, restPositions, c * 3);
    restEdge[t * 3 + 2] = dist3(restPositions, c * 3, restPositions, a * 3);
    const P = (v: number): V3 => [restPositions[v * 3]!, restPositions[v * 3 + 1]!, restPositions[v * 3 + 2]!];
    restArea[t] = triArea(P(a), P(b), P(c));
  }
  const ring = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t++) {
    if (straddle[t]) continue;
    for (let j = 0; j < 3; j++) if (straddleKeys.has(key(indices[t * 3 + j]!))) ring[t] = 1;
  }
  const pieceOfNode = nodePieces(s, f.step);
  const nodesOfPiece: Int32Array[] = [];
  for (let p = 0; p < pieces; p++) {
    const list: number[] = [];
    for (let n = 0; n < pieceOfNode.length; n++) if (pieceOfNode[n] === p) list.push(n);
    nodesOfPiece.push(Int32Array.from(list));
  }
  return { triCount, vertexPiece, triPiece, straddle, ring, restEdge, restArea, pieces, pieceOfNode, nodesOfPiece, brokenBeams: brokenAt(s, f.step) };
}

/** Whether drawn vertex `v` is bound wholly to one node (a hidden triangle's corner). */
function collapsedVertex(a: Frame['mesh']['attr'], v: number): boolean {
  const n = a.nodes[v * 4]!;
  return a.weights[v * 4] === 1 && a.nodes[v * 4 + 1] === n && a.nodes[v * 4 + 2] === n && a.nodes[v * 4 + 3] === n;
}

function weightSum(a: Frame['mesh']['attr'], v: number): number {
  return Math.abs(a.weights[v * 4]!) + Math.abs(a.weights[v * 4 + 1]!) + Math.abs(a.weights[v * 4 + 2]!) + Math.abs(a.weights[v * 4 + 3]!);
}

// ---- one alpha -------------------------------------------------------------------------------

function measureAt(s: Scenario, f: Frame, g: Geometry, alpha: number): AlphaMeasure {
  const { attr, indices, restPositions } = f.mesh;
  const nodeCount = f.positions.length / 3;
  const vertexCount = attr.nodes.length / 4;
  const l = s.lattice;

  // What the page uploads: lerped positions in f32, one texel per node.
  const drawn = new Float32Array(nodeCount * 3);
  lerpPositions(f.prev, f.positions, alpha, drawn);
  const tex = new Float32Array(NODE_TEXTURE_WIDTH * nodeTextureRows(nodeCount) * 4);
  packNodeTexture(drawn, tex);
  // The f64 lerp the oracle and the f64 reference use.
  const exact = new Float64Array(nodeCount * 3);
  lerpPositions(f.prev, f.positions, alpha, exact);

  const corner = new Float64Array(vertexCount * 3);
  const out = new Float64Array(6);
  let f32f64 = 0;
  for (let v = 0; v < vertexCount; v++) {
    shadeVertexF32(tex, attr, v, out);
    corner[v * 3] = out[0]!;
    corner[v * 3 + 1] = out[1]!;
    corner[v * 3 + 2] = out[2]!;
    for (let k = 0; k < 3; k++) {
      let ref = 0;
      for (let j = 0; j < 4; j++) ref += attr.weights[v * 4 + j]! * exact[(attr.nodes[v * 4 + j]! | 0) * 3 + k]!;
      f32f64 = Math.max(f32f64, Math.abs(ref - out[k]!));
    }
  }
  const P = (v: number): V3 => [corner[v * 3]!, corner[v * 3 + 1]!, corner[v * 3 + 2]!];

  // The oracle: one rigid fit per piece, of the rest positions to the lerped f64 ones.
  const fits: RigidFit[] = g.nodesOfPiece.map((nodes) => fitRigid(l.rest, exact, nodes));
  const moved = (p: number, x: number, y: number, z: number, o: number[]): void => applyFit(fits[p]!, x, y, z, o);

  const bits = new Uint8Array(g.triCount);
  const hiddenTri = new Uint8Array(g.triCount);
  let hidden = 0;
  let straddling = 0;
  let allowedHidden = 0;
  let hiddenOutside = 0;
  for (let t = 0; t < g.triCount; t++) {
    const h = collapsedVertex(attr, indices[t * 3]!) && collapsedVertex(attr, indices[t * 3 + 1]!) && collapsedVertex(attr, indices[t * 3 + 2]!);
    if (h) {
      hiddenTri[t] = 1;
      hidden++;
    }
    if (g.straddle[t]) straddling++;
    if (g.straddle[t] || g.ring[t]) allowedHidden++;
    if (h && !(g.straddle[t] || g.ring[t])) {
      hiddenOutside++;
      bits[t]! |= B_I3;
    }
  }
  const total = g.triCount;
  const visible = total - hidden;

  // The gap regions: one per cut plane, from the two pieces' frames; the beams that still cross each.
  const gaps: { p: number; q: number; n0: V3; n1: V3; t0: readonly number[]; t1: readonly number[]; c: number; gap: number; beams: [V3, V3][] }[] = [];
  let maxGap = 0;
  if (f.step >= s.cutStep) {
    const ymid = l.spec.origin[1] + ((l.spec.ny - 1) * l.spec.spacing) / 2;
    const zmid = l.spec.origin[2] + ((l.spec.nz - 1) * l.spec.spacing) / 2;
    s.cutPlanes.forEach((c, i) => {
      const a = [0, 0, 0];
      const b = [0, 0, 0];
      moved(i, c, ymid, zmid, a);
      moved(i + 1, c, ymid, zmid, b);
      const gap = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
      maxGap = Math.max(maxGap, gap);
      const beams: [V3, V3][] = [];
      for (const bi of s.cutBeams[i]!) {
        if (g.brokenBeams.has(bi)) continue;
        const e = l.beams[bi]!;
        beams.push([
          [exact[e.a * 3]!, exact[e.a * 3 + 1]!, exact[e.a * 3 + 2]!],
          [exact[e.b * 3]!, exact[e.b * 3 + 1]!, exact[e.b * 3 + 2]!],
        ]);
      }
      const R0 = fits[i]!.R;
      const R1 = fits[i + 1]!.R;
      gaps.push({ p: i, q: i + 1, n0: [R0[0]!, R0[3]!, R0[6]!], n1: [R1[0]!, R1[3]!, R1[6]!], t0: fits[i]!.t, t1: fits[i + 1]!.t, c, gap, beams });
    });
  }
  const R = Math.max(LIMITS.supportFactor * maxGap, LIMITS.supportFloor);

  // The surface of each piece: every rest triangle with a corner in it, moved by its fit (boxes first, for speed).
  const surface: { a: V3; b: V3; c: V3; lo: V3; hi: V3 }[][] = [];
  for (let p = 0; p < g.pieces; p++) {
    const list: (typeof surface)[number] = [];
    const o = [0, 0, 0];
    for (let t = 0; t < g.triCount; t++) {
      let touches = false;
      for (let j = 0; j < 3; j++) if (g.vertexPiece[indices[t * 3 + j]!] === p) touches = true;
      if (!touches) continue;
      const pts: V3[] = [];
      for (let j = 0; j < 3; j++) {
        const v = indices[t * 3 + j]!;
        moved(p, restPositions[v * 3]!, restPositions[v * 3 + 1]!, restPositions[v * 3 + 2]!, o);
        pts.push([o[0]!, o[1]!, o[2]!]);
      }
      const lo: V3 = [Math.min(pts[0]![0], pts[1]![0], pts[2]![0]) - R, Math.min(pts[0]![1], pts[1]![1], pts[2]![1]) - R, Math.min(pts[0]![2], pts[1]![2], pts[2]![2]) - R];
      const hi: V3 = [Math.max(pts[0]![0], pts[1]![0], pts[2]![0]) + R, Math.max(pts[0]![1], pts[1]![1], pts[2]![1]) + R, Math.max(pts[0]![2], pts[1]![2], pts[2]![2]) + R];
      list.push({ a: pts[0]!, b: pts[1]!, c: pts[2]!, lo, hi });
    }
    surface.push(list);
  }
  const allBeams: [V3, V3][] = gaps.flatMap((x) => x.beams);
  const supported = (p: V3, own: readonly [V3, V3, V3][]): boolean => {
    // The usual case first: the face's own rest triangle, moved by its piece's fit.
    for (const [a, b, c] of own) if (pointTriangle(p, a, b, c) <= R) return true;
    for (const [a, b] of allBeams) if (pointSegment(p, a, b) <= R) return true;
    for (const list of surface)
      for (const s of list) {
        if (p[0] < s.lo[0] || p[0] > s.hi[0] || p[1] < s.lo[1] || p[1] > s.hi[1] || p[2] < s.lo[2] || p[2] > s.hi[2]) continue;
        if (pointTriangle(p, s.a, s.b, s.c) <= R) return true;
      }
    return false;
  };

  // I1, I2, I5, I6 per visible triangle.
  const i1 = { checked: 0, violations: 0, straddlingViolations: 0, worstRatio: 0 };
  const i2 = { checked: 0, violations: 0, worst: 0, farFromAll: 0, spanning: 0 };
  const i5 = { violatingTriangles: 0, areaInside: 0, worstAxisRatio: 0, axisViolations: 0, maxDepth: 0 };
  const i6 = { samples: 0, unsupported: 0, violatingTriangles: 0 };
  const drawnArea = new Float64Array(g.pieces);
  const restAreaVisible = new Float64Array(g.pieces);
  let straddleArea = 0;
  const o = [0, 0, 0];
  for (let t = 0; t < g.triCount; t++) {
    if (hiddenTri[t]) continue;
    const ia = indices[t * 3]!;
    const ib = indices[t * 3 + 1]!;
    const ic = indices[t * 3 + 2]!;
    const A = P(ia);
    const B = P(ib);
    const C = P(ic);
    const corners = [ia, ib, ic];
    const area = triArea(A, B, C);
    // I1: edge ratio of every visible triangle (a hidden one is out). The plan's "three rest corners in one piece" would
    // exempt the straddling triangles, the very ones a cut stretches, so the exemption is dropped (logged in the record).
    {
      i1.checked++;
      const edges = [dist3(corner, ia * 3, corner, ib * 3), dist3(corner, ib * 3, corner, ic * 3), dist3(corner, ic * 3, corner, ia * 3)];
      let worst = 0;
      for (let e = 0; e < 3; e++) worst = Math.max(worst, g.restEdge[t * 3 + e]! > 0 ? edges[e]! / g.restEdge[t * 3 + e]! : 0);
      i1.worstRatio = Math.max(i1.worstRatio, worst);
      if (worst > LIMITS.edgeRatio) {
        i1.violations++;
        if (g.triPiece[t]! < 0) i1.straddlingViolations++;
        bits[t]! |= B_I1;
      }
    }
    if (g.triPiece[t]! >= 0) {
      drawnArea[g.triPiece[t]!]! += area;
      restAreaVisible[g.triPiece[t]!]! += g.restArea[t]!;
    } else straddleArea += area;
    // I2: one piece's oracle for all three corners.
    i2.checked++;
    let bestPiece = Infinity;
    const nearest = [Infinity, Infinity, Infinity];
    for (let p = 0; p < g.pieces; p++) {
      let worst = 0;
      for (let j = 0; j < 3; j++) {
        const v = corners[j]!;
        moved(p, restPositions[v * 3]!, restPositions[v * 3 + 1]!, restPositions[v * 3 + 2]!, o);
        const d = Math.hypot(o[0]! - corner[v * 3]!, o[1]! - corner[v * 3 + 1]!, o[2]! - corner[v * 3 + 2]!);
        worst = Math.max(worst, d);
        nearest[j] = Math.min(nearest[j]!, d);
      }
      bestPiece = Math.min(bestPiece, worst);
    }
    i2.worst = Math.max(i2.worst, bestPiece);
    if (bestPiece > LIMITS.oracleEps) {
      i2.violations++;
      bits[t]! |= B_I2;
      if (Math.max(...nearest) > LIMITS.oracleEps) i2.farFromAll++;
      else i2.spanning++;
    }
    // I5: the area inside a gap region, and the longest edge on the gap axis.
    if (gaps.length > 0) {
      let inside = 0;
      for (const r of gaps) {
        let poly: V3[] = [A, B, C];
        poly = clipHalf(poly, r.n0, r.t0, r.c + LIMITS.shrink, 1);
        if (poly.length >= 3) poly = clipHalf(poly, r.n1, r.t1, r.c - LIMITS.shrink, -1);
        if (poly.length < 3) continue;
        const a = polyArea(poly);
        if (a <= 0) continue;
        // How far into the empty region the face reaches: the distance of its deepest point from the nearer end face.
        for (const q of poly) {
          const d0 = r.n0[0] * (q[0] - r.t0[0]!) + r.n0[1] * (q[1] - r.t0[1]!) + r.n0[2] * (q[2] - r.t0[2]!) - r.c;
          const d1 = r.c - (r.n1[0] * (q[0] - r.t1[0]!) + r.n1[1] * (q[1] - r.t1[1]!) + r.n1[2] * (q[2] - r.t1[2]!));
          i5.maxDepth = Math.max(i5.maxDepth, Math.min(d0, d1));
        }
        if (r.beams.length === 0) inside += a;
        else {
          // Only the part farther than 0.4 * gap from a surviving beam counts: sample the clipped polygon.
          const radius = LIMITS.supportFactor * r.gap;
          let far = 0;
          let n = 0;
          const N = 8;
          for (let k = 1; k + 1 < poly.length; k++) {
            const a0 = poly[0]!;
            const b0 = poly[k]!;
            const c0 = poly[k + 1]!;
            for (let i = 0; i <= N; i++)
              for (let j = 0; i + j <= N; j++) {
                const u = i / N;
                const w = j / N;
                const q: V3 = [a0[0] + u * (b0[0] - a0[0]) + w * (c0[0] - a0[0]), a0[1] + u * (b0[1] - a0[1]) + w * (c0[1] - a0[1]), a0[2] + u * (b0[2] - a0[2]) + w * (c0[2] - a0[2])];
                n++;
                let near = false;
                for (const [x, y] of r.beams) if (pointSegment(q, x, y) <= radius) near = true;
                if (!near) far++;
              }
          }
          inside += n > 0 ? (a * far) / n : 0;
        }
      }
      i5.areaInside += inside;
      let axis = 0;
      for (let e = 0; e < 3; e++) {
        const va = corners[e]!;
        const vb = corners[(e + 1) % 3]!;
        const rest = g.restEdge[t * 3 + e]!;
        if (rest > 0) axis = Math.max(axis, Math.abs(corner[va * 3]! - corner[vb * 3]!) / rest);
      }
      i5.worstAxisRatio = Math.max(i5.worstAxisRatio, axis);
      const areaBad = inside > LIMITS.gapArea;
      const axisBad = axis > LIMITS.edgeRatio;
      if (axisBad) i5.axisViolations++;
      if (areaBad || axisBad) {
        i5.violatingTriangles++;
        bits[t]! |= B_I5;
      }
    }
    // I6: support at the corners, edge midpoints and centroid.
    if (gaps.length > 0) {
      const samples: V3[] = [A, B, C, mid(A, B), mid(B, C), mid(C, A), [(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, (A[2] + B[2] + C[2]) / 3]];
      let bad = 0;
      const own: [V3, V3, V3][] = [];
      for (let p = 0; p < g.pieces; p++) {
        if (!corners.some((v) => g.vertexPiece[v] === p)) continue;
        const pts = corners.map((v) => {
          moved(p, restPositions[v * 3]!, restPositions[v * 3 + 1]!, restPositions[v * 3 + 2]!, o);
          return [o[0]!, o[1]!, o[2]!] as V3;
        });
        own.push([pts[0]!, pts[1]!, pts[2]!]);
      }
      for (const q of samples) {
        i6.samples++;
        if (!supported(q, own)) {
          bad++;
          i6.unsupported++;
        }
      }
      if (bad > 0) {
        i6.violatingTriangles++;
        bits[t]! |= B_I6;
      }
    }
  }

  const pieceRows: AlphaMeasure['i4']['pieces'] = [];
  let i4v = 0;
  for (let p = 0; p < g.pieces; p++) {
    const rest = restAreaVisible[p]!;
    const ratio = rest > 0 ? drawnArea[p]! / rest : 1;
    pieceRows.push({ piece: p, drawn: drawnArea[p]!, rest, ratio });
    if (rest > 0 && (Math.abs(ratio - 1) > LIMITS.areaTol || ratio > LIMITS.areaMax)) i4v++;
  }
  const lost = restCount(s, f) - total;
  return {
    alpha,
    triangles: { total, visible, hidden, straddling, allowedHidden, hiddenOutside, lost },
    i1,
    i2,
    i3: { violations: (lost !== 0 ? 1 : 0) + (hidden > allowedHidden ? 1 : 0) },
    i4: { pieces: pieceRows, violations: i4v, straddleArea },
    i5,
    i6,
    f32f64,
    bits,
  };
}

function mid(a: V3, b: V3): V3 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
}

/** The triangles the uncut panel set holds: what the drawn mesh must account for. */
function restCount(s: Scenario, f: Frame): number {
  void f;
  return s.lattice.panels.indices.length / 3;
}

// ---- the cause classifier --------------------------------------------------------------------

/** The nodes of the tetrahedra of the three corners of triangle `t` (those with a non-zero weight). */
function boundNodes(f: Frame, t: number): number[] {
  const { attr, indices } = f.mesh;
  const nodes: number[] = [];
  for (let j = 0; j < 3; j++) {
    const v = indices[t * 3 + j]!;
    for (let i = 0; i < 4; i++) if (attr.weights[v * 4 + i] !== 0) nodes.push(attr.nodes[v * 4 + i]! | 0);
  }
  return nodes;
}

function tetTorn(s: Scenario, f: Frame, t: number, broken: ReadonlySet<number>, beamOf: Map<number, number>): boolean {
  const { attr, indices } = f.mesh;
  for (let j = 0; j < 3; j++) {
    const v = indices[t * 3 + j]!;
    const ns = [0, 1, 2, 3].map((i) => attr.nodes[v * 4 + i]! | 0);
    for (let a = 0; a < 4; a++)
      for (let b = a + 1; b < 4; b++) {
        const lo = Math.min(ns[a]!, ns[b]!);
        const hi = Math.max(ns[a]!, ns[b]!);
        const bi = beamOf.get(lo * s.lattice.nodeCount + hi);
        if (bi !== undefined && broken.has(bi)) return true;
      }
  }
  return false;
}

function classify(s: Scenario, f: Frame, g: Geometry, t: number, beamOf: Map<number, number>): CauseClass {
  const { attr, indices } = f.mesh;
  for (let j = 0; j < 3; j++) if (weightSum(attr, indices[t * 3 + j]!) > LIMITS.weightSum) return 'extrapolated';
  const vessels = new Set<number>();
  for (const n of boundNodes(f, t)) vessels.add(f.nodeVessel[n] ?? 0xffffffff);
  if (vessels.size > 1) return 'two-vessels';
  return tetTorn(s, f, t, g.brokenBeams, beamOf) ? 'torn-tet' : 'one-vessel';
}

// ---- the full measure ------------------------------------------------------------------------

export function measure(s: Scenario, f: Frame): Measure {
  const g = geometry(s, f);
  const alphas = ALPHAS.map((a) => measureAt(s, f, g, a));
  const beamOf = new Map<number, number>();
  s.lattice.beams.forEach((b, i) => beamOf.set(Math.min(b.a, b.b) * s.lattice.nodeCount + Math.max(b.a, b.b), i));

  const failures: Failure[] = [];
  const add = (invariant: InvariantId, pick: (m: AlphaMeasure) => [number, number]): void => {
    const hit: number[] = [];
    let count = 0;
    let worst = 0;
    for (const m of alphas) {
      const [c, w] = pick(m);
      if (c > 0) hit.push(m.alpha);
      count = Math.max(count, c);
      worst = Math.max(worst, w);
    }
    if (hit.length > 0) failures.push({ invariant, alphas: hit, count, worst });
  };
  add('I1', (m) => [m.i1.violations, m.i1.worstRatio]);
  add('I2', (m) => [m.i2.violations, m.i2.worst]);
  add('I3', (m) => [m.i3.violations, m.triangles.hidden]);
  add('I4', (m) => [m.i4.violations, Math.max(0, ...m.i4.pieces.map((p) => Math.abs(p.ratio - 1)))]);
  add('I5', (m) => [m.i5.violatingTriangles, m.i5.areaInside]);
  add('I6', (m) => [m.i6.violatingTriangles, m.i6.unsupported]);
  // I7: the f32 shader and the f64 sum agree, and I1 to I6 give the same verdict at every alpha.
  const verdicts = alphas.map((m) => failures.filter((x) => x.invariant !== 'I7' && x.alphas.includes(m.alpha)).map((x) => x.invariant).join(','));
  const f32f64 = Math.max(...alphas.map((m) => m.f32f64));
  const alphaDiffers = new Set(verdicts).size > 1;
  if (f32f64 >= LIMITS.f32f64 || alphaDiffers) failures.push({ invariant: 'I7', alphas: alphaDiffers ? ALPHAS.filter((_, i) => verdicts[i] !== verdicts[2]) : [...ALPHAS], count: alphaDiffers ? 1 : 0, worst: f32f64 });

  // Causes: each violating triangle once, at alpha 1 by structure, "lerp-only" when it passes at alpha 1.
  const causes = Object.fromEntries(CAUSES.map((c) => [c, 0])) as Record<CauseClass, number>;
  const last = alphas[alphas.length - 1]!;
  for (let t = 0; t < g.triCount; t++) {
    let any = 0;
    for (const m of alphas) any |= m.bits[t]! & (B_SHOWN | B_I3);
    if (any === 0) continue;
    const here = last.bits[t]!;
    if (here & B_I3) causes.hidden++;
    else if (here & B_SHOWN) causes[classify(s, f, g, t, beamOf)]++;
    else causes['lerp-only']++;
  }
  return { step: f.step, alphas, failures, causes, failed: new Set(failures.map((x) => x.invariant)) };
}

/** One line per failure, for a log or an assertion message. */
export function describe(s: Scenario, m: Measure): string {
  if (m.failures.length === 0) return `${s.id} step ${m.step}: all hold`;
  return `${s.id} step ${m.step}: ` + m.failures.map((x) => `${x.invariant}(${x.count} @${x.alphas.join('/')}, worst ${x.worst.toPrecision(3)})`).join(' ');
}
