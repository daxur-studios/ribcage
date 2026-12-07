/**
 * A craft's pose as text, and a check that it can stand where it is placed (Plan 017, after 17.0).
 *
 * Agents cannot look at a scene. A craft spawned the wrong way up does not raise an error: the sim
 * runs the wrong scene faithfully, and the symptom shows up seconds later as something structural
 * (17.0: the plane stood on its nose, toppled and snapped its fin; Plan 014: a catch arm built upside
 * down). `poseOf` says, in numbers, what a picture would: where the centre of mass is, how high it
 * is, which parts are lowest, and how far it must tip before it falls over. `assertStance` turns
 * the last into a loud failure at spawn.
 */
import type { LoadedCraft } from './parts/craft-file.ts';
import { heightAt, type Terrain } from './terrain.ts';

type Craft = LoadedCraft['craft'];

/** Nodes this close (metres) to the lowest point count as touching: they make the support. */
export const SUPPORT_BAND = 0.05;

/**
 * The smallest tip angle, degrees, a craft placed to stand may have (Plan 017 pose guard): the angle
 * its centre of mass must swing through before it passes the edge of what it stands on. Measured on
 * flat rock as `prepareDrop` places them: the stock craft tip at 8.6 deg (the tall rocket on its
 * engine) to 58 deg (the plane on its belly), the gear plane at 16.3; with the pitch dropped, the
 * three planes stand on one nose node at -0.5 to -3.1 deg. 5 sits between with room on both sides.
 */
export const MIN_TIP_DEGREES = 5;

export interface Pose {
  /** Mass-weighted centre, world metres. */
  com: [number, number, number];
  /** Centre of mass above the ground under it, metres. */
  comHeight: number;
  /** Lowest point (node bottom) above the ground under it, metres. */
  clearance: number;
  /** Size along x, y, z, metres. */
  size: [number, number, number];
  /** Part ids with a node in the support band, the lowest first. */
  lowestParts: string[];
  /** Support nodes (within `SUPPORT_BAND` of the lowest point). */
  support: number[];
  /** Signed distance in the ground plane from the centre of mass to the support's edge: positive inside, metres. */
  margin: number;
  /** atan(margin / height of the centre of mass over the support), degrees; negative means it falls. */
  tipDegrees: number;
}

