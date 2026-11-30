/**
 * Purpose: the chassis generator (plan 014, phase 14.0): the rover's box frame as a part of its own,
 * with an axle stub outside each bottom corner and a hinge port (`axle0` to `axle3`) on each, so a
 * craft file can hinge wheels on it. The same lattice as `rover.ts` builds by hand, centred on the
 * origin with its bottom at y = 0.
 * Value: the rover becomes a craft file (a chassis, four wheels, four hinge joins and a `throttle`
 * action) instead of a hand-wired special case.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`).
 */

import type { MaterialId } from './material.ts';
import { ZETA_STRUCTURE, emptyPart, type Part } from './part.ts';
import { DEFAULT_NODE_RADIUS, distributeMass, requirePositive } from './shared.ts';

export interface ChassisParams {
  /** Length (x), width between the axle corners (z) and height (y), in metres. */
  length: number;
  width: number;
  height: number;
  /** Length of each axle stub outside its corner, along z, in metres: the wheel's axle length. */
  stub: number;
  material: MaterialId;
  /** Cross-section area of every member in square metres. */
  memberArea: number;
  /** Stated mass in kilograms. */
  mass: number;
  nodeRadius?: number;
}

/**
 * Nodes: the bottom corners 0 to 3 at (+x,+z) (−x,+z) (−x,−z) (+x,−z), the top corners 4 to 7 above
 * them, and the stubs 8 to 11 outside the bottom corners along z. Hinge port `axle<i>` runs from
 * corner `i` (inboard) to stub `8 + i` (outboard), with the top corner `4 + i` as its reference.
 */
export function chassis(p: ChassisParams): Part {
  requirePositive('a chassis length', p.length);
  requirePositive('a chassis width', p.width);
  requirePositive('a chassis height', p.height);
  requirePositive('a chassis stub', p.stub);
  requirePositive('a chassis member area', p.memberArea);
  requirePositive('a chassis mass', p.mass);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a chassis node radius', radius);
  const part = emptyPart('chassis');
  part.segments.push({ neverLive: false });
  const hx = p.length / 2;
  const hz = p.width / 2;
  const corners: [number, number][] = [[hx, hz], [-hx, hz], [-hx, -hz], [hx, -hz]];
  for (const [x, z] of corners) part.nodes.push({ x, y: 0, z, mass: 1, radius, segment: 0, surface: true });
  for (const [x, z] of corners) part.nodes.push({ x, y: p.height, z, mass: 1, radius, segment: 0, surface: true });
  for (const [x, z] of corners) part.nodes.push({ x, y: 0, z: z > 0 ? z + p.stub : z - p.stub, mass: 1, radius, segment: 0, surface: false });
  const beam = (a: number, b: number): void => {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: a < 8 && b < 8 });
  };
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    beam(i, j);
    beam(4 + i, 4 + j);
    beam(i, 4 + i);
    beam(i, 4 + j);
    beam(j, 4 + i);
  }
  beam(0, 2);
  beam(1, 3);
  beam(4, 6);
  beam(5, 7);
  // Each stub braced to its corner, the top above it and the other bottom corner on its side: a rigid tetrahedron on a face.
  const sameSide = [1, 0, 3, 2];
  for (let i = 0; i < 4; i++) {
    beam(8 + i, i);
    beam(8 + i, 4 + i);
    beam(8 + i, sameSide[i]!);
  }
  distributeMass(part, p.mass);
  part.axles = [
    ...[0, 1, 2, 3].map((i) => ({ id: `axle${i}`, a: i, b: 8 + i, ref: 4 + i })),
    // The steering pins of each corner: bottom corner up to the top corner, the stub as the reference.
    ...[0, 1, 2, 3].map((i) => ({ id: `steer${i}`, a: i, b: 4 + i, ref: 8 + i })),
  ];
  return part;
}
