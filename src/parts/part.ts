/**
 * Purpose: what a part is (nodes, beams, panels, rings, seams, segments, thrusters), how it becomes
 * commands for the core, its mass, and a budget check that says how many substeps the core will
 * pick for it and how uneven its node masses are.
 * Value: every generator (truss, tank, leg, engine, pod) fills this one shape, the assembler welds
 * these shapes, and the craft file saves them; the budget check lets a generator be tested for
 * "fits the substep budget" without a core, and the same sum is checked against the core in tests.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths here (generator rule: the same inputs give the
 * same bits on every engine). Beam numbers come from one resolver, `resolveBeam`, used by both
 * `compilePart` and `partBudget`, so the substep count reported here is the one the core computes
 * from the commands.
 */

import { STEP_SECONDS } from '../design.ts';
import type { CommandBatch } from '../commands.ts';
import type { SkinCell } from '../skin.ts';
import { AERO_DESIGN_SPEED, AERO_RATE_BUDGET, aeroRate, waterDragRate } from './aero.ts';
import { dampingFor, member, type MaterialId } from './material.ts';
import { PROBE_DIAMETER, largestOpening } from './gap.ts';
import { BUOYANCY_RATE_BUDGET, buoyancyRate, type Compartment, type HullTri } from './hull.ts';

/** Damping ratio for ordinary structure (ER 004: the spec's minimum damping on every beam). */
export const ZETA_STRUCTURE = 0.05;
/**
 * Structural damping rate (1/s) the assembler sends for every craft node (plan 013, phase 13.5):
 * each beam-connected piece's motion relative to its own rigid motion decays as `e^(−α t / 2)`, so a
 * slow mode falls to 5% in 3 s whatever its frequency. Overall motion and spin are untouched.
 */
export const STRUCT_DAMP_DEFAULT = 2.0;
/** Damping ratio for the sprung bay of a leg (ER 004: no bounce). */
export const ZETA_SPRUNG = 0.6;

/** The core's substep rule, `core/src/solver.rs`: the smallest `n` in `MIN..=MAX` with `ω_max · h ≤ C`. */
export const SUBSTEP_MIN = 4;
export const SUBSTEP_MAX = 32;
export const SUBSTEP_C = 1.0;

/** ER 004's budget: a default part, and the hopper, step at no more than this many substeps. */
export const SUBSTEP_BUDGET = 24;
/** ER 004's budget: heaviest to lightest node across a craft. */
export const NODE_MASS_RATIO_BUDGET = 10;

export type V3 = readonly [number, number, number];

export interface PartNode {
  x: number;
  y: number;
  z: number;
  /** Mass in kilograms, members' share plus contents. Always positive: a part has no pinned nodes. */
  mass: number;
  /** Collision radius in metres. */
  radius: number;
  /** Index into `Part.segments`. */
  segment: number;
  /** True for a node of the part's outer skin: it collides with other craft (plan 008, phase 8.3). Interior nodes never do. */
  surface: boolean;
}

/** A member's numbers, replaced where a beam is not simply "this material at this area" (leg bays). */
export interface BeamOverride {
  /** Axial stiffness in newtons, replacing `s · E · A` (a soft sprung bay). */
  ea?: number;
  yieldStrain?: number;
  breakStrain?: number;
}

export interface PartBeam {
  a: number;
  b: number;
  material: MaterialId;
  /** Cross-section area in square metres. */
  area: number;
  /** Damping ratio ζ; the core's damping comes from it, the beam's stiffness and its end masses. */
  zeta: number;
  /** True for a ring's own perimeter and chords: the assembler drops the child's, keeps the parent's. */
  ring: boolean;
  /** True for a member on the part's outer skin: it collides with other craft as a capsule (phase 8.3). */
  surface: boolean;
  override?: BeamOverride;
}

/** A ring a part can be joined at: its nodes in order round the axis, its centre and its outward axis. */
export interface AttachmentRing {
  id: string;
  nodes: readonly number[];
  centre: V3;
  /** Unit vector pointing out of the part through the ring. */
  axis: V3;
  radius: number;
}

/** A mount patch: two adjacent nodes on each of two adjacent rings, where a leg is welded on. */
export interface MountPatch {
  id: string;
  /** Four nodes: two on one ring, then the two beside them on the next ring. */
  nodes: readonly [number, number, number, number];
}

/**
 * The cut between two segments of one part, with the section properties milestone 5 will need:
 * axial area `Σ A` of the members crossing the cut, and bending stiffness `Σ A · d²` with `d` each
 * member's distance from the cut's centroid.
 */
