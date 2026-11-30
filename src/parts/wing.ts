/**
 * Purpose: the wing generator (plan 006, phase 6.6; plan 014, phase 14.4): a tapered wing of spars,
 * ribs and skin on the x axis from span, chord, taper, thickness and material, with one segment and
 * one strip element per rib bay, control strips, and a root mount ring.
 * Value: the first part the air lifts. Its bays never sleep, its strips carry the lift, and its
 * budget includes the aero rate, so a wing too light for the air is refused with the numbers.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`); the angles below go through short
 * power series in those operations, so a wing is the same bits on every machine.
 *
 * Layout (the wing flies towards +z, lift is +y, the span runs along +x from the root at x = 0):
 * - Rib `r` has four nodes, `4r + j`, going round the rectangle: 0 leading edge top, 1 trailing edge
 *   top, 2 trailing edge bottom, 3 leading edge bottom. The chord shrinks linearly from `chord` at
 *   the root rib to `taper · chord` at the tip. The thickness is `thickness` everywhere, or with
 *   `thicknessRatio` that share of the local chord (so it tapers with the chord). `sweep` slides each
 *   rib aft by `station · tan(sweep)` (the leading edge leans back), `incidence` pitches the ribs nose
 *   up about the root's leading edge, and `dihedral` raises the tips.
 * - A **root adapter** (`mountThickness`): rib 0 is then the mount rib, as wide as the wall it
 *   stands on (`mountThickness`) and as long as the root chord, and the first bay is a short stiff wedge
 *   (`adapterLength`, members of `adapterArea`) from it to the true root rib, so the root rib's
 *   thickness is the wing's own and no longer the wall's. Without it rib 0 is the root rib, as before.
 * - Members: each rib's perimeter and diagonals (ring beams), then bay by bay the four spars
 *   (the corner longitudinals, `sparArea`) and the skin diagonals (`skinArea`), both diagonals in
 *   every wall quad as in the tube.
 * - Segments: one per wing bay, laid out as in a tube: the first two ribs (the first three with an
 *   adapter) are in segment 0, each later rib in the segment of the bay it ends. Every one is flagged
 *   never-sleep. The seam between bays has the spars' area `4 A_s` and their flapwise bending
 *   `4 A_s (t / 2)²`. The root has no seam of its own: a wing joined at its root ring gets one from
 *   the assembler, from the members that cross.
 * - Strips: one per wing bay, `[S, A, C_D0, tau, C_f]`. `S` is the bay's planform area and `A` the
 *   whole wing's aspect ratio as the air sees it with the root as a reflection plane: `2 span² / S_total`.
 *   The force shares out over the bay's eight corner nodes, 3 to each leading-edge node and 1 to
 *   each trailing-edge node, which puts it at the quarter chord of the bay's mid chord. The frame
 *   is `[TE, LE, root, tip]` on the inner rib's top trailing and leading nodes and the outer rib's
 *   top leading node (the core takes the span along the leading edge, so sweep needs nothing more).
 * - Control strips: up to three groups laid from the tip inwards (`control`, `control2`,
 *   `control3`, each with its bays and effectiveness), each tagged with its kind (aileron, elevator,
 *   rudder or flap); a deflection command on a strip moves that surface alone.
 * - Root ring `root`: the four nodes of rib 0, axis −x. It joins another wing's root ring.
 */

import { AERO_STRIP, AIR_RHO0, SKIN_FRICTION, aeroRate, AERO_DESIGN_SPEED, AERO_RATE_BUDGET } from './aero.ts';
import type { MaterialId } from './material.ts';
import { ZETA_STRUCTURE, emptyPart, type Part, type V3 } from './part.ts';
import { fitSurfaceRadius } from './gap.ts';
import { DEFAULT_NODE_RADIUS, addWall, distributeMass, markSurface, requirePositive, ringBracing, wholeAtLeast } from './shared.ts';

/** Control kinds as numbers, for the craft file: 0 none, 1 aileron, 2 elevator, 3 rudder, 4 flap. */
export const WING_CONTROLS = ['aileron', 'elevator', 'rudder', 'flap'] as const;

