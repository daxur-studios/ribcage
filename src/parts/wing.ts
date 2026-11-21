/**
 * Purpose: the wing generator (plan 006, phase 6.6): a tapered wing of spars, ribs and skin on the x
 * axis from span, chord, taper, thickness and material, with one segment and one strip element per
 * rib bay, optional control strips, and a root mount ring.
 * Value: the first part the air lifts. Its bays never sleep, its strips carry the lift, and its
 * budget includes the aero rate, so a wing too light for the air is refused with the numbers.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`).
 *
 * Layout (the wing flies towards +z, lift is +y, the span runs along +x from the root at x = 0):
 * - Rib `k` is at `x = k · span / bays` and has four nodes, `4k + j`, going round the rectangle:
 *   0 leading edge top, 1 trailing edge top, 2 trailing edge bottom, 3 leading edge bottom. The
 *   leading edge is straight (z = 0), the chord shrinks linearly from `chord` at the root to
 *   `taper · chord` at the tip, the thickness is the same everywhere.
 * - Members: each rib's perimeter and diagonals (ring beams), then bay by bay the four spars
 *   (the corner longitudinals, `sparArea`) and the skin diagonals (`skinArea`), both diagonals in
 *   every wall quad as in the tube.
 * - Segments: one per bay, laid out as in a tube: rib 0 and rib 1 are in segment 0, rib `k` in
 *   segment `k − 1`. Every one is flagged never-sleep. The seam between bays `k − 1` and `k` has
 *   the spars' area `4 A_s` and their flapwise bending `4 A_s (t / 2)²`. The root has no seam of its
 *   own: a wing joined at its root ring gets one from the assembler, from the members that cross.
 * - Strips: one per bay, `[S, A, C_D0, tau, C_f]`. `S` is the bay's planform area and `A` the whole
 *   wing's aspect ratio as the air sees it with the root as a reflection plane: `2 span² / S_total`.
 *   The force shares out over the bay's eight corner nodes, 3 to each leading-edge node and 1 to
 *   each trailing-edge node, which puts it at the quarter chord of the bay's mid chord. The frame
 *   is `[TE, LE, root, tip]` on the inner rib's top trailing and leading nodes and the outer rib's
 *   top leading node.
 * - Control strips: the outermost `controlBays` strips get `tau = controlTau` and are tagged with
 *   the control's kind; a deflection command on them moves the surface.
 * - Root ring `root`: the four nodes of rib 0, axis −x. It joins another wing's root ring.
 */

import { AERO_STRIP, AIR_RHO0, SKIN_FRICTION, aeroRate, AERO_DESIGN_SPEED, AERO_RATE_BUDGET } from './aero.ts';
import type { MaterialId } from './material.ts';
import { ZETA_STRUCTURE, emptyPart, type Part, type V3 } from './part.ts';
import { fitSurfaceRadius } from './gap.ts';
import { DEFAULT_NODE_RADIUS, addWall, distributeMass, markSurface, requirePositive, ringBracing, wholeAtLeast } from './shared.ts';

/** Control kinds as numbers, for the craft file: 0 none, 1 aileron, 2 elevator, 3 rudder. */
export const WING_CONTROLS = ['aileron', 'elevator', 'rudder'] as const;

export interface WingParams {
  /** Root to tip, in metres. */
  span: number;
  /** Chord at the root in metres. */
  chord: number;
  /** Tip chord over root chord, above 0 and at most 1. */
  taper: number;
  /** Thickness in metres, the same along the span. */
  thickness: number;
  /** Rib bays, at least 1. */
  bays: number;
  material: MaterialId;
  /** Area of each of the four spars (default 4e-4 m²). */
  sparArea?: number;
  /** Area of every rib and skin member (default 6e-5 m², the shear dial). */
  skinArea?: number;
  /** Stated total mass in kilograms, at least the members' own; leave out for the members' own mass. */
  mass?: number;
  /** Control kind: 0 none (default), 1 aileron, 2 elevator, 3 rudder. */
  control?: number;
  /** How many of the outermost bays carry the control (default 1). */
  controlBays?: number;
  /** Flap effectiveness of a control strip, above 0 and at most 1 (default 0.5). */
  controlTau?: number;
  /** Collision radius of each node in metres (default 0.05). */
  nodeRadius?: number;
  /** 1 for the left-hand wing: the same wing reflected, its span running along −x (default 0). */
  mirror?: number;
}

