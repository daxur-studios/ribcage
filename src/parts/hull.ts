/**
 * Purpose: the hull a part declares for the water (plan 007, phase 7.5): triangles on the part's own
 * nodes, wound outward, each bounding a compartment (or none, for an open shell), plus the checks
 * the assembler runs on them: every edge shared by exactly two triangles of one compartment with
 * opposite directions (closed), the divergence-theorem volume against the volume the generator
 * states, and the buoyancy stiffness bound the part budget enforces.
 * Value: buoyancy acts per triangle in the core, so a gap in a hull is free lift and a reversed
 * triangle is negative lift; these checks refuse such a part where it is made, not when it floats.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths here.
 */

import { STEP_SECONDS } from '../design.ts';
import type { CommandBatch } from '../commands.ts';
import type { Part } from './part.ts';

/** A hull triangle: three node indices (outward winding) and the compartment it bounds (−1 for none). */
export interface HullTri {
  nodes: [number, number, number];
  compartment: number;
}

/** A compartment: the volume its generator states, in cubic metres, which the triangles must match. */
export interface Compartment {
  volume: number;
}

/** The core's `-gravity_at(0).y`, m/s². */
export const HULL_GRAVITY = 9.81;
/** The density the core assumes for sea water, kg/m³ (`water::DEFAULT_DENSITY`). */
export const HULL_WATER_DENSITY = 1025;
/** The margin on the buoyancy stiffness: `sqrt(k_b / m) · Δt` of any node must stay at or under this. */
export const BUOYANCY_RATE_BUDGET = 0.5;
/** The most a compartment's triangles may differ from its stated volume (fraction of the stated volume). */
export const HULL_VOLUME_TOLERANCE = 0.02;

/** Area of the polygon through `points` in the xz plane (shoelace), positive for counter-clockwise from +y. */
export function polygonArea(points: ReadonlyArray<readonly [number, number]>): number {
  let a = 0;
  for (let j = 0; j < points.length; j++) {
    const [x, z] = points[j]!;
    const [x2, z2] = points[(j + 1) % points.length]!;
    a += x * z2 - x2 * z;
  }
  return a / 2;
}