export interface WingParams {
  /** Root rib to tip, in metres. */
  span: number;
  /** Chord at the root in metres. */
  chord: number;
  /** Tip chord over root chord, above 0 and at most 1. */
  taper: number;
  /** Thickness in metres, the same along the span. Give this or `thicknessRatio`, not both. */
  thickness?: number;
  /** Thickness as a share of the local chord (0.12 is a 12% wing): it tapers with the chord. */
  thicknessRatio?: number;
  /** Rib bays, at least 1. */
  bays: number;
  material: MaterialId;
  /** Area of each of the four spars (default 4e-4 m²). */
  sparArea?: number;
  /** Area of every skin diagonal, and of the ribs unless `ribArea` is set (default 6e-5 m², the shear dial). */
  skinArea?: number;
  /** Area of the rib members alone (default: the skin area). A thin wing's ribs are short and stiff in the step budget, so they may be lighter than its diagonals. */
  ribArea?: number;
  /** Stated total mass in kilograms, at least the members' own; leave out for the members' own mass. */
  mass?: number;
  /** Control kind of the outermost group: 0 none (default), 1 aileron, 2 elevator, 3 rudder, 4 flap. */
  control?: number;
  /** How many of the outermost bays carry it (default 1). */
  controlBays?: number;
  /** Flap effectiveness of its strips, above 0 and at most 1 (default 0.5). */
  controlTau?: number;
  /** A second group of strips, just inboard of the first (kind, bays, effectiveness as above). */
  control2?: number;
  controlBays2?: number;
  controlTau2?: number;
  /** A third group, inboard of the second. */
  control3?: number;
  controlBays3?: number;
  controlTau3?: number;
  /** Leading-edge sweep back in degrees, -60 to 60 (default 0). */
  sweep?: number;
  /** Dihedral in degrees, -30 to 30 (default 0); needs a root adapter. */
  dihedral?: number;
  /** Incidence in degrees, nose up, -20 to 20 (default 0); needs a root adapter. */
  incidence?: number;
  /** Width in metres of the wall the wing stands on: adds the root adapter, so the root rib may have any thickness. */
  mountThickness?: number;
  /** Length of the root adapter in metres (default 0.3 of the root chord). */
  adapterLength?: number;
  /** Area of the adapter's members (default four times the spar area): the wedge is stiff. */
  adapterArea?: number;
  /** Collision radius of each node in metres (default 0.05). */
  nodeRadius?: number;
  /** 1 for the left-hand wing: the same wing reflected, its span running along −x (default 0). */
  mirror?: number;
}

/** Profile drag coefficient of a strip **[assumption]**. */
export const WING_CD0 = 0.012;

export const WING_SPAR_AREA = 4e-4;
export const WING_SKIN_AREA = 6e-5;
/** The adapter's members are this multiple of the spar area unless stated **[assumption]**. */
export const WING_ADAPTER_AREA_FACTOR = 4;
/** The adapter is this share of the root chord long unless stated **[assumption]**. */
export const WING_ADAPTER_LENGTH_SHARE = 0.3;

const PI = 3.141592653589793;

/** Sine and cosine of an angle in degrees, up to 60°, by power series: `+ − × ÷` only, the same bits everywhere. */
function sinCosDeg(deg: number): { sin: number; cos: number } {
  const x = (deg * PI) / 180;
  const x2 = x * x;
  let sin = x;
  let cos = 1;
  let ts = x;
  let tc = 1;
  for (let n = 1; n <= 9; n++) {
    tc = (-tc * x2) / ((2 * n - 1) * (2 * n));
    ts = (-ts * x2) / ((2 * n) * (2 * n + 1));
    cos += tc;
    sin += ts;
  }
  return { sin, cos };
}

/** The planform formula's aerodynamic centre aft of the root leading edge, for a swept tapered wing (`sweep` in degrees): `y_MAC tan Λ + c_MAC / 4`. */
export function wingAerodynamicCentre(span: number, chord: number, taper: number, sweep: number): number {
  const { sin, cos } = sinCosDeg(sweep);
  const yMac = (span / 3) * ((1 + 2 * taper) / (1 + taper));
  const cMac = ((2 / 3) * chord * (1 + taper + taper * taper)) / (1 + taper);
  return (yMac * sin) / cos + cMac / 4;
}

