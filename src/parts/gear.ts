/**
 * Purpose: the parts of a hinged, sprung leg or aircraft gear (plan 014, phase 14.5): a bracket that
 * welds to a wall and carries a hinge pin pair, a strut hinged on it (optionally with a crush bay),
 * and, slid on the strut's shock axle, a foot with a pad or a carriage with two wheel hubs.
 * Value: the old leg is one welded lattice. These are four small parts, joined by a hinge (the
 * deploy and retract swing, which the core can lock) and a slider (the shock), so a craft file builds
 * a compact leg, a folded long leg or a wheeled gear from the same pieces and the host works them
 * with actions.
 *
 * Frames. The bracket's mount patch is in the plane x = 0 with +x outward, +y along the wall's
 * axis (up on a tank) and +z the tangent, as for the old leg. Its hinge pins run along z at
 * x = `offset`, and the strut built on them points down and out, along (lean, -sqrt(1 - lean^2)),
 * the deployed pose. The strut's own frame has its axis along +x, its hinge pins along z and its
 * section across y and z. The hinge's angle is zero in the built pose (deployed); turning the strut
 * by the stow angle (pi less asin(lean)) about z folds it up along the wall. The foot and the
 * carriage are written in the strut's frame, on its shock axle, so a slide of zero is the built pose.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`).
 */

import { member, MATERIALS, type MaterialId } from './material.ts';
import { dragStation } from './aero.ts';
import { SEAM_RELEASE_SHARE, ZETA_STRUCTURE, emptyPart, type BeamOverride, type BreakGroup, type Part, type PartBeam } from './part.ts';
import { DEFAULT_NODE_RADIUS, distributeMass, requirePositive, ringBracing } from './shared.ts';

/** The square section's corners as (first, second) signs, going round. */
const CORNER: readonly (readonly [number, number])[] = [
  [-1, -1],
  [-1, 1],
  [1, 1],
  [1, -1],
];

/** The crush bay's elastic strain along its axis when it yields (as in the old leg). */
const CRUSH_YIELD_STRAIN = 0.02;
/** Share of the crush force carried by the four longerons; the eight diagonals carry the rest. */
const CRUSH_LONGERON_SHARE = 0.75;
/** The crush bay is this many strokes long: its members break at a strain of 1 over this. */
const CRUSH_PER_STROKE = 5;
/** The bay lets go once only this many members are left. */
const CRUSH_RELEASE_LIVE = 2;

export interface LegBracketParams {
  /** Patch width along the wall's tangent (z) and height along its axis (y), in metres: the wall quad's own. */
  mountWidth: number;
  mountHeight: number;
  /** How far outward of the patch the hinge pins sit, in metres. */
  offset: number;
  /** Sine of the deployed strut's angle from straight down (0 up to, not including, 1): the reference lies along it. */
  lean: number;
  /** Distance between the two hinge pins along z in metres (default: the mount width). */
  hingeWidth?: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  nodeRadius?: number;
  /** Drag area in square metres (C_D times frontal area): declares one station of that drag instead of the bounding-cylinder fallback (Plan 017, 17.1). */
  dragArea?: number;
  /**
   * 1 mirrors the lean along the wall's axis: the deployed strut points down and out along
   * (lean, +sqrt(1 - lean^2)) instead of minus, so it rakes the other way and folds the other way
   * (Plan 017, 17.1: a nose-high stance adds its pitch to a leg's rake). Default 0.
   */
  mirror?: number;
}

/**
 * The bracket. Nodes: the patch corners 0 to 3 (low-low, low-high, high-high, high-low; first sign
 * along y, second along z), the hinge pins 4 (z low) and 5 (z high) at x = `offset`, and the
 * reference 6 on the deployed strut's side of the pins. Ports: the patch `mount` and the hinge
 * `hinge` (pin 4 to pin 5, the reference 6 along the deployed strut).
 */