/** `(b − a) × (c − a)` for three nodes of the part. */
function triCross(part: Part, t: HullTri): [number, number, number] {
  const a = part.nodes[t.nodes[0]]!;
  const b = part.nodes[t.nodes[1]]!;
  const c = part.nodes[t.nodes[2]]!;
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const uz = b.z - a.z;
  const vx = c.x - a.x;
  const vy = c.y - a.y;
  const vz = c.z - a.z;
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/**
 * The volume the triangles of `compartment` enclose, by the divergence theorem `V = (1/6) Σ a · (b × c)`
 * about the first triangle's first corner. Positive for outward winding.
 */
export function compartmentVolume(part: Part, compartment: number): number {
  let origin: [number, number, number] | null = null;
  let v = 0;
  for (const t of part.hull) {
    if (t.compartment !== compartment) continue;
    const n0 = part.nodes[t.nodes[0]]!;
    origin ??= [n0.x, n0.y, n0.z];
    const [ox, oy, oz] = origin;
    const p = t.nodes.map((i) => {
      const n = part.nodes[i]!;
      return [n.x - ox, n.y - oy, n.z - oz] as const;
    });
    const [a, b, c] = [p[0]!, p[1]!, p[2]!];
    v += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return v / 6;
}

/**
 * What is wrong with the part's hulls, one sentence each (empty when sound): a triangle on a node
 * that does not exist, on a repeated node or with no area, a compartment that does not exist, a
 * compartment edge not shared by exactly two triangles in opposite directions (a gap, a
 * double wall, or a reversed triangle), and a compartment whose triangles enclose a volume more
 * than 2% off the stated one (this catches a closed hull wound inward as well).
 */
export function hullProblems(part: Part): string[] {
  const problems: string[] = [];
  const count = part.compartments.length;
  for (const [k, t] of part.hull.entries()) {
    const [a, b, c] = t.nodes;
    if (![a, b, c].every((i) => Number.isInteger(i) && i >= 0 && i < part.nodes.length)) {
      problems.push(`hull triangle ${k} uses a node that does not exist`);
      continue;
    }
    if (a === b || b === c || a === c) {
      problems.push(`hull triangle ${k} repeats a node`);
      continue;
    }
    if (!Number.isInteger(t.compartment) || t.compartment < -1 || t.compartment >= count) {
      problems.push(`hull triangle ${k} bounds compartment ${t.compartment}, which does not exist`);
      continue;
    }
    const n = triCross(part, t);
    if (!(n[0] * n[0] + n[1] * n[1] + n[2] * n[2] > 0)) problems.push(`hull triangle ${k} has no area`);
  }
  if (problems.length > 0) return problems;
  for (let c = 0; c < count; c++) {
    const edges = new Map<string, number>();
    let triangles = 0;
    for (const t of part.hull) {
      if (t.compartment !== c) continue;
      triangles++;
      for (let e = 0; e < 3; e++) {
        const from = t.nodes[e]!;
        const to = t.nodes[(e + 1) % 3]!;
        const key = `${from}>${to}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    }
    if (triangles === 0) {
      problems.push(`compartment ${c} has no triangles`);
      continue;
    }
    let bad = 0;
    for (const [key, uses] of edges) {
      const [from, to] = key.split('>');
      if (uses !== 1 || edges.get(`${to}>${from}`) !== 1) bad++;
    }
    if (bad > 0) {
      problems.push(`compartment ${c} does not close: ${bad} of its ${edges.size} edges are not shared by exactly two triangles in opposite directions`);
      continue;
    }
    const stated = part.compartments[c]!.volume;
    const v = compartmentVolume(part, c);
    if (!(Math.abs(v - stated) <= HULL_VOLUME_TOLERANCE * stated)) {
      problems.push(`compartment ${c} encloses ${v} m³ by its triangles but its generator states ${stated} m³ (more than ${HULL_VOLUME_TOLERANCE * 100}% apart)`);
    }
  }
  return problems;
}

/**
 * The buoyancy spring `k_b = ρ g A_n` at each node, with `A_n` one sixth of the area of every
 * compartment triangle the node is in (a triangle gives a third of its area to each corner, and the
 * waterplane of a closed hull is at most half its area). The core's `hull::node_stiffness` is the
 * same sum.
 */
export function nodeStiffness(part: Part): number[] {
  const k: number[] = new Array(part.nodes.length).fill(0);
  for (const t of part.hull) {
    if (t.compartment < 0) continue;
    const n = triCross(part, t);
    const area = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) / 2;
    for (const i of t.nodes) k[i]! += (HULL_WATER_DENSITY * HULL_GRAVITY * area) / 6;
  }
  return k;
}

/** The largest `sqrt(k_b / m) · Δt` of any node: what the budget holds under `BUOYANCY_RATE_BUDGET`. 0 for a part with no hull. */
export function buoyancyRate(part: Part): number {
  const k = nodeStiffness(part);
  let worst = 0;
  for (const [i, kb] of k.entries()) {
    if (!(kb > 0)) continue;
    const r = Math.sqrt(kb / part.nodes[i]!.mass) * STEP_SECONDS;
    if (r > worst) worst = r;
  }
  return worst;
}

/**
 * Sends the part's compartments (each with the volume its triangles enclose), then its triangles,
 * in order. Compartment `i` of the part is compartment `i` of an empty world.
 */
export function compileHull(batch: CommandBatch, part: Part): void {
  for (let c = 0; c < part.compartments.length; c++) batch.addCompartment(compartmentVolume(part, c));
  const edges = hullEdges(part);
  for (const t of part.hull) {
    const [a, b, c] = t.nodes;
    batch.addHullTri(a, b, c, t.compartment, edges(t));
  }
}

/** Use the same breach edges for the compiled compartment and its visual inspection. */
export function hullEdges(part: Part) {
  // The beam along each edge, the lowest-numbered one between its two nodes (-1 when there is none):
  // a compartment breaches when one of them breaks (ABI 19). Beam `i` of the part is beam `i` of an
  // empty world, as `compilePart` sends them in order.
  const beamOf = new Map<number, number>();
  const key = (a: number, b: number) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  for (const [i, b] of part.beams.entries()) {
    const k = key(b.a, b.b);
    if (!beamOf.has(k)) beamOf.set(k, i);
  }
  const edge = (a: number, b: number) => beamOf.get(key(a, b)) ?? -1;
  return (t: HullTri): [number, number, number] => {
    const [a, b, c] = t.nodes;
    return [edge(a, b), edge(b, c), edge(c, a)];
  };
}