export interface Seam {
  segmentA: number;
  segmentB: number;
  area: number;
  bending: number;
}

export interface Segment {
  /** True for segments that must never be simulated as live lattices once rigid bodies exist (engine, pod). */
  neverLive: boolean;
  /** True for a segment that must never be put to sleep (a wing bay: the air keeps it moving). Absent means false. */
  neverSleep?: boolean;
}

/** One coarse collision capsule, in the part's own frame; the assembler places it and sends it as a shape on two craft nodes (phase 8.3). */
export interface Capsule {
  a: V3;
  b: V3;
  radius: number;
}

/** An engine's thrust: `tail` and `head` are node indices, the push acts along tail to head. */
export interface PartThruster {
  tail: number;
  head: number;
  /** Maximum thrust in newtons. */
  maxThrust: number;
}

/**
 * A body station a part declares (plan 006): where the air acts and how much, in the part's own
 * node numbers. `coef` is the core's `[A_front, C_A, A_base, A_plan, C_base]`; `nodes` carry the
 * weights the force is shared by; `frame` is `[tail, nose]`, or `[tail, nose, tail2, nose2]` for a
 * tapered body whose two wall lines' sideways parts cancel. `segment` is the part segment the
 * station belongs to (so a segment can be checked for having one).
 */
export interface AeroElement {
  segment: number;
  coef: [number, number, number, number, number];
  nodes: { node: number; weight: number }[];
  frame: number[];
  /** Element kind in the core (`AERO_STATION` when absent). A strip's `coef` is `[S, A, C_D0, tau, C_f]`. */
  kind?: number;
  /** Set on a strip that is a control surface: its deflection is the control's input. */
  control?: 'aileron' | 'elevator' | 'rudder' | 'flap';
}

export interface Part {
  /** Part type name, for example `tank`. */
  type: string;
  nodes: PartNode[];
  beams: PartBeam[];
  /** Skin panels, in the 3.8 shape: the tetrahedra of the lattice cell each panel binds to. */
  panels: SkinCell[];
  rings: AttachmentRing[];
  patches: MountPatch[];
  seams: Seam[];
  segments: Segment[];
  capsule: Capsule | null;
  thrusters: PartThruster[];
  /** Body stations the part declares; a segment with none gets a fallback at compile time. */
  aero: AeroElement[];
  /** Hull triangles for the water (plan 007, phase 7.5), wound outward; none for a part with no hull. */
  hull: HullTri[];
  /** The compartments the hull triangles bound, each with its stated volume. */
  compartments: Compartment[];
  /** Faces of the skin of a part with no hull (planar, nodes in order round the quad): the gap rule checks them too (phase 8.3). */
  quads: SurfaceQuad[];
  /** Beams that fail together (plan 013, phase 13.5b): sent as core break groups. None when absent. */
  breakGroups?: BreakGroup[];
  /** The cut of a decoupler part (plan 021, phase 21.3): its members and push. None when absent. */
  decoupler?: PartDecoupler;
  /** Hinge ports (plan 014, phase 14.0): where another part may be hinged on, not welded. None when absent. */
  axles?: AxlePort[];
  /**
   * Convex skins of a part made solid (plan 031, phase 31.7; `makeSolid`): the nodes whose hull
   * stands for a segment against everything outside the craft. None when absent.
   */
  skins?: PartSkin[];
  /** Wheels (plan 014, phase 14.3): a hub node pair and a rolling radius; the core makes each meet the ground as a true circle. None when absent. */
  wheels?: WheelPort[];
}

/** The convex hull of `nodes`, riding never-live segment `segment`. */
export interface PartSkin {
  segment: number;
  nodes: number[];
}

/** A wheel (plan 014, phase 14.3): hub nodes `a` and `b` and the rolling radius, rim nodes included, in metres. */
export interface WheelPort {
  a: number;
  b: number;
  radius: number;
}

/**
 * A hinge port (plan 014, phase 14.0): an axle from node `a` to node `b` and a reference node `ref`
 * off the axle. A hinge join puts the child's `a` on the parent's `a` and its `b` on the parent's
 * `b` (the nodes stay apart, pinned by the core's hinge, not merged), so the joint's angle is zero
 * in the pose the file builds; `ref` fixes which way round the child is before its clock turns it.
 */
export interface AxlePort {
  id: string;
  a: number;
  b: number;
  ref: number;
}