export function legBracket(p: LegBracketParams): Part {
  requirePositive('a leg bracket mount width', p.mountWidth);
  requirePositive('a leg bracket mount height', p.mountHeight);
  requirePositive('a leg bracket offset', p.offset);
  if (!(p.lean >= 0 && p.lean < 1)) throw new Error(`a leg bracket lean is 0 up to (not including) 1, not ${p.lean}`);
  requirePositive('a leg bracket member area', p.memberArea);
  requirePositive('a leg bracket mass', p.mass);
  const m = p.mirror ?? 0;
  if (m !== 0 && m !== 1) throw new Error(`a leg bracket mirror is 0 or 1, not ${p.mirror}`);
  const pw = p.hingeWidth ?? p.mountWidth;
  requirePositive('a leg bracket hinge width', pw);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a leg bracket node radius', radius);
  const part = emptyPart('legbracket');
  part.segments.push({ neverLive: true });
  const node = (x: number, y: number, z: number, surface: boolean): void => {
    part.nodes.push({ x, y, z, mass: 0, radius, segment: 0, surface });
  };
  for (const [first, second] of CORNER) node(0, first * (p.mountHeight / 2), second * (p.mountWidth / 2), false);
  node(p.offset, 0, -pw / 2, false);
  node(p.offset, 0, pw / 2, false);
  node(p.offset + (p.mountHeight / 2) * p.lean, (m === 1 ? 1 : -1) * (p.mountHeight / 2) * Math.sqrt(1 - p.lean * p.lean), 0, false);
  const beam = (a: number, b: number, ring = false): void => {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring, surface: false });
  };
  for (const [a, b] of ringBracing(4)) beam(a, b, true);
  for (let k = 0; k < 4; k++) {
    beam(4, k);
    beam(5, k);
  }
  beam(4, 5);
  beam(6, 4);
  beam(6, 5);
  beam(6, 0);
  beam(6, 1);
  part.patches.push({ id: 'mount', nodes: [0, 1, 3, 2] });
  part.axles = [{ id: 'hinge', a: 4, b: 5, ref: 6 }];
  distributeMass(part, p.mass);
  if (p.dragArea !== undefined) part.aero.push(dragStation(part, 0, p.dragArea));
  return part;
}

export interface LegStrutParams {
  /** Distance between the hinge pins in metres: the bracket's hinge width. */
  hingeWidth: number;
  /** Side of the strut's square section in metres. */
  width: number;
  /** Where the shaft starts and where the shock axle starts, along the strut, in metres. */
  start: number;
  end: number;
  /** Length of the shock axle in metres: the slider's travel plus the foot's overlap. */
  shock: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  /** A crush bay in the shaft (a force along the strut in newtons at which it gives way), or 0 for none. */
  crushForce?: number;
  /** How far the crush bay shortens before it lets go, in metres (needed with a crush force). */
  crushStroke?: number;
  nodeRadius?: number;
  /** Drag area in square metres (C_D times frontal area): declares one station of that drag instead of the bounding-cylinder fallback (Plan 017, 17.1). */
  dragArea?: number;
}

/**
 * The strut. Nodes: the hinge pins 0 and 1, the reference 2 on the axis at `start`, then stations
 * of four corners (3 to 6 at `start`, then, with a crush bay, two more stations, then the shock
 * station), the shock axle's start on the axis at `end` and its end `shock` further. Ports: `hinge`
 * (pins 0 to 1, reference 2) and `shock` (the axle, the first corner of the shock station as its
 * reference). With a crush bay the strut is live and its bay gives way at the crush force;
 * without, it is one never-live rigid body.
 */