/** Profile drag coefficient of a strip **[assumption]**. */
export const WING_CD0 = 0.012;

export const WING_SPAR_AREA = 4e-4;
export const WING_SKIN_AREA = 6e-5;

/**
 * A wing. Refuses bad parameters with the reason, a stated mass below the members' own, and a wing
 * whose aero rate at the design speed is over the budget (it needs more mass, or a smaller area).
 */
export function wing(p: WingParams): Part {
  requirePositive('a wing span', p.span);
  requirePositive('a wing chord', p.chord);
  requirePositive('a wing thickness', p.thickness);
  if (!(p.taper > 0 && p.taper <= 1)) throw new Error(`a wing taper must be above 0 and at most 1, not ${p.taper}`);
  wholeAtLeast('the number of wing bays', p.bays, 1);
  const sparArea = p.sparArea ?? WING_SPAR_AREA;
  const skinArea = p.skinArea ?? WING_SKIN_AREA;
  requirePositive('a wing spar area', sparArea);
  requirePositive('a wing skin area', skinArea);
  const nodeRadius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a wing node radius', nodeRadius);
  const control = p.control ?? 0;
  if (!Number.isInteger(control) || control < 0 || control > 3) throw new Error(`a wing control is 0 (none), 1 (aileron), 2 (elevator) or 3 (rudder), not ${control}`);
  const controlBays = p.controlBays ?? 1;
  wholeAtLeast('the number of wing control bays', controlBays, 1);
  if (controlBays > p.bays) throw new Error(`a wing cannot have ${controlBays} control bays out of ${p.bays}`);
  const controlTau = p.controlTau ?? 0.5;
  if (!(controlTau > 0 && controlTau <= 1)) throw new Error(`a wing control effectiveness must be above 0 and at most 1, not ${controlTau}`);

  const mirror = p.mirror ?? 0;
  if (mirror !== 0 && mirror !== 1) throw new Error(`a wing mirror is 0 (right-hand) or 1 (left-hand), not ${mirror}`);
  const sx = mirror === 1 ? -1 : 1;
  const bays = p.bays;
  const part = emptyPart('wing');
  const half = p.thickness / 2;
  const chordAt = (k: number): number => p.chord * (1 - ((1 - p.taper) * k) / bays);
  for (let b = 0; b < bays; b++) part.segments.push({ neverLive: false, neverSleep: true });
  for (let k = 0; k <= bays; k++) {
    const x = k === 0 ? 0 : (sx * (k * p.span)) / bays;
    const c = chordAt(k);
    const segment = k === 0 ? 0 : k - 1;
    const at = (y: number, z: number): void => {
      part.nodes.push({ x, y, z, mass: 0, radius: nodeRadius, segment, surface: false });
    };
    at(half, 0);
    at(half, -c);
    at(-half, -c);
    at(-half, 0);
  }
  const beam = (a: number, b: number, ring: boolean, area: number): void => {
    part.beams.push({ a, b, material: p.material, area, zeta: ZETA_STRUCTURE, ring, surface: false });
  };
  for (let k = 0; k <= bays; k++) for (const [a, b] of ringBracing(4)) beam(4 * k + a, 4 * k + b, true, skinArea);
  // A spar joins a corner to the same corner of the next rib, so its two numbers differ by 4.
  for (let k = 0; k < bays; k++) addWall(part, 4, 4 * k, 4 * (k + 1), (a, b) => beam(a, b, false, (b - a) % 4 === 0 ? sparArea : skinArea), null, k);
  // The skin: the wall quads of every bay, and the tip rib (the root rib is the joint, not skin).
  for (let k = 0; k < bays; k++) for (let j = 0; j < 4; j++) part.quads.push([4 * k + j, 4 * k + ((j + 1) % 4), 4 * (k + 1) + ((j + 1) % 4), 4 * (k + 1) + j]);
  part.quads.push([4 * bays, 4 * bays + 1, 4 * bays + 2, 4 * bays + 3]);
  markSurface(part);
  if (p.nodeRadius === undefined) fitSurfaceRadius(part);
  for (let k = 1; k < bays; k++) {
    part.seams.push({ segmentA: k - 1, segmentB: k, area: 4 * sparArea, bending: 4 * sparArea * (half * half) });
  }

  // Air: one strip per bay.
  const planform = (p.span * (p.chord + p.chord * p.taper)) / 2;
  const aspect = (2 * p.span * p.span) / planform;
  const tag = control === 0 ? undefined : WING_CONTROLS[control - 1];
  const bayLength = p.span / bays;
  for (let b = 0; b < bays; b++) {
    const area = (bayLength * (chordAt(b) + chordAt(b + 1))) / 2;
    const flap = tag !== undefined && b >= bays - controlBays;
    const inner = 4 * b;
    const outer = 4 * (b + 1);
    const e: Part['aero'][number] = {
      segment: b,
      kind: AERO_STRIP,
      coef: [area, aspect, WING_CD0, flap ? controlTau : 0, 2 * SKIN_FRICTION],
      nodes: [
        { node: inner, weight: 3 },
        { node: inner + 1, weight: 1 },
        { node: inner + 2, weight: 1 },
        { node: inner + 3, weight: 3 },
        { node: outer, weight: 3 },
        { node: outer + 1, weight: 1 },
        { node: outer + 2, weight: 1 },
        { node: outer + 3, weight: 3 },
      ],
      // A left-hand wing names the two ends the other way round, so the span the core reads is still +x and the lift +y.
      frame: [inner + 1, inner, mirror === 1 ? outer : inner, mirror === 1 ? inner : outer],
    };
    if (flap && tag !== undefined) e.control = tag;
    part.aero.push(e);
  }

  // The root ring: rib 0, outward along −x. Its radius is a corner's distance from the centre.
  const rootChord = chordAt(0);
  const out: V3 = [-sx, 0, 0];
  part.rings.push({ id: 'root', nodes: [0, 1, 2, 3], centre: [0, 0, -rootChord / 2], axis: out, radius: Math.sqrt((rootChord / 2) * (rootChord / 2) + half * half) });
  // Two mount patches on rib 0, for a wing that stands on the side of a fuselage (the whole rib is the patch, so the
  // fuselage's wall quad must be as wide as the wing is thick and as long as its root chord):
  // `mount` is used when this wing is the child (its outward points into the wing, as a leg's does), `carry`
  // when it is the parent (its outward points away from the wing, at the part that stands on the root).
  const into: [number, number, number, number] = mirror === 1 ? [0, 3, 1, 2] : [3, 0, 2, 1];
  const away: [number, number, number, number] = mirror === 1 ? [3, 0, 2, 1] : [0, 3, 1, 2];
  part.patches.push({ id: 'mount', nodes: into }, { id: 'carry', nodes: away });
  const tipChord = chordAt(bays);
  part.capsule = { a: [0, 0, -rootChord / 2], b: [sx * p.span, 0, -tipChord / 2], radius: Math.sqrt((tipChord / 2) * (tipChord / 2) + half * half) };
  distributeMass(part, p.mass ?? null);
  const rate = aeroRate(part);
  if (!(rate <= AERO_RATE_BUDGET)) {
    throw new Error(`this wing's aero rate is ${rate} at ${AERO_DESIGN_SPEED} m/s (air ${AIR_RHO0} kg/m³), over the budget of ${AERO_RATE_BUDGET}: its nodes are too light for its area; give it more mass or fewer, shorter bays`);
  }
  return part;
}