/**
 * Beams that fail together (plan 013, phase 13.5b), by part beam index (craft beam index in a
 * craft). Once `share` of its live beams have broken, the core breaks the rest: beams carry only
 * stretch, so a part left on one or two nodes would otherwise swing free on a strand that nothing
 * loads enough to break. A beam is in at most one group.
 */
export interface BreakGroup {
  beams: number[];
  share: number;
}

/**
 * A decoupler's cut (plan 021, phase 21.3): part beam indices that the assembler makes one break
 * group of, and the push in newton-seconds each side gets when it fires.
 */
export interface PartDecoupler {
  beams: number[];
  impulse: number;
}

/**
 * The share of a seam's beams (the beams of a part touching the nodes it was welded on by) that,
 * once broken, lets the part go (13.5b). A half: in the hard pull the wing root had lost 9 of its
 * 12 beams when it was left hanging on the other three (ER 013).
 */
export const SEAM_RELEASE_SHARE = 0.5;

/** Four node indices round one face of a part's skin. */
export type SurfaceQuad = readonly [number, number, number, number];

/** A part with nothing in it, for a generator to fill. */
export function emptyPart(type: string): Part {
  return { type, nodes: [], beams: [], panels: [], rings: [], patches: [], seams: [], segments: [], capsule: null, thrusters: [], aero: [], hull: [], compartments: [], quads: [] };
}

/** Everything the core is told about one beam. */
export interface ResolvedBeam {
  rest: number;
  compliance: number;
  damping: number;
  yieldStrain: number;
  breakStrain: number;
  /** Axial stiffness used, in newtons. */
  ea: number;
}

/**
 * The beam's numbers, from its two end nodes and its member. Used by `compilePart` and by
 * `partBudget` alike. `sqrt` is exactly rounded everywhere; `Math.hypot` is not, so it is not used.
 */
export function resolveBeam(part: Part, beam: PartBeam): ResolvedBeam {
  const p = part.nodes[beam.a];
  const q = part.nodes[beam.b];
  if (p === undefined || q === undefined) throw new Error(`a ${part.type} beam joins nodes ${beam.a} and ${beam.b}, which do not both exist`);
  if (beam.a === beam.b) throw new Error(`a ${part.type} beam joins node ${beam.a} to itself`);
  const rest = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y) + (q.z - p.z) * (q.z - p.z));
  if (!(rest > 0)) throw new Error(`a ${part.type} beam between nodes ${beam.a} and ${beam.b} has no length`);
  const m = member(beam.material, beam.area);
  const o = beam.override;
  const ea = o?.ea ?? m.ea;
  if (!(ea > 0) || !Number.isFinite(ea)) throw new Error(`a ${part.type} beam's stiffness must be a positive number, not ${ea}`);
  return {
    rest,
    compliance: rest / ea,
    damping: dampingFor(ea, rest, p.mass, q.mass, beam.zeta),
    yieldStrain: o?.yieldStrain ?? m.yieldStrain,
    breakStrain: o?.breakStrain ?? m.breakStrain,
    ea,
  };
}

/**
 * Appends the part to `batch`: its nodes in order (so node `i` of the part is node `i` of an empty
 * world), then its beams in order, then its thrusters in order.
 */
export function compilePart(batch: CommandBatch, part: Part): void {
  for (const [i, n] of part.nodes.entries()) {
    if (!(n.mass > 0) || !Number.isFinite(n.mass)) throw new Error(`a ${part.type} node ${i} has mass ${n.mass}; a part's nodes all have positive mass`);
    batch.addNode(n.x, n.y, n.z, 1 / n.mass, n.radius);
  }
  for (const b of part.beams) {
    const r = resolveBeam(part, b);
    batch.addBeam(b.a, b.b, { rest: r.rest, compliance: r.compliance, damping: r.damping, yieldStrain: r.yieldStrain, breakStrain: r.breakStrain });
  }
  // Thrusters last, so the nodes and beams keep their indices; thruster `i` of the part is
  // thruster `i` of an empty world, throttle zero until a command sets it.
  for (const t of part.thrusters) batch.addThruster(t.tail, t.head, t.maxThrust);
}

/** Total mass in kilograms: the node masses added in index order, so the same part always gives the same sum. */
export function partMass(part: Part): number {
  let total = 0;
  for (const n of part.nodes) total += n.mass;
  return total;
}

