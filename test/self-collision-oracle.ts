/**
 * Plan 016, phase 16.0: the test oracle for self-collision. A brute-force, host-side search of
 * every pair of surface features (node spheres and beam capsules, the core's own feature set,
 * `core/src/collide.rs`) that belong to the SAME vessel and to different parts of the craft, and
 * the depth to which each pair overlaps now. It looks at positions only and never touches the
 * core, so it holds whatever the core does about self-collision, and later phases (16.1 to 16.8)
 * judge their work against it.
 *
 * Rules, kept the same as the core's search so the numbers agree with it:
 * - features are the craft's surface nodes (radius = node radius) and surface beams that have not
 *   broken (capsule radius = the smaller end radius, `capsule_radius`);
 * - a sphere against a capsule that ends at its node, and two capsules that share a node, never
 *   count (`pair_allowed`);
 * - both features are in one vessel (`World.vessels().nodeVessel`);
 * - "different parts": every node has one owner, the first tree entry that lists it (joined parts
 *   share their join nodes, and the first listed part is the parent), and a feature's owners are
 *   the owners of its end nodes; two features are cross-part when their owner sets do not
 *   intersect. A beam that joins two parts (a bracket or seam beam) belongs to both, so it is
 *   never counted against either part's own features.
 *
 * Depth is `radiusA + radiusB - distance` (centre-line distance for capsules); positive means the
 * skins overlap. Two readings are kept: the raw depth, and the excess over the same pair's depth
 * at the first reading (`baseline`, taken at spawn), which is the quantity the 16.2 rest-overlap
 * margin pushes on. Cost is O(features squared) with a box reject; fine for tests, not for play.
 */
import type { Craft } from '../src/parts/assemble.ts';

type V3 = [number, number, number];

/** One overlapping pair. `kind` is `ss` (sphere, sphere), `sc` (sphere, capsule) or `cc` (capsule, capsule). */
export interface SelfPair {
  kind: 'ss' | 'sc' | 'cc';
  /** Node (sphere) or beam (capsule) index of the two features; for `sc`, `a` is the node. */
  a: number;
  b: number;
  /** Tree entry ids of the two features' owners, joined with `+` when a beam joins two parts. */
  partA: string;
  partB: string;
  depth: number;
  /** Depth minus the pair's depth at the baseline reading (0 for a pair that was not overlapping then). */
  excess: number;
}

export interface SelfReading {
  /** Number of overlapping cross-part same-vessel pairs now. */
  count: number;
  /** Deepest raw overlap in metres (0 when none overlap). */
  deepest: number;
  /** Deepest overlap beyond the baseline overlap of the same pair (0 when none). */
  deepestExcess: number;
  /** The pair with the deepest excess, or null. */
  worst: SelfPair | null;
  /** Every overlapping pair now (for breakdowns by part pair). */
  pairs: SelfPair[];
}

interface Feature {
  capsule: boolean;
  index: number;
  n0: number;
  n1: number;
  radius: number;
  owners: Set<number>;
}

function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Distance from point `p` to segment `a`-`b`. */
function pointSegment(p: V3, a: V3, b: V3): number {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const ap = sub(p, a);
  let t = len2 > 0 ? dot(ap, ab) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const q: V3 = [ap[0] - t * ab[0], ap[1] - t * ab[1], ap[2] - t * ab[2]];
  return Math.hypot(q[0], q[1], q[2]);
}

