/**
 * Purpose: the decoupler generator (plan 021, phase 21.3): a short open tube of two rings whose
 * between-ring members are the cut. The assembler makes those members one break group and lists it
 * in `Craft.decouplers`, so a fire command breaks exactly them and pushes the two sides apart.
 * Value: staging. A rocket is built as one craft; the decoupler is where it comes apart on command,
 * and nowhere else, with a stated push.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`).
 */

import type { MaterialId } from './material.ts';
import type { Part } from './part.ts';
import { DEFAULT_NODE_RADIUS, buildTube, isRingCount, requirePositive, ringBracing, ringPoint, RING_COUNTS } from './shared.ts';

export interface DecouplerParams {
  /** Ring radius in metres. */
  radius: number;
  /** Height from the bottom ring to the top ring in metres. */
  height: number;
  /** Nodes in each ring: one of 4, 6, 8, 12, 16, 24. */
  ringNodes: number;
  material: MaterialId;
  /** Cross-section area of each member in square metres. */
  memberArea: number;
  /** Stated total mass in kilograms: at least the members' own mass. */
  mass: number;
  /** The push when it fires, in newton-seconds on each side (zero for none). */
  impulse: number;
  /** Collision radius of each node in metres (default 0.05). */
  nodeRadius?: number;
  /** Turns the ring points about the axis by this many 7.5° units (default 0), as a tank's `turn`. */
  turn?: number;
}

/**
 * A decoupler. Node order: the bottom ring (0 to n−1), then the top ring (n to 2n−1). Attachment
 * rings `bottom` (outward axis −y) and `top` (+y). Its `decoupler` lists the between-ring members
 * (the longitudinals and both diagonals of each wall quad) and the impulse. One segment; welded on
 * by its bottom ring, that ring takes the parent's segment, so the cut falls between two segments.
 * No hull: it is an open ring frame. Refuses bad parameters with the reason, and a stated mass below
 * the members' own.
 */
export function decoupler(p: DecouplerParams): Part {
  requirePositive('a decoupler radius', p.radius);
  requirePositive('a decoupler height', p.height);
  requirePositive('a decoupler member area', p.memberArea);
  if (!isRingCount(p.ringNodes)) throw new Error(`a decoupler ring has ${p.ringNodes} nodes; the counts allowed are ${RING_COUNTS.join(', ')}`);
  if (!(p.impulse >= 0) || !Number.isFinite(p.impulse)) throw new Error(`a decoupler impulse is a newton-second figure of zero or more, not ${p.impulse}`);
  const nodeRadius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a decoupler node radius', nodeRadius);
  const turn = p.turn ?? 0;
  if (!Number.isInteger(turn)) throw new Error(`a decoupler turn is a whole number of 7.5° units, not ${turn}`);
  const section: [number, number][] = [];
  for (let j = 0; j < p.ringNodes; j++) {
    const [x, z] = ringPoint(p.ringNodes, j, p.radius, turn);
    section.push([x, z]);
  }
  const part = buildTube({
    type: 'decoupler',
    section,
    sectionRadius: p.radius,
    rings: 2,
    spacing: p.height,
    ringBeams: ringBracing(p.ringNodes),
    material: p.material,
    area: p.memberArea,
    nodeRadius,
    mass: p.mass,
    round: true,
    fit: p.nodeRadius === undefined,
  });
  const n = p.ringNodes;
  const cut: number[] = [];
  for (const [k, b] of part.beams.entries()) if ((b.a < n) !== (b.b < n)) cut.push(k);
  part.decoupler = { beams: cut, impulse: p.impulse };
  return part;
}