/**
 * The core's substep rule in TypeScript, from the largest `ω² = (w_a + w_b) / compliance` over the
 * beams. A beam between two pinned nodes (`w = 0`) asks for nothing; a compliance of zero asks for
 * the maximum. The same additions, divisions and comparisons, in the same order, as the core.
 */
export function substepCount(omega2Max: number): number {
  const omegaMax = Math.sqrt(omega2Max);
  let n = SUBSTEP_MIN;
  while (n < SUBSTEP_MAX && omegaMax * (STEP_SECONDS / n) > SUBSTEP_C) n++;
  return n;
}

export interface PartBudget {
  /** Substeps the core will pick for this part on its own. */
  substeps: number;
  /** The largest `ω` of any beam, in radians per second. */
  omegaMax: number;
  minNodeMass: number;
  maxNodeMass: number;
  /** Heaviest to lightest node; 1 for a part with one node mass, 0 for an empty part. */
  massRatio: number;
  /** The worst aero rate of any strip at the design speed (0 for a part with no strips); see `aeroRate`. */
  aeroRate: number;
  /** The worst `sqrt(k_b / m) · Δt` of any hull node (0 for a part with no hull); see `buoyancyRate`. */
  buoyancyRate: number;
  /** The worst water drag rate of any element at 15 m/s; reported, never refused (the core caps it); see `waterDragRate`. */
  waterDragRate: number;
  /** The widest opening in the surface net, a diameter in metres (0 with no faces); see `largestOpening`. */
  gapDiameter: number;
  withinBudget: boolean;
  /** One sentence for each budget the part misses; empty when `withinBudget`. */
  problems: string[];
}

/**
 * What the core will do with this part: the substep count its rule picks (the part as one island,
 * which a connected part is) and the ratio of its heaviest to its lightest node. Compare with
 * `SUBSTEP_BUDGET` and `NODE_MASS_RATIO_BUDGET`.
 */
export function partBudget(part: Part): PartBudget {
  let omega2Max = 0;
  let forceMax = false;
  for (const b of part.beams) {
    const p = part.nodes[b.a];
    const q = part.nodes[b.b];
    if (p === undefined || q === undefined) throw new Error(`a ${part.type} beam joins nodes ${b.a} and ${b.b}, which do not both exist`);
    const w = 1 / p.mass + 1 / q.mass;
    if (w === 0) continue;
    const c = resolveBeam(part, b).compliance;
    if (c === 0) {
      forceMax = true;
      continue;
    }
    const o2 = w / c;
    if (o2 > omega2Max) omega2Max = o2;
  }
  const substeps = forceMax ? SUBSTEP_MAX : substepCount(omega2Max);
  let minNodeMass = Infinity;
  let maxNodeMass = 0;
  for (const n of part.nodes) {
    if (n.mass < minNodeMass) minNodeMass = n.mass;
    if (n.mass > maxNodeMass) maxNodeMass = n.mass;
  }
  if (part.nodes.length === 0) minNodeMass = 0;
  const massRatio = part.nodes.length === 0 ? 0 : maxNodeMass / minNodeMass;
  const problems: string[] = [];
  if (substeps > SUBSTEP_BUDGET) problems.push(`the core would use ${substeps} substeps, over the budget of ${SUBSTEP_BUDGET}`);
  if (massRatio > NODE_MASS_RATIO_BUDGET) problems.push(`the heaviest node is ${massRatio} times the lightest, over the budget of ${NODE_MASS_RATIO_BUDGET}`);
  const rate = aeroRate(part);
  if (rate > AERO_RATE_BUDGET) problems.push(`the aero rate is ${rate} at ${AERO_DESIGN_SPEED} m/s, over the budget of ${AERO_RATE_BUDGET}`);
  const buoyancy = buoyancyRate(part);
  if (buoyancy > BUOYANCY_RATE_BUDGET) problems.push(`the buoyancy rate is ${buoyancy}, over the budget of ${BUOYANCY_RATE_BUDGET}`);
  const gap = largestOpening(part);
  if (!(gap < PROBE_DIAMETER)) problems.push(`the surface net has an opening ${gap} m wide, not under the probe diameter ${PROBE_DIAMETER} m`);
  return {
    substeps,
    omegaMax: Math.sqrt(omega2Max),
    minNodeMass,
    maxNodeMass,
    massRatio,
    aeroRate: rate,
    buoyancyRate: buoyancy,
    waterDragRate: waterDragRate(part),
    gapDiameter: gap,
    withinBudget: problems.length === 0,
    problems,
  };
}