export function legStrut(p: LegStrutParams): Part {
  requirePositive('a leg strut hinge width', p.hingeWidth);
  requirePositive('a leg strut width', p.width);
  requirePositive('a leg strut start', p.start);
  requirePositive('a leg strut member area', p.memberArea);
  requirePositive('a leg strut mass', p.mass);
  requirePositive('a leg strut shock length', p.shock);
  if (!(p.end > p.start)) throw new Error(`a leg strut's shock axle starts at ${p.end} m, which is not past the shaft's start ${p.start} m`);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a leg strut node radius', radius);
  const crush = (p.crushForce ?? 0) > 0;
  if (crush) {
    requirePositive('a leg strut crush stroke', p.crushStroke ?? 0);
  }
  const crushLength = crush ? CRUSH_PER_STROKE * p.crushStroke! : 0;
  const shaft = p.end - p.start;
  if (crush && !(shaft > 2 * crushLength)) throw new Error(`the crush bay would be ${crushLength} m of a ${shaft} m shaft; it must be less than half`);
  const part = emptyPart('legstrut');
  part.segments.push({ neverLive: !crush });
  const h = p.width / 2;
  const node = (x: number, y: number, z: number): void => {
    part.nodes.push({ x, y, z, mass: 0, radius, segment: 0, surface: false });
  };
  node(0, 0, -p.hingeWidth / 2);
  node(0, 0, p.hingeWidth / 2);
  node(p.start, 0, 0);
  // Stations along the shaft: the first, the crush bay's two ends, the shock station.
  const stations = crush ? [p.start, p.start + (shaft - crushLength) / 2, p.start + (shaft + crushLength) / 2, p.end] : [p.start, p.end];
  for (const x of stations) for (const [first, second] of CORNER) node(x, first * h, second * h);
  const aFirst = part.nodes.length;
  node(p.end, 0, 0);
  node(p.end + p.shock, 0, 0);
  const corner = (k: number, j: number): number => 3 + 4 * k + j;
  const push = (a: number, b: number, ring: boolean, override?: BeamOverride): void => {
    const beam: PartBeam = { a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring, surface: false };
    if (override !== undefined) beam.override = override;
    part.beams.push(beam);
  };
  push(0, 1, false);
  for (let j = 0; j < 4; j++) {
    push(0, corner(0, j), false);
    push(1, corner(0, j), false);
    push(2, corner(0, j), false);
  }
  push(0, 2, false);
  push(1, 2, false);
  for (let k = 0; k < stations.length; k++) for (const [a, b] of ringBracing(4)) push(corner(k, a), corner(k, b), true);
  const groups: BreakGroup[] = [];
  for (let k = 0; k + 1 < stations.length; k++) {
    const isCrush = crush && k === 1;
    const from = part.beams.length;
    const span = stations[k + 1]! - stations[k]!;
    for (let j = 0; j < 4; j++) {
      const j2 = (j + 1) % 4;
      const pairs: [number, number, number][] = [
        [corner(k, j), corner(k + 1, j), 0],
        [corner(k, j), corner(k + 1, j2), 1],
        [corner(k, j2), corner(k + 1, j), 1],
      ];
      for (const [a, b, kind] of pairs) {
        if (!isCrush) {
          push(a, b, false);
          continue;
        }
        // A member's share of the crush force along the axis is fixed; its own yield force is that share over its cosine.
        const lateral = kind === 0 ? 0 : p.width;
        const ell = Math.sqrt(span * span + lateral * lateral);
        const cos = span / ell;
        const r = (span * span) / (ell * ell);
        const share = kind === 0 ? CRUSH_LONGERON_SHARE / 4 : (1 - CRUSH_LONGERON_SHARE) / 8;
        const yieldForce = (p.crushForce! * share) / cos;
        const yieldStrain = r * CRUSH_YIELD_STRAIN;
        push(a, b, false, { ea: yieldForce / yieldStrain, yieldStrain, breakStrain: (r * p.crushStroke!) / span });
      }
    }
    if (isCrush) groups.push({ beams: Array.from({ length: part.beams.length - from }, (_, i) => from + i), share: (12 - CRUSH_RELEASE_LIVE) / 12 });
  }
  if (crush) {
    // The rest of the strut is ordinary members that let go together with the seam (as the old leg's bays).
    const crushBeams = new Set(groups[0]!.beams);
    const rest = part.beams.map((_, i) => i).filter((i) => !crushBeams.has(i));
    groups.push({ beams: rest, share: SEAM_RELEASE_SHARE });
    part.breakGroups = groups;
  }
  const last = stations.length - 1;
  for (let j = 0; j < 4; j++) {
    push(corner(last, j), aFirst, false);
    push(corner(last, j), aFirst + 1, false);
  }
  push(aFirst, aFirst + 1, false);
  part.axles = [
    { id: 'hinge', a: 0, b: 1, ref: 2 },
    { id: 'shock', a: aFirst, b: aFirst + 1, ref: corner(last, 0) },
  ];
  distributeMass(part, p.mass);
  if (p.dragArea !== undefined) part.aero.push(dragStation(part, 0, p.dragArea));
  return part;
}

/** What a foot or carriage shares: the strut's geometry it slides on (its frame), the same numbers as the strut's. */
interface OnShock {
  /** Where the shock axle starts along the strut and its length, in metres. */
  end: number;
  shock: number;
  /** The strut's section side, whose half gives the reference's offset. */
  width: number;
}

export interface LegFootParams extends OnShock {
  /** How far past the shock axle's end the pad's centre is along the strut, in metres. */
  reach: number;
  /** Side of the square pad in metres. */
  pad: number;
  /** Sine of the strut's angle from straight down once deployed (as the bracket's `lean`), so the pad lies flat. */
  lean: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  nodeRadius?: number;
}

/**
 * A foot in the strut's frame. Nodes: the shock axle's start 0 and end 1, the reference 2 (the
 * strut's first shock-station corner), and the pad's four corners 3 to 6, flat when the strut
 * stands `asin(lean)` from straight down. Port: `shock`. One never-live segment.
 */
