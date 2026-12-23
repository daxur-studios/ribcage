/**
 * Purpose: a solid part (plan 031, phase 31.7). `makeSolid` takes a finished part and makes it one
 * rigid piece for good: one never-live segment, and a convex hull over its end rings is its skin,
 * the one surface the world outside its craft touches.
 * Value: a fuselage that never bends costs one body and one shape instead of a live lattice and its
 * surface net, while live wings welded to its nodes still flex, load it and tear off.
 *
 * The nodes keep the mass, the air elements, the hull triangles for the water and the surface flags:
 * inside its own craft a solid part still collides by its nodes and beams, by plan 016's rules.
 */

import type { Part } from './part.ts';

/** The part types that are one convex body, so their hull is their shape. */
export const SOLID_TYPES: readonly string[] = ['tank', 'truss', 'pod', 'engine', 'chassis'];

/** The most points a hull may have in the core. */
const MAX_POINTS = 64;

/** `part` as a solid; the one given is not changed. Refuses a part type not in `SOLID_TYPES`. */
export function makeSolid(part: Part): Part {
  if (!SOLID_TYPES.includes(part.type)) throw new Error(`a ${part.type} cannot be solid; ${SOLID_TYPES.join(', ')} can`);
  // A straight tube's middle rings lie on its walls, so its two end rings are the whole hull. The
  // other three are a cone or a box: every surface node is a corner of it.
  const ends = part.rings.map((r) => r.nodes);
  const tube = part.type === 'tank' || part.type === 'truss';
  const nodes = tube ? ends.flat() : part.nodes.flatMap((n, i) => (n.surface ? [i] : []));
  if (nodes.length > MAX_POINTS) throw new Error(`a solid ${part.type} has ${nodes.length} corners; at most ${MAX_POINTS} are allowed`);
  return {
    ...part,
    nodes: part.nodes.map((n) => ({ ...n, segment: 0 })),
    aero: part.aero.map((e) => ({ ...e, segment: 0 })),
    segments: [{ neverLive: true }],
    seams: [],
    skins: [{ segment: 0, nodes }],
  };
}
