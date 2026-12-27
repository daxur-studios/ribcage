/**
 * Purpose: closes a watertight compartment for a megastructure that floats, and puts two floating things in one sea.
 * Value: a hull and an iceberg are built from the same pieces.
 * Notes: a room needs its joints all round its middle, or a panel would be wound the wrong way.
 */
import type { Beam, Floats, Structure } from './mega-crash.ts';

export type Panel = Floats['panels'][number];
type Three = [number, number, number];

/** Winds these triangles of joints outward round the middle of `joints`, and measures what they hold, m³. */
export function closed(nodes: ArrayLike<number>, joints: readonly number[], triangles: readonly (readonly [number, number, number])[]): { volume: number; wound: Three[] } {
  const mid = [0, 1, 2].map(k => joints.reduce((s, n) => s + nodes[n * 3 + k]!, 0) / joints.length);
  let volume = 0;
  const wound = triangles.map(([a, b, c]): Three => {
    const [u, v, w] = [a, b, c].map(n => mid.map((m, k) => nodes[n * 3 + k]! - m)) as [number[], number[], number[]];
    const six = u[0]! * (v[1]! * w[2]! - v[2]! * w[1]!) + u[1]! * (v[2]! * w[0]! - v[0]! * w[2]!) + u[2]! * (v[0]! * w[1]! - v[1]! * w[0]!);
    volume += Math.abs(six) / 6;
    return six > 0 ? [a, b, c] : [a, c, b];
  });
  return { volume, wound };
}

/** One structure after another in the same sea. The first keeps its joint, beam and room numbers, and sets the sea and the width of cracks. */
export function together(one: Structure & { floats: Floats }, two: Structure & { floats: Floats }): Structure & { floats: Floats } {
  const joint = one.mass.length, beam = one.beams.length, room = one.floats.rooms.length;
  const nodes = new Float64Array(one.nodes.length + two.nodes.length), mass = new Float64Array(joint + two.mass.length);
  nodes.set(one.nodes); nodes.set(two.nodes, joint * 3);
  mass.set(one.mass); mass.set(two.mass, joint);
  return {
    nodes, mass,
    beams: [...one.beams, ...two.beams.map((s): Beam => ({ ...s, a: s.a + joint, b: s.b + joint }))],
    floats: {
      ...one.floats,
      rooms: [...one.floats.rooms, ...two.floats.rooms],
      panels: [...one.floats.panels, ...two.floats.panels.map((p): Panel => ({ ...p, a: p.a + joint, b: p.b + joint, c: p.c + joint, room: p.room + room, ...(p.edges && { edges: p.edges.map(k => k + beam) as Three }) }))],
      passages: [...one.floats.passages ?? [], ...(two.floats.passages ?? []).map(p => ({ ...p, from: p.from + room, to: p.to === null ? null : p.to + room, a: p.a + joint, b: p.b + joint }))],
    },
  };
}