/**
 * A wing. Refuses bad parameters with the reason, a stated mass below the members' own, and a wing
 * whose aero rate at the design speed is over the budget (it needs more mass, or a smaller area).
 */
export function wing(p: WingParams): Part {
  requirePositive('a wing span', p.span);
  requirePositive('a wing chord', p.chord);
  if (p.thickness !== undefined && p.thicknessRatio !== undefined) throw new Error('a wing has a thickness or a thickness ratio, not both');
  if (p.thickness === undefined && p.thicknessRatio === undefined) throw new Error('a wing needs a thickness (metres) or a thickness ratio (share of the chord)');
  if (p.thickness !== undefined) requirePositive('a wing thickness', p.thickness);
  if (p.thicknessRatio !== undefined) {
    requirePositive('a wing thickness ratio', p.thicknessRatio);
    if (p.thicknessRatio > 0.5) throw new Error(`a wing thickness ratio is a share of the chord, at most 0.5, not ${p.thicknessRatio}`);
  }
  if (!(p.taper > 0 && p.taper <= 1)) throw new Error(`a wing taper must be above 0 and at most 1, not ${p.taper}`);
  wholeAtLeast('the number of wing bays', p.bays, 1);
  const sparArea = p.sparArea ?? WING_SPAR_AREA;
  const skinArea = p.skinArea ?? WING_SKIN_AREA;
  requirePositive('a wing spar area', sparArea);
  requirePositive('a wing skin area', skinArea);
  const ribArea = p.ribArea ?? skinArea;
  requirePositive('a wing rib area', ribArea);
  const nodeRadius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a wing node radius', nodeRadius);

  // Control groups, from the tip inwards.
  const groups: { kind: (typeof WING_CONTROLS)[number]; bays: number; tau: number }[] = [];
  const sets: [number | undefined, number | undefined, number | undefined][] = [
    [p.control, p.controlBays, p.controlTau],
    [p.control2, p.controlBays2, p.controlTau2],
    [p.control3, p.controlBays3, p.controlTau3],
  ];
  let used = 0;
  for (const [code, count, tauIn] of sets) {
    const control = code ?? 0;
    if (!Number.isInteger(control) || control < 0 || control > 4) throw new Error(`a wing control is 0 (none), 1 (aileron), 2 (elevator), 3 (rudder) or 4 (flap), not ${control}`);
    const controlBays = count ?? 1;
    wholeAtLeast('the number of wing control bays', controlBays, 1);
    if (controlBays > p.bays) throw new Error(`a wing cannot have ${controlBays} control bays out of ${p.bays}`);
    const tau = tauIn ?? 0.5;
    if (!(tau > 0 && tau <= 1)) throw new Error(`a wing control effectiveness must be above 0 and at most 1, not ${tau}`);
    if (control === 0) continue;
    used += controlBays;
    if (used > p.bays) throw new Error(`a wing's control groups need ${used} bays out of ${p.bays}`);
    groups.push({ kind: WING_CONTROLS[control - 1]!, bays: controlBays, tau });
  }

  const sweep = p.sweep ?? 0;
  const dihedral = p.dihedral ?? 0;
  const incidence = p.incidence ?? 0;
  if (!(sweep >= -60 && sweep <= 60)) throw new Error(`a wing sweep is -60 to 60 degrees, not ${sweep}`);
  if (!(dihedral >= -30 && dihedral <= 30)) throw new Error(`a wing dihedral is -30 to 30 degrees, not ${dihedral}`);
  if (!(incidence >= -20 && incidence <= 20)) throw new Error(`a wing incidence is -20 to 20 degrees, not ${incidence}`);
  const adapter = p.mountThickness !== undefined;
  if (p.mountThickness !== undefined) requirePositive('a wing mount thickness', p.mountThickness);
  if (!adapter && (p.adapterLength !== undefined || p.adapterArea !== undefined)) throw new Error('an adapter length or area needs a mount thickness');
  if (!adapter && (dihedral !== 0 || incidence !== 0)) throw new Error('a wing with dihedral or incidence needs a root adapter (a mount thickness): its root rib is tilted off the wall');
  const adapterLength = p.adapterLength ?? WING_ADAPTER_LENGTH_SHARE * p.chord;
  const adapterArea = p.adapterArea ?? WING_ADAPTER_AREA_FACTOR * sparArea;
  requirePositive('a wing adapter length', adapterLength);
  requirePositive('a wing adapter area', adapterArea);

  const mirror = p.mirror ?? 0;
  if (mirror !== 0 && mirror !== 1) throw new Error(`a wing mirror is 0 (right-hand) or 1 (left-hand), not ${mirror}`);
  const sx = mirror === 1 ? -1 : 1;
  const bays = p.bays;
  const a = adapter ? 1 : 0;
  const ribs = bays + a;
  const part = emptyPart('wing');
  const chordAt = (k: number): number => p.chord * (1 - ((1 - p.taper) * k) / bays);
  /** Half the thickness of wing rib `k` (0 is the true root rib). */
  const halfAt = (k: number): number => (p.thicknessRatio === undefined ? p.thickness! / 2 : (p.thicknessRatio * chordAt(k)) / 2);
  const segmentOf = (r: number): number => Math.max(0, r - 1 - a);
  for (let b = 0; b < bays; b++) part.segments.push({ neverLive: false, neverSleep: true });
  const turn = sinCosDeg(sweep);
  const tanSweep = turn.sin / turn.cos;
  const inc = sinCosDeg(incidence);
  const dih = sinCosDeg(dihedral);
  const halves: number[] = [];
  for (let r = 0; r <= ribs; r++) {
    const mount = adapter && r === 0;
    const k = r - a;
    const c = chordAt(mount ? 0 : k);
    const half = mount ? p.mountThickness! / 2 : halfAt(k);
    halves.push(half);
    const station = mount ? 0 : adapter ? adapterLength + (k * p.span) / bays : (k * p.span) / bays;
    const lead = 0 - station * tanSweep;
    const segment = segmentOf(r);
    const at = (y: number, z: number): void => {
      let x = station;
      let yy = y;
      let zz = z;
      if (!mount) {
        // Incidence about the x axis through the root's leading edge, then dihedral about the z axis.
        yy = y * inc.cos + z * inc.sin;
        zz = z * inc.cos - y * inc.sin;
        x = station * dih.cos - yy * dih.sin;
        yy = station * dih.sin + yy * dih.cos;
      }
      part.nodes.push({ x: x === 0 ? 0 : sx * x, y: yy, z: zz, mass: 0, radius: nodeRadius, segment, surface: false });
    };
    at(half, lead);
    at(half, lead - c);
    at(-half, lead - c);
    at(-half, lead);
  }
  const beam = (i: number, j: number, ring: boolean, area: number): void => {
    part.beams.push({ a: i, b: j, material: p.material, area, zeta: ZETA_STRUCTURE, ring, surface: false });
  };
  for (let r = 0; r <= ribs; r++) for (const [i, j] of ringBracing(4)) beam(4 * r + i, 4 * r + j, true, ribArea);
  // A spar joins a corner to the same corner of the next rib, so its two numbers differ by 4.
  for (let j = 0; j < ribs; j++) {
    const stiff = adapter && j === 0;
    addWall(part, 4, 4 * j, 4 * (j + 1), (i, k) => beam(i, k, false, stiff ? adapterArea : (k - i) % 4 === 0 ? sparArea : skinArea), null, segmentOf(j + 1));
  }
  // The skin: the wall quads of every bay, and the tip rib (the root rib is the joint, not skin).
  for (let j = 0; j < ribs; j++) for (let e = 0; e < 4; e++) part.quads.push([4 * j + e, 4 * j + ((e + 1) % 4), 4 * (j + 1) + ((e + 1) % 4), 4 * (j + 1) + e]);
  part.quads.push([4 * ribs, 4 * ribs + 1, 4 * ribs + 2, 4 * ribs + 3]);
  markSurface(part);
  if (p.nodeRadius === undefined) fitSurfaceRadius(part);
  for (let k = 1; k < bays; k++) {
    // The seam between segments k − 1 and k is crossed by the bay from rib k + a to rib k + a + 1.
    const mid = (halves[k + a]! + halves[k + a + 1]!) / 2;
    part.seams.push({ segmentA: k - 1, segmentB: k, area: 4 * sparArea, bending: 4 * sparArea * (mid * mid) });
  }

  // Air: one strip per wing bay.
  const planform = (p.span * (p.chord + p.chord * p.taper)) / 2;
  const aspect = (2 * p.span * p.span) / planform;
  const bayLength = p.span / bays;
  for (let b = 0; b < bays; b++) {
    const area = (bayLength * (chordAt(b) + chordAt(b + 1))) / 2;
    let group: (typeof groups)[number] | undefined;
    let from = bays;
    for (const g of groups) {
      from -= g.bays;
      if (b >= from && b < from + g.bays) group = g;
    }
    const inner = 4 * (b + a);
    const outer = 4 * (b + a + 1);
    const e: Part['aero'][number] = {
      segment: b,
      kind: AERO_STRIP,
      coef: [area, aspect, WING_CD0, group === undefined ? 0 : group.tau, 2 * SKIN_FRICTION],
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
    if (group !== undefined) e.control = group.kind;
    part.aero.push(e);
  }

  // The root ring: rib 0, outward along −x. Its radius is a corner's distance from the centre.
  const rootChord = chordAt(0);
  const out: V3 = [-sx, 0, 0];
  part.rings.push({ id: 'root', nodes: [0, 1, 2, 3], centre: [0, 0, -rootChord / 2], axis: out, radius: Math.sqrt((rootChord / 2) * (rootChord / 2) + halves[0]! * halves[0]!) });
  // Two mount patches on rib 0, for a wing that stands on the side of a fuselage (the whole rib is the patch, so the
  // fuselage's wall quad must be as wide as the rib is thick and as long as its root chord; with a root adapter the rib
  // is `mountThickness` thick, whatever the wing's own thickness):
  // `mount` is used when this wing is the child (its outward points into the wing, as a leg's does), `carry`
  // when it is the parent (its outward points away from the wing, at the part that stands on the root).
  const into: [number, number, number, number] = mirror === 1 ? [0, 3, 1, 2] : [3, 0, 2, 1];
  const away: [number, number, number, number] = mirror === 1 ? [3, 0, 2, 1] : [0, 3, 1, 2];
  part.patches.push({ id: 'mount', nodes: into }, { id: 'carry', nodes: away });
  const tip = part.nodes.slice(4 * ribs, 4 * ribs + 4);
  const tipChord = chordAt(bays);
  const tipHalf = halves[ribs]!;
  const centre = (ns: typeof tip): V3 => [(ns[0]!.x + ns[1]!.x + ns[2]!.x + ns[3]!.x) / 4, (ns[0]!.y + ns[1]!.y + ns[2]!.y + ns[3]!.y) / 4, (ns[0]!.z + ns[1]!.z + ns[2]!.z + ns[3]!.z) / 4];
  part.capsule = {
    a: [0, 0, -rootChord / 2],
    b: centre(tip),
    radius: Math.sqrt((tipChord / 2) * (tipChord / 2) + tipHalf * tipHalf),
  };
  if (adapter) part.capsule.radius = Math.max(part.capsule.radius, Math.sqrt((rootChord / 2) * (rootChord / 2) + halves[0]! * halves[0]!));
  distributeMass(part, p.mass ?? null);
  const rate = aeroRate(part);
  if (!(rate <= AERO_RATE_BUDGET)) {
    throw new Error(`this wing's aero rate is ${rate} at ${AERO_DESIGN_SPEED} m/s (air ${AIR_RHO0} kg/m³), over the budget of ${AERO_RATE_BUDGET}: its nodes are too light for its area; give it more mass or fewer, shorter bays`);
  }
  return part;
}