/** Distance between segments `p1`-`q1` and `p2`-`q2` (Ericson, Real-Time Collision Detection, 5.1.9). */
function segmentSegment(p1: V3, q1: V3, p2: V3, q2: V3): number {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s: number;
  let t: number;
  const eps = 1e-18;
  if (a <= eps && e <= eps) {
    s = 0;
    t = 0;
  } else if (a <= eps) {
    s = 0;
    t = Math.min(1, Math.max(0, f / e));
  } else {
    const c = dot(d1, r);
    if (e <= eps) {
      t = 0;
      s = Math.min(1, Math.max(0, -c / a));
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom > eps ? Math.min(1, Math.max(0, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.min(1, Math.max(0, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.min(1, Math.max(0, (b - c) / a));
      }
    }
  }
  const c1: V3 = [p1[0] + d1[0] * s, p1[1] + d1[1] * s, p1[2] + d1[2] * s];
  const c2: V3 = [p2[0] + d2[0] * t, p2[1] + d2[1] * t, p2[2] + d2[2] * t];
  return Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]);
}

/**
 * The checker for one craft. Make it once, call `baseline` on the first positions (spawn), then
 * `read` every step with the live positions, the vessel of every node and the broken beams so far.
 */
export class SelfPenetration {
  readonly #craft: Craft;
  readonly #owner: number[];
  readonly #ownerId: string[];
  #base = new Map<string, number>();

  constructor(craft: Craft) {
    this.#craft = craft;
    this.#ownerId = craft.tree.map((t) => t.id);
    this.#owner = new Array<number>(craft.nodes.length).fill(-1);
    for (const [e, t] of craft.tree.entries()) for (const n of t.nodeOf) if (this.#owner[n] === -1) this.#owner[n] = e;
  }

  /** Tree entry that owns `node` (first listed), or -1. */
  ownerOf(node: number): number {
    return this.#owner[node]!;
  }

  /** The owning part's id of `node`, or '?' for a node no part lists. */
  partId(node: number): string {
    const o = this.#owner[node]!;
    return o < 0 ? '?' : this.#ownerId[o]!;
  }

  #features(broken: ReadonlySet<number>): Feature[] {
    const out: Feature[] = [];
    for (const [i, n] of this.#craft.nodes.entries()) {
      if (!n.surface) continue;
      out.push({ capsule: false, index: i, n0: i, n1: i, radius: n.radius, owners: new Set([this.#owner[i]!]) });
    }
    for (const [k, b] of this.#craft.beams.entries()) {
      if (!b.surface || broken.has(k)) continue;
      const ra = this.#craft.nodes[b.a]!.radius;
      const rb = this.#craft.nodes[b.b]!.radius;
      out.push({ capsule: true, index: k, n0: b.a, n1: b.b, radius: Math.min(ra, rb), owners: new Set([this.#owner[b.a]!, this.#owner[b.b]!]) });
    }
    return out;
  }

  /** Every overlapping same-vessel cross-part pair now (depth above `floor`, default 0). */
  pairs(positions: ArrayLike<number>, nodeVessel: ArrayLike<number>, broken: ReadonlySet<number> = new Set(), floor = 0): SelfPair[] {
    const feats = this.#features(broken);
    const at = (n: number): V3 => [positions[3 * n]!, positions[3 * n + 1]!, positions[3 * n + 2]!];
    const lo = feats.map((f) => {
      const a = at(f.n0);
      const b = at(f.n1);
      return [Math.min(a[0], b[0]) - f.radius, Math.min(a[1], b[1]) - f.radius, Math.min(a[2], b[2]) - f.radius];
    });
    const hi = feats.map((f) => {
      const a = at(f.n0);
      const b = at(f.n1);
      return [Math.max(a[0], b[0]) + f.radius, Math.max(a[1], b[1]) + f.radius, Math.max(a[2], b[2]) + f.radius];
    });
    const out: SelfPair[] = [];
    for (let i = 0; i < feats.length; i++) {
      const f = feats[i]!;
      const vf = nodeVessel[f.n0]!;
      for (let j = i + 1; j < feats.length; j++) {
        const g = feats[j]!;
        if (nodeVessel[g.n0]! !== vf || nodeVessel[f.n1]! !== vf || nodeVessel[g.n1]! !== vf) continue;
        if (lo[i]![0]! > hi[j]![0]! || lo[j]![0]! > hi[i]![0]! || lo[i]![1]! > hi[j]![1]! || lo[j]![1]! > hi[i]![1]! || lo[i]![2]! > hi[j]![2]! || lo[j]![2]! > hi[i]![2]!) continue;
        // Same part (some owner in common): not self-collision between parts.
        let shared = false;
        for (const o of f.owners) if (g.owners.has(o)) shared = true;
        if (shared) continue;
        // One node in common, or a sphere at its capsule's end: the core drops these.
        if (f.n0 === g.n0 || f.n0 === g.n1 || f.n1 === g.n0 || f.n1 === g.n1) continue;
        let dist: number;
        let kind: SelfPair['kind'];
        let a = f.index;
        let b = g.index;
        if (!f.capsule && !g.capsule) {
          dist = Math.hypot(...sub(at(f.n0), at(g.n0)));
          kind = 'ss';
        } else if (f.capsule && g.capsule) {
          dist = segmentSegment(at(f.n0), at(f.n1), at(g.n0), at(g.n1));
          kind = 'cc';
        } else {
          const s = f.capsule ? g : f;
          const c = f.capsule ? f : g;
          dist = pointSegment(at(s.n0), at(c.n0), at(c.n1));
          kind = 'sc';
          a = s.index;
          b = c.index;
        }
        const depth = f.radius + g.radius - dist;
        if (!(depth > floor)) continue;
        const own = (x: Feature): string => [...x.owners].map((o) => this.#ownerId[o] ?? '?').join('+');
        const key = `${kind}:${a}:${b}`;
        out.push({ kind, a, b, partA: own(f), partB: own(g), depth, excess: Math.max(0, depth - (this.#base.get(key) ?? 0)) });
      }
    }
    return out;
  }

  /** Records every overlap now as the pair's rest overlap (call once on the spawn positions). */
  baseline(positions: ArrayLike<number>, nodeVessel: ArrayLike<number>): number {
    this.#base = new Map();
    for (const p of this.pairs(positions, nodeVessel)) this.#base.set(`${p.kind}:${p.a}:${p.b}`, p.depth);
    return this.#base.size;
  }

  /** The reading for one step. */
  read(positions: ArrayLike<number>, nodeVessel: ArrayLike<number>, broken: ReadonlySet<number> = new Set()): SelfReading {
    const pairs = this.pairs(positions, nodeVessel, broken);
    let deepest = 0;
    let deepestExcess = 0;
    let worst: SelfPair | null = null;
    for (const p of pairs) {
      if (p.depth > deepest) deepest = p.depth;
      if (p.excess > deepestExcess) {
        deepestExcess = p.excess;
        worst = p;
      }
    }
    return { count: pairs.length, deepest, deepestExcess, worst, pairs };
  }
}