export function legFoot(p: LegFootParams): Part {
  requirePositive('a leg foot reach', p.reach);
  requirePositive('a leg foot pad', p.pad);
  requirePositive('a leg foot member area', p.memberArea);
  requirePositive('a leg foot mass', p.mass);
  if (!(p.lean >= 0 && p.lean < 1)) throw new Error(`a leg foot lean is 0 up to (not including) 1, not ${p.lean}`);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a leg foot node radius', radius);
  const part = shockBase('legfoot', p, radius);
  // The horizontal outward once deployed, in the strut's frame: along the strut by lean, across it by the cosine.
  const sinT = p.lean;
  const cosT = Math.sqrt(1 - p.lean * p.lean);
  const half = p.pad / 2;
  const tip = p.end + p.shock + p.reach;
  for (const [first, second] of CORNER) part.nodes.push({ x: tip + first * half * sinT, y: first * half * cosT, z: second * half, mass: 0, radius, segment: 0, surface: true });
  const beam = (a: number, b: number): void => {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  };
  for (let k = 0; k < 4; k++) {
    beam(3 + k, 1);
    beam(3 + k, 0);
  }
  for (const [a, b] of ringBracing(4)) beam(3 + a, 3 + b);
  distributeMass(part, p.mass);
  return part;
}

export interface LegCarriageParams extends OnShock {
  /** How far past the shock axle's end the wheel axle is along the strut, in metres. */
  reach: number;
  /** Distance between the two wheels' inboard hub nodes in metres, and the length of each hub's stub. */
  track: number;
  stub: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  nodeRadius?: number;
  /** Drag area in square metres (C_D times frontal area): declares one station of that drag instead of the bounding-cylinder fallback (Plan 017, 17.1). */
  dragArea?: number;
}

/**
 * A carriage in the strut's frame: the shock axle (nodes 0 and 1, reference 2) and a wheel axle
 * across the strut's end, `reach` past it. Nodes 3 and 4 are the centre and its stub on the low-z
 * side's inboard and outboard hubs, 5 and 6 the high side's, and 7 the bar's centre. Ports: `shock`,
 * `hubL` (the low-z wheel: node 3 to 4) and `hubR` (node 5 to 6), each with the bar's centre as its
 * reference. One never-live segment.
 */
export function legCarriage(p: LegCarriageParams): Part {
  requirePositive('a leg carriage reach', p.reach);
  requirePositive('a leg carriage track', p.track);
  requirePositive('a leg carriage stub', p.stub);
  requirePositive('a leg carriage member area', p.memberArea);
  requirePositive('a leg carriage mass', p.mass);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a leg carriage node radius', radius);
  const part = shockBase('legcarriage', p, radius);
  const x = p.end + p.shock + p.reach;
  const t = p.track / 2;
  const node = (z: number): void => {
    part.nodes.push({ x, y: 0, z, mass: 0, radius, segment: 0, surface: false });
  };
  node(-t);
  node(-t - p.stub);
  node(t);
  node(t + p.stub);
  node(0);
  // The hubs' reference: off the wheel axle (the bar's centre is on it), so each hub has a direction to turn from.
  part.nodes.push({ x, y: p.width / 2, z: 0, mass: 0, radius, segment: 0, surface: false });
  const beam = (a: number, b: number): void => {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  };
  beam(1, 7);
  beam(3, 7);
  beam(5, 7);
  beam(3, 4);
  beam(5, 6);
  beam(0, 7);
  beam(7, 8);
  beam(3, 8);
  beam(5, 8);
  part.axles = [
    ...(part.axles ?? []),
    { id: 'hubL', a: 3, b: 4, ref: 8 },
    { id: 'hubR', a: 5, b: 6, ref: 8 },
  ];
  distributeMass(part, p.mass);
  if (p.dragArea !== undefined) part.aero.push(dragStation(part, 0, p.dragArea));
  return part;
}

/** Nodes 0 to 2 and the `shock` port shared by the foot and the carriage. */
function shockBase(type: string, p: OnShock & { material: MaterialId; memberArea: number }, radius: number): Part {
  requirePositive('a leg shock axle length', p.shock);
  requirePositive('a leg strut width', p.width);
  const part = emptyPart(type);
  part.segments.push({ neverLive: true });
  const h = p.width / 2;
  part.nodes.push({ x: p.end, y: 0, z: 0, mass: 0, radius, segment: 0, surface: false });
  part.nodes.push({ x: p.end + p.shock, y: 0, z: 0, mass: 0, radius, segment: 0, surface: false });
  part.nodes.push({ x: p.end, y: -h, z: -h, mass: 0, radius, segment: 0, surface: false });
  part.beams.push({ a: 0, b: 1, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  part.beams.push({ a: 0, b: 2, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  part.beams.push({ a: 1, b: 2, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  part.axles = [{ id: 'shock', a: 0, b: 1, ref: 2 }];
  return part;
}