/** Convex hull (x, z) of points, counter-clockwise; Andrew's monotone chain. */
function hull(points: [number, number][]): [number, number][] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 1e-12) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 1e-12) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Signed distance from (x, z) to the edge of a counter-clockwise hull: positive inside. A point or a segment has no inside. */
function marginTo(h: [number, number][], x: number, z: number): number {
  if (h.length === 0) return -Infinity;
  if (h.length === 1) return -Math.hypot(x - h[0]![0], z - h[0]![1]);
  const segDist = (a: [number, number], b: [number, number]) => {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
  };
  if (h.length === 2) return -segDist(h[0]!, h[1]!);
  let inside = true;
  let d = Infinity;
  for (let i = 0; i < h.length; i++) {
    const a = h[i]!;
    const b = h[(i + 1) % h.length]!;
    if ((b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) inside = false;
    d = Math.min(d, segDist(a, b));
  }
  return inside ? d : -d;
}

/**
 * The pose of `craft` with its nodes at `positions` (x, y, z per node) over `field`. With `field`
 * null the ground is flat at y = 0: the stance then judges which way up the craft is, not the
 * bumps under it (a hopper dropped over a rough spot touches one foot first and still stands).
 */
export function poseOf(craft: Craft, positions: ArrayLike<number>, field: Terrain | null): Pose {
  const groundAt = (x: number, z: number) => (field ? heightAt(field, x, z) : 0);
  const n = craft.nodes.length;
  let m = 0;
  const com: [number, number, number] = [0, 0, 0];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const gap = new Float64Array(n);
  let low = Infinity;
  for (let i = 0; i < n; i++) {
    const node = craft.nodes[i]!;
    for (let k = 0; k < 3; k++) {
      const v = positions[3 * i + k]!;
      com[k]! += node.mass * v;
      lo[k] = Math.min(lo[k]!, v);
      hi[k] = Math.max(hi[k]!, v);
    }
    m += node.mass;
    gap[i] = positions[3 * i + 1]! - node.radius - groundAt(positions[3 * i]!, positions[3 * i + 2]!);
    low = Math.min(low, gap[i]!);
  }
  for (let k = 0; k < 3; k++) com[k]! /= m;
  const support: number[] = [];
  for (let i = 0; i < n; i++) if (gap[i]! <= low + SUPPORT_BAND) support.push(i);
  // The part of each node: the first tree entry that holds it.
  const partOf = new Map<number, string>();
  for (const t of craft.tree) for (const j of t.nodeOf) if (!partOf.has(j)) partOf.set(j, t.id);
  const lowestParts: string[] = [];
  for (const i of [...support].sort((a, b) => gap[a]! - gap[b]! || a - b)) {
    const id = partOf.get(i) ?? '?';
    if (!lowestParts.includes(id)) lowestParts.push(id);
  }
  const ground = groundAt(com[0], com[2]);
  let supportY = 0;
  for (const i of support) supportY += positions[3 * i + 1]! / support.length;
  // Snapped to a nanometre: nodes on one line (a wheel's rim) differ by 1e-15 with the spawn height,
  // and the hull's sort then visits them out of order and drops a corner (17.1: the gear plane read
  // 1.7 deg at 10 m up and 16.3 at 2 m).
  const snap = (v: number) => Math.round(v * 1e9) / 1e9;
  const margin = marginTo(hull(support.map((i) => [snap(positions[3 * i]!), snap(positions[3 * i + 2]!)])), com[0], com[2]);
  const rise = Math.max(1e-9, com[1] - supportY);
  return {
    com,
    comHeight: com[1] - ground,
    clearance: low,
    size: [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!],
    lowestParts,
    support,
    margin,
    tipDegrees: (Math.atan2(margin, rise) * 180) / Math.PI,
  };
}

/** The pose as a few lines of text, for a script or a failure message. */
export function poseText(p: Pose): string {
  const f = (v: number) => v.toFixed(2);
  return [
    `centre of mass (${f(p.com[0])}, ${f(p.com[1])}, ${f(p.com[2])}) m, ${f(p.comHeight)} m above the ground`,
    `size x ${f(p.size[0])} y ${f(p.size[1])} z ${f(p.size[2])} m, lowest point ${f(p.clearance)} m up`,
    `lowest parts: ${p.lowestParts.join(', ')} (${p.support.length} nodes within ${SUPPORT_BAND} m)`,
    `stance: centre of mass ${f(p.margin)} m ${p.margin >= 0 ? 'inside' : 'outside'} the support, tips at ${p.tipDegrees.toFixed(1)} deg`,
  ].join('\n');
}

/** Thrown when a craft placed to stand would fall over. */
export class StanceError extends Error {}

/**
 * Throws unless the craft can stand: its centre of mass over what it touches, with at least
 * `minTip` degrees to spare. Call it on a craft placed to stand or to drop straight down.
 */
export function assertStance(craft: Craft, positions: ArrayLike<number>, field: Terrain | null, minTip = MIN_TIP_DEGREES): Pose {
  const p = poseOf(craft, positions, field);
  if (!(p.tipDegrees >= minTip)) {
    throw new StanceError(`the craft cannot stand as placed (tips at ${p.tipDegrees.toFixed(1)} deg, under ${minTip}); is it the right way up?\n${poseText(p)}`);
  }
  return p;
}

/** Largest-eigenvalue eigenvector of a symmetric 4 x 4 matrix (cyclic Jacobi; host side, not hashed). */
function topEigenvector(a: number[][]): number[] {
  const m = a.map((r) => [...r]);
  const v: number[][] = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += m[p]![q]! * m[p]![q]!;
    if (off < 1e-24) break;
    for (let p = 0; p < 4; p++) {
      for (let q = p + 1; q < 4; q++) {
        if (Math.abs(m[p]![q]!) < 1e-300) continue;
        const theta = (m[q]![q]! - m[p]![p]!) / (2 * m[p]![q]!);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 4; k++) {
          const mkp = m[k]![p]!;
          const mkq = m[k]![q]!;
          m[k]![p] = c * mkp - s * mkq;
          m[k]![q] = s * mkp + c * mkq;
        }
        for (let k = 0; k < 4; k++) {
          const mpk = m[p]![k]!;
          const mqk = m[q]![k]!;
          m[p]![k] = c * mpk - s * mqk;
          m[q]![k] = s * mpk + c * mqk;
        }
        for (let k = 0; k < 4; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
    }
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (m[i]![i]! > m[best]![best]!) best = i;
  return [0, 1, 2, 3].map((k) => v[k]![best]!);
}

export interface Turn {
  /** Angle of the best-fit rotation from the start pose to the end pose, degrees (yaw included). */
  turnDegrees: number;
  /** How far that rotation tips the craft's own up from world up, degrees: yaw on the ground does not count. */
  tiltDegrees: number;
}

/**
 * How far the craft turned between two sets of node positions: the mass-weighted best-fit rotation
 * (Horn's quaternion method), so flex and a few lost pieces barely move it. A craft that stands
 * should end with a tilt of a few degrees at most; one that toppled shows tens (Plan 017 pose guard).
 */
export function turnOf(craft: Craft, start: ArrayLike<number>, end: ArrayLike<number>): Turn {
  const n = craft.nodes.length;
  const c0 = [0, 0, 0];
  const c1 = [0, 0, 0];
  let m = 0;
  for (let i = 0; i < n; i++) {
    const w = craft.nodes[i]!.mass;
    for (let k = 0; k < 3; k++) {
      c0[k]! += w * start[3 * i + k]!;
      c1[k]! += w * end[3 * i + k]!;
    }
    m += w;
  }
  for (let k = 0; k < 3; k++) {
    c0[k]! /= m;
    c1[k]! /= m;
  }
  const s = [0, 1, 2].map(() => [0, 0, 0]);
  for (let i = 0; i < n; i++) {
    const w = craft.nodes[i]!.mass;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) s[a]![b]! += w * (start[3 * i + a]! - c0[a]!) * (end[3 * i + b]! - c1[b]!);
  }
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = s as [[number, number, number], [number, number, number], [number, number, number]];
  const q = topEigenvector([
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ]);
  const [w, x, y, z] = q as [number, number, number, number];
  const turnDegrees = (2 * Math.acos(Math.min(1, Math.abs(w) / Math.hypot(w, x, y, z))) * 180) / Math.PI;
  // The rotated world up, (0, 1, 0) turned by q: its y component.
  const norm = w * w + x * x + y * y + z * z;
  const upY = (1 - (2 * (x * x + z * z)) / norm);
  const tiltDegrees = (Math.acos(Math.max(-1, Math.min(1, upY))) * 180) / Math.PI;
  return { turnDegrees, tiltDegrees };
}
