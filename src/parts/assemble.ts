/**
 * Purpose: the assembler. It welds parts into one craft: a child's attachment ring (or mount patch)
 * is placed against a parent's, turned by a whole number of ring steps (the "clock", a permutation of
 * the ring's nodes, no angles), and its nodes are merged into the parent's. The output is one craft
 * in the part shape (so it compiles to commands with `compilePart` and is checked with `partBudget`
 * like any part) plus the assembly tree: each part's parent, its join and the seam between them.
 * Value: the hopper, and every later craft, is a list of parts and joins; the craft file (4.5)
 * saves exactly that list, and the same list always gives the same bits.
 *
 * The weld, from Plan 004's "Settled" section:
 * - The child is moved rigidly (a rotation and a translation) so its ring faces the parent's: axes
 *   opposed, centres equal, child node `j` on parent node `j + clock` (or `clock − j` when the two
 *   rings are numbered in opposite senses about the shared axis). A mount patch is placed the other
 *   way round: the child's outward side is the patch's outward side, and its four nodes sit on the
 *   patch's four, in order (clock 0 only).
 * - Every merged pair must be within 1 mm of each other after the move; the merged node is put
 *   exactly where the parent has it. Rings must have the same node count and radius.
 * - Masses add; the merged node keeps the parent's segment; the child's ring beams between merged
 *   nodes are dropped (the parent's carry the ring); every other child beam that touches a merged
 *   node is a seam beam.
 * - Segments of every part are kept, in craft order. A join adds a seam between the parent's segment
 *   and the child's, with the section properties of its seam beams: `Σ A cos²θ` and `Σ A cos²θ d²`,
 *   where `θ` is the beam's angle to the join's axis and `d` the merged end's distance from the
 *   centroid of the merged nodes, so a longeron counts in full and a cross brace hardly at all.
 * - The total mass is exactly the parts' total: the last node takes the rounding, as in a part.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`); angles come from the same table as
 * the generators' rings. Nothing is changed in the parts given: the assembler works on copies, and a
 * refused assembly returns nothing at all (an `AssemblyError` with a code and a reason).
 */

import type { SkinCell, Tet } from '../skin.ts';
import {
  SUBSTEP_BUDGET,
  SUBSTEP_MAX,
  partBudget,
  partMass,
  type AeroElement,
  type AttachmentRing,
  type Capsule,
  type Part,
  type PartBeam,
  type PartBudget,
  type PartNode,
  type PartSkin,
  type PartThruster,
  type Seam,
  type Segment,
  type SurfaceQuad,
  type V3,
} from './part.ts';
import { NO_SEGMENT, SEG_NEVER_LIVE, SEG_NEVER_SLEEP, SELF_ON, type CommandBatch } from '../commands.ts';
import { compileAero } from './aero.ts';
import { compileHull, hullProblems, type Compartment, type HullTri } from './hull.ts';
import { compilePart, resolveBeam, SEAM_RELEASE_SHARE, STRUCT_DAMP_DEFAULT, substepCount, type BreakGroup } from './part.ts';
import { markSurface, unitCosSin } from './shared.ts';
import { JOINT_MODES, type CraftAction } from './actions.ts';

/** How far apart two nodes to be merged may be after the child is placed, in metres (Plan 004: 1 mm). */
export const WELD_TOLERANCE = 1e-3;

/**
 * The heaviest to lightest node a whole craft may have. A part keeps to 10, but a weld puts a
 * neighbour's share onto a merged node (the hopper's tank ring takes the engine's and a leg's, 18.2),
 * and the hopper stands for 20 s with no yield at that ratio. Decided in ER 004, phase 4.4.
 */
export const CRAFT_NODE_MASS_RATIO_BUDGET = 20;

/** Why an assembly is refused. */
export type AssemblyRefusal =
  | 'no-root'
  | 'duplicate-part'
  | 'unknown-part'
  | 'unknown-port'
  | 'bad-clock'
  | 'bad-part'
  | 'self-join'
  | 'attached-twice'
  | 'cycle'
  | 'disconnected'
  | 'port-used'
  | 'port-kind'
  | 'node-count'
  | 'radius'
  | 'ring-shape'
  | 'patch-shape'
  | 'patch-inward'
  | 'patch-clock'
  | 'substeps'
  | 'mass-ratio'
  | 'hull-open'
  | 'axle-shape'
  | 'axle-length'
  | 'bad-limit'
  | 'bad-action';

export class AssemblyError extends Error {
  readonly code: AssemblyRefusal;
  constructor(code: AssemblyRefusal, message: string) {
    super(message);
    this.name = 'AssemblyError';
    this.code = code;
  }
}

/** A part in an assembly, by the name the joins use. */
export interface AssemblyPart {
  id: string;
  part: Part;
}

/** One join: the child's ring or patch against the parent's. */
export interface AssemblyJoin {
  child: string;
  /** A ring id or a patch id of the child. */
  childPort: string;
  parent: string;
  /** A ring id or a patch id of the parent. */
  parentPort: string;
  /**
   * Whole ring steps the child is turned by (a patch takes 0). For a hinge, whole 15° steps the
   * child is turned about the axle from the pose that lines its reference node up with the parent's.
   */
  clock: number;
  /**
   * Present for a hinge join (plan 014, phase 14.0): the two ports are axles, the child is placed
   * axle on axle with no node merged and no seam, and the core gets a hinge between them, its angle
   * zero in the built pose and limited to `[min, max]` radians (default the whole turn).
   */
  hinge?: HingeLimits;
  /**
   * Present for a slider join (plan 014, phase 14.2), in place of `hinge`: placed as a hinge is,
   * axle on axle, but the core gets a slider whose line of travel is the parent's axle. Its
   * position is zero in the built pose, in metres.
   */
  slider?: SliderSpec;
  /**
   * Present for a wheel-unit join (plan 014, phase 14.9), in place of `hinge` and `slider`: the
   * child is a wheel hung on the parent's strut port (a line, then a steering reference outboard)
   * by its `hub` axle, the hub on the line's first node and the axle square to the line, and the core
   * gets one joint: suspension along the line, a steering angle and the wheel's spin.
   */
  unit?: UnitJoinSpec;
}

/**
 * A wheel unit's numbers. Travel is metres from the built pose along the strut line, `min <= 0 <= max`
 * (the strut runs up from the hub, so compression is positive); the spring and damper act on it.
 */
export interface UnitJoinSpec {
  min?: number;
  max?: number;
  /** Spring rate in N/m and damper in N·s/m (default 0). */
  stiffness?: number;
  damping?: number;
  /** Where the spring rests, in metres from the built pose (default 0). */
  rest?: number;
  /** Steering limits in radians, `-pi <= steerMin <= 0 <= steerMax <= pi` (default 0: not steered). */
  steerMin?: number;
  steerMax?: number;
  /** The hub load in newtons that breaks the unit (default: never). */
  breakLoad?: number;
}

export interface HingeLimits {
  min?: number;
  max?: number;
}

/** A slider join's numbers: travel limits in metres (left out for none), and its spring. */
export interface SliderSpec {
  min?: number;
  max?: number;
  /** Spring rate in N/m (default 0). */
  stiffness?: number;
  /** Damper in N·s/m (default 0). */
  damping?: number;
  /** Where the spring rests, in metres from the built pose (default 0). */
  rest?: number;
}

/** A hinge or slider of the craft, in craft node numbers: parent side `a0, a1, refA`, child side `b0, b1, refB`. */
export interface CraftJoint {
  /** Absent for a hinge (14.0); `slider` for a slider (14.2), whose limits are metres; `unit` for a wheel unit (14.9), whose `min` and `max` are travel in metres. */
  kind?: 'slider' | 'unit';
  /** A slider's or unit's spring (absent for a hinge or a slider with no spring). */
  stiffness?: number;
  damping?: number;
  rest?: number;
  /** A unit's steering limits in radians and break load in newtons. */
  steerMin?: number;
  steerMax?: number;
  breakLoad?: number;
  /** Tree entries of the two parts. */
  parent: number;
  child: number;
  a0: number;
  a1: number;
  refA: number;
  b0: number;
  b1: number;
  refB: number;
  min: number;
  max: number;
}

/** Where the root part goes: a position and a yaw in whole 15° steps (turning +x toward +z). */
export interface RootPlacement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Whole quarter turns of the root about +x before the yaw (+y toward +z); absent means 0. */
  pitch?: number;
}

export interface Assembly {
  parts: readonly AssemblyPart[];
  root: string;
  joins: readonly AssemblyJoin[];
  place?: RootPlacement;
  /** Named actions on the hinges (plan 014, phase 14.0); none when absent. */
  actions?: readonly CraftAction[];
}

/** A part's place in the craft and in the assembly tree. */
export interface TreeEntry {
  id: string;
  type: string;
  /** Index of the parent's entry in `Craft.tree`, or `null` for the root. */
  parent: number | null;
  /** The join that attached it (`null` for the root). */
  join: AssemblyJoin | null;
  /** The craft node each of the part's nodes became (merged nodes point at the parent's node). */
  nodeOf: number[];
  /** Where the part's own nodes were once it was placed, before merging (the weld's evidence). */
  placed: V3[];
  /** First craft segment of this part; part segment `s` is craft segment `segmentBase + s`. */
  segmentBase: number;
  /** Index into `Craft.seams` of the seam this join made, or `null` for the root. */
  seam: number | null;
  /** Craft beam indices of the part's seam beams (the beams touching a merged node). */
  seamBeams: number[];
  /** Number of the child's ring beams dropped at the join. */
  droppedBeams: number;
  /** Number of the child's nodes merged into the parent's. */
  merged: number;
  /** The part's coarse capsule, placed in the craft (milestone 8 uses it). */
  capsule: Capsule | null;
}

export interface CraftBeam extends PartBeam {
  /** True for a beam that touches a node merged at a join. */
  seam: boolean;
  /** Index into `Craft.tree` of the part that brought the beam. */
  part: number;
}

/**
 * The welded craft. It is a part (`type` `craft`), so `compilePart`, `partBudget` and `partMass`
 * take it as it is. Its `rings` and `patches` are the ones still free, named `<part id>.<port id>`.
 */
export interface Craft extends Part {
  beams: CraftBeam[];
  tree: TreeEntry[];
  /** The craft's own budget numbers (substeps and node-mass ratio). */
  budget: PartBudget;
  /** The hinges, in join order; the core numbers them in this order (14.0). */
  joints: CraftJoint[];
  /** The named actions, as given (14.0). */
  actions: CraftAction[];
  /** The decouplers, in part order (21.3); none when absent. */
  decouplers?: CraftDecoupler[];
}

/**
 * A decoupler in a craft (plan 021, phase 21.3): the part, the index in `Craft.breakGroups` of its
 * cut (`decouplerGroup` gives the core's number), its push in newton-seconds, and the craft nodes of
 * its bottom and top rings. It pushes from the bottom ring's centre towards the top ring's.
 */
export interface CraftDecoupler {
  part: string;
  group: number;
  impulse: number;
  bottom: number[];
  top: number[];
}

type Mat = readonly [V3, V3, V3];

function dot(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function add(a: V3, b: V3): V3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale(a: V3, s: number): V3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function length(a: V3): number {
  return Math.sqrt(dot(a, a));
}
function unit(a: V3, what: string, code: AssemblyRefusal): V3 {
  const l = length(a);
  if (!(l > 0) || !Number.isFinite(l)) throw new AssemblyError(code, `${what} has no direction`);
  return [a[0] / l, a[1] / l, a[2] / l];
}
function removeAlong(v: V3, axis: V3): V3 {
  return sub(v, scale(axis, dot(v, axis)));
}
function pos(n: PartNode): V3 {
  return [n.x, n.y, n.z];
}

/** A rigid move: points and free vectors (a vector is turned, not shifted). */
interface Move {
  point: (p: V3) => V3;
  vector: (v: V3) => V3;
}

/**
 * The rigid move that takes frame `from` onto frame `to` (each three orthonormal, right-handed
 * vectors) and `fromOrigin` onto `toOrigin`: `p ↦ toOrigin + Σ ((p − fromOrigin) · from_i) to_i`.
 */
function frameMove(from: Mat, fromOrigin: V3, to: Mat, toOrigin: V3): Move {
  const vector = (v: V3): V3 => {
    let out: V3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) out = add(out, scale(to[i]!, dot(v, from[i]!)));
    return out;
  };
  return { vector, point: (p) => add(toOrigin, vector(sub(p, fromOrigin))) };
}

/**
 * Turns the root part: first `pitch` quarter turns about +x (+y toward +z, so one turn lays an upright
 * tube down with its top pointing along +z), then +x toward +z by `yaw` steps of 15° (the table is in
 * 7.5° units), then the shift. A quarter turn is exact (a swap and a sign), so the layout stays bitwise.
 */
function yawMove(yaw: number, shift: V3, pitch = 0): Move {
  const [c, s] = unitCosSin(2 * yaw);
  const quarter = ((pitch % 4) + 4) % 4;
  const lay = (v: V3): V3 => (quarter === 0 ? v : quarter === 1 ? [v[0], -v[2], v[1]] : quarter === 2 ? [v[0], -v[1], -v[2]] : [v[0], v[2], -v[1]]);
  const vector = (v: V3): V3 => {
    const w = lay(v);
    return [c * w[0] - s * w[2], w[1], s * w[0] + c * w[2]];
  };
  return { vector, point: (p) => add(vector(p), shift) };
}

/** Which way a ring's nodes go round its axis: +1 or −1 (0 when it has no area). */
function ringSense(part: Part, ring: AttachmentRing, axis: V3): number {
  let s = 0;
  const n = ring.nodes.length;
  for (let k = 0; k < n; k++) {
    const p = sub(pos(part.nodes[ring.nodes[k]!]!), ring.centre);
    const q = sub(pos(part.nodes[ring.nodes[(k + 1) % n]!]!), ring.centre);
    s += dot(cross(p, q), axis);
  }
  return s > 0 ? 1 : s < 0 ? -1 : 0;
}

/** The frame of a mount patch: outward, up and tangent unit vectors, and its centre. */
function patchFrame(at: readonly V3[], nodes: readonly number[], what: string): { frame: Mat; centre: V3 } {
  const [a, b, c, d] = nodes.map((i) => at[i]!) as [V3, V3, V3, V3];
  const t = unit(add(sub(b, a), sub(d, c)), `${what}'s tangent`, 'patch-shape');
  const u0 = add(sub(c, a), sub(d, b));
  const u = unit(removeAlong(u0, t), `${what}'s up`, 'patch-shape');
  const centre = scale(add(add(a, b), add(c, d)), 0.25);
  return { frame: [cross(u, t), u, t], centre };
}

/** A part once placed: where its nodes are, how it was moved, and what it has joined. */
interface Placed {
  entry: number;
  part: Part;
  at: V3[];
  move: Move;
  nodeOf: number[];
  used: Set<string>;
}

/**
 * Welds the parts. Refuses, with an `AssemblyError` that says why: no root, a repeated or unknown
 * part, a port that does not exist, a clock that is not a whole number, a part joined to itself or
 * to two parents, a cycle, a part not connected to the root, a ring or patch used twice (or two
 * patches that share a node), a ring joined to a patch, rings of different node counts or radii,
 * rings or patches that do not meet within 1 mm once placed.
 */
export function assemble(assembly: Assembly): Craft {
  const byId = new Map<string, Part>();
  for (const { id, part } of assembly.parts) {
    if (byId.has(id)) throw new AssemblyError('duplicate-part', `two parts are called ${id}`);
    byId.set(id, part);
    for (const [i, n] of part.nodes.entries()) {
      if (!(n.mass > 0) || !Number.isFinite(n.mass)) throw new AssemblyError('bad-part', `${id} node ${i} has mass ${n.mass}`);
    }
  }
  if (!byId.has(assembly.root)) throw new AssemblyError('no-root', `the root part ${assembly.root} is not among the parts`);

  // Structure first: every refusal that needs no geometry.
  const parentOf = new Map<string, string>();
  for (const j of assembly.joins) {
    if (!byId.has(j.child)) throw new AssemblyError('unknown-part', `a join names the part ${j.child}, which is not in the assembly`);
    if (!byId.has(j.parent)) throw new AssemblyError('unknown-part', `a join names the part ${j.parent}, which is not in the assembly`);
    if (j.child === j.parent) throw new AssemblyError('self-join', `${j.child} is joined to itself`);
    if (!Number.isInteger(j.clock)) throw new AssemblyError('bad-clock', `the clock of ${j.child} on ${j.parent} is ${j.clock}; it must be a whole number of ring steps`);
    if (parentOf.has(j.child)) {
      throw new AssemblyError('attached-twice', `${j.child} is attached twice (to ${parentOf.get(j.child)} and to ${j.parent})`);
    }
    parentOf.set(j.child, j.parent);
  }
  for (const id of byId.keys()) {
    const seen = new Set<string>([id]);
    for (let at = parentOf.get(id); at !== undefined; at = parentOf.get(at)) {
      if (seen.has(at)) throw new AssemblyError('cycle', `${id} is its own ancestor: the joins go round in a cycle through ${at}`);
      seen.add(at);
    }
  }
  if (parentOf.has(assembly.root)) {
    throw new AssemblyError('attached-twice', `the root ${assembly.root} is also attached to ${parentOf.get(assembly.root)}; the root has no parent`);
  }
  for (const id of byId.keys()) {
    let top = id;
    for (let p = parentOf.get(top); p !== undefined; p = parentOf.get(top)) top = p;
    if (top !== assembly.root) throw new AssemblyError('disconnected', `${id} is not connected to the root ${assembly.root}`);
  }
  const place = assembly.place ?? { x: 0, y: 0, z: 0, yaw: 0 };
  if (!Number.isInteger(place.yaw)) throw new AssemblyError('bad-clock', `the root's yaw must be a whole number of 15° steps, not ${place.yaw}`);
  if (place.pitch !== undefined && !Number.isInteger(place.pitch)) throw new AssemblyError('bad-clock', `the root's pitch must be a whole number of quarter turns, not ${place.pitch}`);
  for (const v of [place.x, place.y, place.z]) {
    if (!Number.isFinite(v)) throw new AssemblyError('bad-part', `the root's position must be finite numbers`);
  }

  // The craft is built into fresh arrays: nothing of the input is touched.
  const nodes: PartNode[] = [];
  const beams: CraftBeam[] = [];
  const panels: SkinCell[] = [];
  const thrusters: PartThruster[] = [];
  const segments: Segment[] = [];
  const seams: Seam[] = [];
  const aero: AeroElement[] = [];
  const hull: HullTri[] = [];
  const compartments: Compartment[] = [];
  const quads: SurfaceQuad[] = [];
  const tree: TreeEntry[] = [];
  const breakGroups: BreakGroup[] = [];
  const decouplers: CraftDecoupler[] = [];
  const joints: CraftJoint[] = [];
  const skins: PartSkin[] = [];
  const placedBy = new Map<string, Placed>();
  const used = new Map<string, Set<string>>();
  for (const id of byId.keys()) used.set(id, new Set<string>());

  /** Marks a port used, refusing one used before and a patch that shares a node with a used patch. */
  const claim = (owner: string, part: Part, port: string, text: string): void => {
    const taken = used.get(owner)!;
    if (taken.has(port)) throw new AssemblyError('port-used', `${owner} ${port} is already used; ${text}`);
    const patch = part.patches.find((p) => p.id === port);
    if (patch !== undefined) {
      for (const other of part.patches) {
        if (other.id === port || !taken.has(other.id)) continue;
        if (patch.nodes.some((i) => other.nodes.includes(i))) {
          throw new AssemblyError('port-used', `${owner} ${port} shares a node with ${other.id}, which is already used; ${text}`);
        }
      }
    }
    taken.add(port);
  };

  /** Adds a part: its nodes (all new except the merged ones), beams, panels, thrusters, segments, seams. */
  const addPart = (
    id: string,
    part: Part,
    at: V3[],
    move: Move,
    parent: Placed | null,
    merge: ReadonlyMap<number, number>,
    join: AssemblyJoin | null,
    joinAxis: V3 | null,
  ): void => {
    const entry = tree.length;
    const segmentBase = segments.length;
    for (const s of part.segments) segments.push(s.neverSleep ? { neverLive: s.neverLive, neverSleep: true } : { neverLive: s.neverLive });
    const nodeOf: number[] = [];
    for (const [i, n] of part.nodes.entries()) {
      const into = merge.get(i);
      if (into !== undefined) {
        // The merged node stays where the parent has it, keeps the parent's segment (but see below for a solid part), and the masses add.
        const target = nodes[into]!;
        target.mass += n.mass;
        if (n.surface) target.surface = true;
        if (n.radius > target.radius) target.radius = n.radius;
        nodeOf.push(into);
      } else {
        nodeOf.push(nodes.length);
        nodes.push({ x: at[i]![0], y: at[i]![1], z: at[i]![2], mass: n.mass, radius: n.radius, segment: segmentBase + n.segment, surface: n.surface });
      }
    }
    const mergedNodes = new Set<number>(merge.values());
    let dropped = 0;
    let seamBeams: number[] = [];
    // Part beam -> craft beam (-1 for a dropped ring beam), for the part's break groups.
    const beamOf: number[] = [];
    for (const b of part.beams) {
      const ma = merge.has(b.a);
      const mb = merge.has(b.b);
      if (ma && mb && b.ring) {
        dropped++;
        beamOf.push(-1);
        continue;
      }
      const touches = ma || mb;
      beamOf.push(beams.length);
      if (touches) seamBeams.push(beams.length);
      const copy: CraftBeam = { a: nodeOf[b.a]!, b: nodeOf[b.b]!, material: b.material, area: b.area, zeta: b.zeta, ring: b.ring, surface: b.surface, seam: touches, part: entry };
      if (b.override !== undefined) copy.override = { ...b.override };
      beams.push(copy);
    }
    // A solid part welded to a live one takes the shared nodes along, or its own end would go on
    // bending with the parent (plan 031, 31.7). The join is then the parent's beams into those nodes.
    let parentSegment: number | null = null;
    if ((part.skins ?? []).length > 0 && merge.size > 0 && [...mergedNodes].every((i) => !segments[nodes[i]!.segment]!.neverLive)) {
      parentSegment = nodes[merge.values().next().value as number]!.segment;
      for (const [i, into] of merge) nodes[into]!.segment = segmentBase + part.nodes[i]!.segment;
      for (const k of seamBeams) beams[k]!.seam = false;
      const grouped = new Set(breakGroups.flatMap((g) => g.beams));
      seamBeams = [];
      for (const [k, b] of beams.entries()) {
        if (b.part === entry || grouped.has(k) || mergedNodes.has(b.a) === mergedNodes.has(b.b)) continue;
        b.seam = true;
        seamBeams.push(k);
      }
    }
    for (const cell of part.panels) panels.push({ tets: cell.tets.map((t): Tet => [nodeOf[t[0]]!, nodeOf[t[1]]!, nodeOf[t[2]]!, nodeOf[t[3]]!]) });
    for (const q of part.quads) quads.push([nodeOf[q[0]]!, nodeOf[q[1]]!, nodeOf[q[2]]!, nodeOf[q[3]]!]);
    for (const t of part.thrusters) thrusters.push({ tail: nodeOf[t.tail]!, head: nodeOf[t.head]!, maxThrust: t.maxThrust });
    for (const e of part.aero) {
      aero.push({ segment: segmentBase + e.segment, coef: [...e.coef], nodes: e.nodes.map((w) => ({ node: nodeOf[w.node]!, weight: w.weight })), frame: e.frame.map((f) => nodeOf[f]!), ...(e.kind === undefined ? {} : { kind: e.kind }), ...(e.control === undefined ? {} : { control: e.control }) });
    }
    for (const k of part.skins ?? []) skins.push({ segment: segmentBase + k.segment, nodes: k.nodes.map((i) => nodeOf[i]!) });
    // The hull: compartments keep their order, numbered after the ones already in the craft.
    const compartmentBase = compartments.length;
    for (const c of part.compartments) compartments.push({ volume: c.volume });
    for (const t of part.hull) {
      hull.push({ nodes: [nodeOf[t.nodes[0]]!, nodeOf[t.nodes[1]]!, nodeOf[t.nodes[2]]!], compartment: t.compartment < 0 ? -1 : compartmentBase + t.compartment });
    }
    for (const s of part.seams) seams.push({ segmentA: segmentBase + s.segmentA, segmentB: segmentBase + s.segmentB, area: s.area, bending: s.bending });

    // Break groups (13.5b): the join's seam beams let go together once half of them have broken, and
    // the part's own groups follow. A beam is in one group at most; the seam's group takes it first.
    // A decoupler's cut (21.3) is a group of its own, taken out of the seam's (welded on by its
    // bottom ring, the cut is the whole seam); the rest of the seam, if any, stays the seam's group.
    const cut = part.decoupler === undefined ? [] : part.decoupler.beams.map((k) => beamOf[k] ?? -1).filter((k) => k >= 0);
    const inCut = new Set(cut);
    const seamGroup = seamBeams.filter((k) => !inCut.has(k));
    const inSeam = new Set(seamBeams);
    if (parent !== null && seamGroup.length > 0) breakGroups.push({ beams: seamGroup, share: SEAM_RELEASE_SHARE });
    if (part.decoupler !== undefined && cut.length > 0) {
      const ring = (rid: string): number[] => (part.rings.find((r) => r.id === rid)?.nodes ?? []).map((i) => nodeOf[i]!);
      decouplers.push({ part: id, group: breakGroups.length, impulse: part.decoupler.impulse, bottom: ring('bottom'), top: ring('top') });
      breakGroups.push({ beams: cut, share: SEAM_RELEASE_SHARE });
    }
    for (const g of part.breakGroups ?? []) {
      const members = g.beams.map((k) => beamOf[k] ?? -1).filter((k) => k >= 0 && !inSeam.has(k));
      const free = members.filter((k) => !inCut.has(k));
      if (free.length > 0) breakGroups.push({ beams: free, share: g.share });
    }

    let seam: number | null = null;
    if (parent !== null && joinAxis !== null && merge.size > 0) {
      const first = merge.keys().next().value as number;
      const segmentA = parentSegment ?? nodes[merge.get(first)!]!.segment;
      const segmentB = segmentBase + part.nodes[first]!.segment;
      let centroid: V3 = [0, 0, 0];
      for (const into of mergedNodes) centroid = add(centroid, pos(nodes[into]!));
      centroid = scale(centroid, 1 / mergedNodes.size);
      let area = 0;
      let bending = 0;
      for (const bi of seamBeams) {
        const b = beams[bi]!;
        const p = pos(nodes[b.a]!);
        const q = pos(nodes[b.b]!);
        const span = sub(q, p);
        const cos = dot(span, joinAxis) / length(span);
        const eff = b.area * cos * cos;
        const end = mergedNodes.has(b.a) ? p : q;
        const lateral = removeAlong(sub(end, centroid), joinAxis);
        area += eff;
        bending += eff * dot(lateral, lateral);
      }
      seam = seams.length;
      seams.push({ segmentA, segmentB, area, bending });
    }

    tree.push({
      id,
      type: part.type,
      parent: parent === null ? null : parent.entry,
      join,
      nodeOf,
      placed: at.map((p) => [p[0], p[1], p[2]] as V3),
      segmentBase,
      seam,
      seamBeams,
      droppedBeams: dropped,
      merged: merge.size,
      capsule: part.capsule === null ? null : { a: move.point(part.capsule.a), b: move.point(part.capsule.b), radius: part.capsule.radius },
    });
    placedBy.set(id, { entry, part, at, move, nodeOf, used: used.get(id)! });
  };

  // The root.
  {
    const part = byId.get(assembly.root)!;
    const move = yawMove(place.yaw, [place.x, place.y, place.z], place.pitch ?? 0);
    addPart(assembly.root, part, part.nodes.map((n) => move.point(pos(n))), move, null, new Map(), null, null);
  }

  // The joins, each once its parent is in, in the order given.
  const remaining = [...assembly.joins];
  while (remaining.length > 0) {
    const index = remaining.findIndex((j) => placedBy.has(j.parent));
    if (index < 0) throw new AssemblyError('disconnected', `${remaining[0]!.child} is not connected to the root ${assembly.root}`);
    const join = remaining.splice(index, 1)[0]!;
    const child = byId.get(join.child)!;
    const parent = placedBy.get(join.parent)!;
    const text = `${join.child} ${join.childPort} on ${join.parent} ${join.parentPort}`;

    if ([join.hinge, join.slider, join.unit].filter((x) => x !== undefined).length > 1) throw new AssemblyError('bad-limit', `a join is a hinge or a slider, not both (a unit is neither); ${text}`);
    if (join.unit !== undefined) {
      // A wheel unit (14.9): the child's hub axle on the parent's strut line, its axle square to the line.
      const u = join.unit;
      const cAxle = (child.axles ?? []).find((x) => x.id === join.childPort);
      const pAxle = (parent.part.axles ?? []).find((x) => x.id === join.parentPort);
      if (cAxle === undefined) throw new AssemblyError('unknown-port', `${join.child} has no axle ${join.childPort} to hang on; ${text}`);
      if (pAxle === undefined) throw new AssemblyError('unknown-port', `${join.parent} has no strut ${join.parentPort} to hang on; ${text}`);
      const min = u.min ?? -Infinity;
      const max = u.max ?? Infinity;
      if (!(min <= 0 && 0 <= max) || Number.isNaN(min) || Number.isNaN(max)) {
        throw new AssemblyError('bad-limit', `a unit's travel limits must satisfy min <= 0 <= max, not [${min}, ${max}]; ${text}`);
      }
      for (const [key, v] of [['stiffness', u.stiffness], ['damping', u.damping]] as const) {
        if (v !== undefined && !(v >= 0 && Number.isFinite(v))) throw new AssemblyError('bad-limit', `a unit's ${key} must be 0 or more, not ${v}; ${text}`);
      }
      if (u.rest !== undefined && !Number.isFinite(u.rest)) throw new AssemblyError('bad-limit', `a unit's rest must be finite, not ${u.rest}; ${text}`);
      const sMin = u.steerMin ?? 0;
      const sMax = u.steerMax ?? 0;
      if (!(-Math.PI <= sMin && sMin <= 0 && 0 <= sMax && sMax <= Math.PI)) throw new AssemblyError('bad-limit', `a unit's steering limits must satisfy -pi <= min <= 0 <= max <= pi, not [${sMin}, ${sMax}]; ${text}`);
      if (u.breakLoad !== undefined && !(u.breakLoad > 0)) throw new AssemblyError('bad-limit', `a unit's break load must be above 0, not ${u.breakLoad}; ${text}`);
      claim(join.parent, parent.part, join.parentPort, text);
      claim(join.child, child, join.childPort, text);
      const ca = pos(child.nodes[cAxle.a]!);
      const cb = pos(child.nodes[cAxle.b]!);
      const mid = scale(add(ca, cb), 0.5);
      const e1 = unit(sub(cb, ca), `${join.child} ${join.childPort}'s axle`, 'axle-shape');
      const e2 = unit(removeAlong(sub(pos(child.nodes[cAxle.ref]!), ca), e1), `${join.child} ${join.childPort}'s reference`, 'axle-shape');
      const pa = parent.at[pAxle.a]!;
      const line = unit(sub(parent.at[pAxle.b]!, pa), `${join.parent} ${join.parentPort}'s line`, 'axle-shape');
      const out = unit(removeAlong(sub(parent.at[pAxle.ref]!, pa), line), `${join.parent} ${join.parentPort}'s reference`, 'axle-shape');
      // The wheel's axle goes outboard, its rim reference up the line, its hub on the line's first node.
      const unitMove = frameMove([e1, e2, cross(e1, e2)], mid, [out, line, cross(out, line)], pa);
      const at = child.nodes.map((n) => unitMove.point(pos(n)));
      addPart(join.child, child, at, unitMove, parent, new Map(), join, null);
      const mine = tree[tree.length - 1]!.nodeOf;
      joints.push({
        kind: 'unit',
        parent: parent.entry,
        child: tree.length - 1,
        a0: parent.nodeOf[pAxle.a]!,
        a1: parent.nodeOf[pAxle.b]!,
        refA: parent.nodeOf[pAxle.ref]!,
        b0: mine[cAxle.a]!,
        b1: mine[cAxle.b]!,
        refB: mine[cAxle.ref]!,
        min,
        max,
        stiffness: u.stiffness ?? 0,
        damping: u.damping ?? 0,
        rest: u.rest ?? 0,
        steerMin: sMin,
        steerMax: sMax,
        ...(u.breakLoad === undefined ? {} : { breakLoad: u.breakLoad }),
      });
      continue;
    }
    if (join.hinge !== undefined || join.slider !== undefined) {
      // A hinge (14.0) or a slider (14.2): axle on axle, nothing merged. The child's frame (its axle, then its reference
      // node off the axle) goes onto the parent's, the parent's reference turned by the clock.
      const cAxle = (child.axles ?? []).find((x) => x.id === join.childPort);
      const pAxle = (parent.part.axles ?? []).find((x) => x.id === join.parentPort);
      if (cAxle === undefined) throw new AssemblyError('unknown-port', `${join.child} has no axle ${join.childPort} to hinge on; ${text}`);
      if (pAxle === undefined) throw new AssemblyError('unknown-port', `${join.parent} has no axle ${join.parentPort} to hinge on; ${text}`);
      const sl = join.slider;
      const min = sl !== undefined ? (sl.min ?? -Infinity) : (join.hinge!.min ?? -Math.PI);
      const max = sl !== undefined ? (sl.max ?? Infinity) : (join.hinge!.max ?? Math.PI);
      if (sl !== undefined) {
        if (!(min <= 0 && 0 <= max) || Number.isNaN(min) || Number.isNaN(max)) {
          throw new AssemblyError('bad-limit', `a slider's limits must satisfy min <= 0 <= max, not [${min}, ${max}]; ${text}`);
        }
        for (const [key, v] of [['stiffness', sl.stiffness], ['damping', sl.damping]] as const) {
          if (v !== undefined && !(v >= 0 && Number.isFinite(v))) throw new AssemblyError('bad-limit', `a slider's ${key} must be 0 or more, not ${v}; ${text}`);
        }
        if (sl.rest !== undefined && !Number.isFinite(sl.rest)) throw new AssemblyError('bad-limit', `a slider's rest must be finite, not ${sl.rest}; ${text}`);
      } else if (!(Number.isFinite(min) && Number.isFinite(max) && -Math.PI <= min && min <= max && max <= Math.PI)) {
        throw new AssemblyError('bad-limit', `a hinge's limits must satisfy -pi <= min <= max <= pi, not [${min}, ${max}]; ${text}`);
      }
      claim(join.parent, parent.part, join.parentPort, text);
      claim(join.child, child, join.childPort, text);
      const ca = pos(child.nodes[cAxle.a]!);
      const e1 = unit(sub(pos(child.nodes[cAxle.b]!), ca), `${join.child} ${join.childPort}'s axle`, 'axle-shape');
      const e2 = unit(removeAlong(sub(pos(child.nodes[cAxle.ref]!), ca), e1), `${join.child} ${join.childPort}'s reference`, 'axle-shape');
      const pa = parent.at[pAxle.a]!;
      const pb = parent.at[pAxle.b]!;
      const f1 = unit(sub(pb, pa), `${join.parent} ${join.parentPort}'s axle`, 'axle-shape');
      const g = unit(removeAlong(sub(parent.at[pAxle.ref]!, pa), f1), `${join.parent} ${join.parentPort}'s reference`, 'axle-shape');
      const [c, s] = unitCosSin(2 * join.clock);
      const f2 = add(scale(g, c), scale(cross(f1, g), s));
      const hingeMove = frameMove([e1, e2, cross(e1, e2)], ca, [f1, f2, cross(f1, f2)], pa);
      const at = child.nodes.map((n) => hingeMove.point(pos(n)));
      const gap = length(sub(at[cAxle.b]!, pb));
      if (!(gap <= WELD_TOLERANCE)) {
        throw new AssemblyError('axle-length', `the axles differ in length: ${join.child} ${join.childPort}'s far end lands ${gap} m from ${join.parent} ${join.parentPort}'s, over the limit of ${WELD_TOLERANCE} m; ${text}`);
      }
      addPart(join.child, child, at, hingeMove, parent, new Map(), join, null);
      const mine = tree[tree.length - 1]!.nodeOf;
      joints.push({
        parent: parent.entry,
        child: tree.length - 1,
        a0: parent.nodeOf[pAxle.a]!,
        a1: parent.nodeOf[pAxle.b]!,
        refA: parent.nodeOf[pAxle.ref]!,
        b0: mine[cAxle.a]!,
        b1: mine[cAxle.b]!,
        refB: mine[cAxle.ref]!,
        min,
        max,
        ...(sl === undefined ? {} : { kind: 'slider' as const, stiffness: sl.stiffness ?? 0, damping: sl.damping ?? 0, rest: sl.rest ?? 0 }),
      });
      continue;
    }

    const cRing = child.rings.find((r) => r.id === join.childPort);
    const cPatch = child.patches.find((p) => p.id === join.childPort);
    const pRing = parent.part.rings.find((r) => r.id === join.parentPort);
    const pPatch = parent.part.patches.find((p) => p.id === join.parentPort);
    if (cRing === undefined && cPatch === undefined) throw new AssemblyError('unknown-port', `${join.child} has no ring or patch ${join.childPort}`);
    if (pRing === undefined && pPatch === undefined) throw new AssemblyError('unknown-port', `${join.parent} has no ring or patch ${join.parentPort}`);

    const merge = new Map<number, number>();
    let move: Move;
    let axis: V3;

    if (cRing !== undefined && pRing !== undefined) {
      if (cRing.nodes.length !== pRing.nodes.length) {
        throw new AssemblyError('node-count', `the rings differ in node count (${join.child} ${join.childPort} has ${cRing.nodes.length}, ${join.parent} ${join.parentPort} has ${pRing.nodes.length}); ${text}`);
      }
      if (!(Math.abs(cRing.radius - pRing.radius) <= WELD_TOLERANCE)) {
        throw new AssemblyError('radius', `the rings differ in radius (${join.child} ${join.childPort} is ${cRing.radius} m, ${join.parent} ${join.parentPort} is ${pRing.radius} m; the limit is ${WELD_TOLERANCE} m); ${text}`);
      }
      const n = cRing.nodes.length;
      const cAxis = unit(cRing.axis, `${join.child} ${join.childPort}'s axis`, 'ring-shape');
      const pAxis = unit(pRing.axis, `${join.parent} ${join.parentPort}'s axis`, 'ring-shape');
      const sc = ringSense(child, cRing, cAxis);
      const sp = ringSense(parent.part, pRing, pAxis);
      if (sc === 0 || sp === 0) throw new AssemblyError('ring-shape', `a ring has no sense of rotation; ${text}`);
      // Seen along the parent's axis the child's ring runs the other way round: the numberings agree when the senses are opposite.
      const agree = -sc === sp;
      const clock = ((join.clock % n) + n) % n;
      const partner = (j: number): number => (agree ? (j + clock) % n : (((clock - j) % n) + n) % n);
      claim(join.parent, parent.part, join.parentPort, text);
      claim(join.child, child, join.childPort, text);

      const pCentre = parent.move.point(pRing.centre);
      const pAxisPlaced = parent.move.vector(pAxis);
      const parentFirst = parent.at[pRing.nodes[partner(0)]!]!;
      const e1 = cAxis;
      const e2 = unit(removeAlong(sub(pos(child.nodes[cRing.nodes[0]!]!), cRing.centre), e1), `${join.child} ${join.childPort}'s first node`, 'ring-shape');
      const f1 = scale(pAxisPlaced, -1);
      const f2 = unit(removeAlong(sub(parentFirst, pCentre), f1), `${join.parent} ${join.parentPort}'s node`, 'ring-shape');
      move = frameMove([e1, e2, cross(e1, e2)], cRing.centre, [f1, f2, cross(f1, f2)], pCentre);
      axis = pAxisPlaced;
      for (let j = 0; j < n; j++) merge.set(cRing.nodes[j]!, parent.nodeOf[pRing.nodes[partner(j)]!]!);
    } else if (cPatch !== undefined && pPatch !== undefined) {
      if (join.clock !== 0) throw new AssemblyError('patch-clock', `a mount patch takes no clock, not ${join.clock}; ${text}`);
      claim(join.parent, parent.part, join.parentPort, text);
      claim(join.child, child, join.childPort, text);
      const cf = patchFrame(child.nodes.map(pos), cPatch.nodes, `${join.child} ${join.childPort}`);
      const pf = patchFrame(parent.at, pPatch.nodes, `${join.parent} ${join.parentPort}`);
      let body: V3 = [0, 0, 0];
      for (const p of parent.at) body = add(body, p);
      body = scale(body, 1 / parent.at.length);
      if (!(dot(sub(pf.centre, body), pf.frame[0]) > 0)) {
        throw new AssemblyError('patch-inward', `${join.parent} ${join.parentPort} faces into its part, so nothing can stand on it; ${text}`);
      }
      // Whether the child's patch faces away from its own body (a tank's wall) or into it (a leg's or
      // wing's mount). An inward patch is laid onto the parent's, the child standing on it. An
      // outward one cannot be: the child would land inside the parent. It goes on the other side of
      // the parent's patch instead, turned half a turn about its tube axis, so the two walls share
      // the quad and the bodies lie side by side. Phase 7.9; the inward branch is untouched.
      let childBody: V3 = [0, 0, 0];
      for (const n of child.nodes) childBody = add(childBody, pos(n));
      childBody = scale(childBody, 1 / child.nodes.length);
      const facing = dot(sub(cf.centre, childBody), cf.frame[0]);
      if (!(Math.abs(facing) > WELD_TOLERANCE)) {
        throw new AssemblyError('patch-shape', `${join.child} ${join.childPort} lies in the plane through its part's centre, so neither side is its inside; ${text}`);
      }
      if (facing < 0) {
        move = frameMove(cf.frame, cf.centre, pf.frame, pf.centre);
        axis = pf.frame[0];
        for (let k = 0; k < 4; k++) merge.set(cPatch.nodes[k]!, parent.nodeOf[pPatch.nodes[k]!]!);
      } else {
        const [o, u, t] = pf.frame;
        move = frameMove(cf.frame, cf.centre, [scale(o, -1), u, scale(t, -1)], pf.centre);
        axis = o;
        // Turned about u, the child's corners swap along the ring: a with b, c with d.
        const swap = [1, 0, 3, 2] as const;
        for (let k = 0; k < 4; k++) merge.set(cPatch.nodes[k]!, parent.nodeOf[pPatch.nodes[swap[k]!]!]!);
      }
    } else {
      throw new AssemblyError('port-kind', `a ring cannot be joined to a mount patch (${join.child} ${join.childPort} is a ${cRing !== undefined ? 'ring' : 'patch'}, ${join.parent} ${join.parentPort} is a ${pRing !== undefined ? 'ring' : 'patch'}); ${text}`);
    }

    const at = child.nodes.map((n) => move.point(pos(n)));
    // Every merged pair must meet.
    for (const [ci, craftNode] of merge) {
      const gap = length(sub(at[ci]!, pos(nodes[craftNode]!)));
      if (!(gap <= WELD_TOLERANCE)) {
        const code: AssemblyRefusal = cRing !== undefined ? 'ring-shape' : 'patch-shape';
        throw new AssemblyError(code, `${join.child} node ${ci} lands ${gap} m from the ${join.parent} node it joins, over the limit of ${WELD_TOLERANCE} m; ${text}`);
      }
    }
    addPart(join.child, child, at, move, parent, merge, join, axis);
  }

  // Total mass: exactly the parts' total, the last node taking the rounding.
  let target = 0;
  for (const { part } of assembly.parts) target += partMass(part);
  fixTotalMass(nodes, target);

  // The actions: unique names, each target a hinged part, sound numbers.
  const actions: CraftAction[] = [];
  for (const a of assembly.actions ?? []) {
    if (a.name.length === 0) throw new AssemblyError('bad-action', 'an action has no name');
    if (actions.some((b) => b.name === a.name)) throw new AssemblyError('bad-action', `two actions are called ${a.name}`);
    for (const t of a.targets) {
      const where = `action ${a.name}, target ${t.joint}`;
      if (!joints.some((j) => tree[j.child]!.id === t.joint)) throw new AssemblyError('bad-action', `${where}: ${t.joint} is not a part hinged on (or slid on) by a join`);
      const joint = joints.find((j) => tree[j.child]!.id === t.joint)!;
      if (joint.kind === 'slider' && t.mode === 'rotor') throw new AssemblyError('bad-action', `${where}: a slider has no rotor mode`);
      if (!JOINT_MODES.includes(t.mode)) throw new AssemblyError('bad-action', `${where}: the mode is ${String(t.mode)}, not one of ${JOINT_MODES.join(', ')}`);
      if (!Number.isFinite(t.scale)) throw new AssemblyError('bad-action', `${where}: the scale must be finite`);
      if (!(t.rate >= 0 && Number.isFinite(t.rate))) throw new AssemblyError('bad-action', `${where}: the rate must be 0 or more`);
      if (!(t.cap >= 0 && Number.isFinite(t.cap))) throw new AssemblyError('bad-action', `${where}: the cap must be 0 or more`);
    }
    actions.push({ name: a.name, targets: a.targets.map((t) => ({ ...t })) });
  }

  // The rings, patches and axles still free, in craft node numbers.
  const rings: AttachmentRing[] = [];
  const patches: Part['patches'] = [];
  const axles: NonNullable<Part['axles']> = [];
  const wheels: NonNullable<Part['wheels']> = [];
  for (const entry of tree) {
    const placed = placedBy.get(entry.id)!;
    for (const r of placed.part.rings) {
      if (placed.used.has(r.id)) continue;
      rings.push({ id: `${entry.id}.${r.id}`, nodes: r.nodes.map((i) => entry.nodeOf[i]!), centre: placed.move.point(r.centre), axis: placed.move.vector(r.axis), radius: r.radius });
    }
    for (const p of placed.part.patches) {
      if (placed.used.has(p.id)) continue;
      const [a, b, c, d] = p.nodes;
      patches.push({ id: `${entry.id}.${p.id}`, nodes: [entry.nodeOf[a]!, entry.nodeOf[b]!, entry.nodeOf[c]!, entry.nodeOf[d]!] });
    }
    for (const w of placed.part.wheels ?? []) wheels.push({ a: entry.nodeOf[w.a]!, b: entry.nodeOf[w.b]!, radius: w.radius });
    for (const x of placed.part.axles ?? []) {
      if (placed.used.has(x.id)) continue;
      axles.push({ id: `${entry.id}.${x.id}`, a: entry.nodeOf[x.a]!, b: entry.nodeOf[x.b]!, ref: entry.nodeOf[x.ref]! });
    }
  }

  const craft = { type: 'craft', nodes, beams, panels, rings, patches, seams, segments, capsule: null, thrusters, aero, hull, compartments, quads, tree, breakGroups, decouplers, joints, actions } as Craft;
  if (axles.length > 0) craft.axles = axles;
  if (wheels.length > 0) craft.wheels = wheels;
  if (skins.length > 0) craft.skins = skins;
  // A beam along a face of another part (a cap fan edge on a truss rib) is skin once the parts are welded.
  markSurface(craft, true);
  const hullProblemList = hullProblems(craft);
  if (hullProblemList.length > 0) throw new AssemblyError('hull-open', `the welded hull is not sound: ${hullProblemList[0]}`);
  const budget = partBudget(craft);
  if (joints.length > 0 || skins.length > 0) {
    // Parts on either side of a hinge are separate bodies: no beam runs between them, so the
    // node-mass ratio is a rule for each welded group, not for the craft (14.0). With no hinge the
    // craft is one group and the number is the craft's, as before.
    const group: number[] = [];
    for (const [i, t] of tree.entries()) group.push(t.parent === null || t.join?.hinge !== undefined || t.join?.slider !== undefined || t.join?.unit !== undefined ? i : group[t.parent]!);
    let worst = 0;
    for (const g of new Set(group)) {
      const members = new Set<number>();
      for (const [i, t] of tree.entries()) if (group[i] === g) for (const k of t.nodeOf) members.add(k);
      let lo = Infinity;
      let hi = 0;
      for (const k of members) {
        const m = nodes[k]!.mass;
        if (m < lo) lo = m;
        if (m > hi) hi = m;
      }
      if (hi / lo > worst) worst = hi / lo;
    }
    budget.massRatio = worst;
    // A craft with a solid part is too, and neighbouring never-live parts are one body (31.7).
    // A craft with a hinge is sent with its never-live segments rigid (the hinge needs bodies), and
    // the core counts no beam inside a rigid body, so neither does its substep budget (14.0): a
    // wheel's rim spokes would ask for 32 substeps as a lattice and ask for none as a body.
    let omega2Max = 0;
    let forceMax = false;
    for (const b of beams) {
      const p = nodes[b.a]!;
      const q = nodes[b.b]!;
      if ((p.segment === q.segment || skins.length > 0) && segments[p.segment]!.neverLive && segments[q.segment]!.neverLive) continue;
      const w = 1 / p.mass + 1 / q.mass;
      if (w === 0) continue;
      const c = resolveBeam(craft, b).compliance;
      if (c === 0) {
        forceMax = true;
        continue;
      }
      if (w / c > omega2Max) omega2Max = w / c;
    }
    budget.substeps = forceMax ? SUBSTEP_MAX : substepCount(omega2Max);
  }
  if (budget.substeps > SUBSTEP_BUDGET) {
    throw new AssemblyError('substeps', `the craft would need ${budget.substeps} substeps, over the budget of ${SUBSTEP_BUDGET}`);
  }
  if (budget.massRatio > CRAFT_NODE_MASS_RATIO_BUDGET) {
    throw new AssemblyError('mass-ratio', `the heaviest node is ${budget.massRatio} times the lightest, over the craft budget of ${CRAFT_NODE_MASS_RATIO_BUDGET}`);
  }
  // A craft is held to its own ratio budget, which is looser than a single part's (ER 004, phase 4.4).
  budget.problems = budget.problems.filter((p) => !p.includes('the heaviest node'));
  budget.withinBudget = budget.problems.length === 0;
  craft.budget = budget;
  return craft;
}

/** Makes the node masses, added in index order, give `target` exactly (the last node takes the rounding). */
function fixTotalMass(nodes: PartNode[], target: number): void {
  const last = nodes[nodes.length - 1]!;
  let prefix = 0;
  for (let i = 0; i < nodes.length - 1; i++) prefix += nodes[i]!.mass;
  last.mass = target - prefix;
  for (let tries = 0; tries < 8; tries++) {
    let sum = 0;
    for (const n of nodes) sum += n.mass;
    if (sum === target) return;
    last.mass += target - sum;
  }
}

/** Options of `compileCraft`. */
export interface CompileCraftOptions {
  /**
   * Structural damping rate (1/s) sent for every craft node with `CMD_SET_STRUCT_DAMP`, right after
   * the thrusters (plan 013, phase 13.5). Default `STRUCT_DAMP_DEFAULT`; 0 sends no record, so the
   * state hash has no damping section.
   */
  structDamp?: number;
  /**
   * Send the craft's break groups right after the damping (default true; plan 013, phase 13.5b):
   * one `CMD_ADD_BREAK_GROUP` per group, then its beams six at a time. A craft with none sends no
   * record, so its state hash has no groups section.
   */
  breakGroups?: boolean;
  /** Emit the segment commands after the craft's thrusters (default true; plan 005, phase 5.1). */
  segments?: boolean;
  /**
   * Make every never-live segment rigid at spawn with `CMD_MAKE_RIGID`, after the segment records
   * (default false; plan 005, phase 5.4). A never-live segment whose parent is also never-live is
   * made rigid with it, so a chain of never-live segments is one body. Needs the segments. Always
   * on for a craft with a solid part (plan 031, phase 31.7), whose skins ride those bodies.
   */
  rigid?: boolean;
  /**
   * Send `CMD_ADD_WHEEL` for every wheel part, so its body meets the ground as a true circle
   * (default false; plan 014, phase 14.3). Needs `rigid`: the hubs must ride a body.
   */
  wheelContact?: boolean;
  /**
   * Omit aerodynamic elements by default. Use 'world' to add the craft's elements
   * and fallback stations while preserving the world's atmosphere. For replay
   * compatibility true also resets the air to still Earth defaults.
   */
  aero?: boolean | 'world';
  /** Stop applying loads to elements whose weighted or frame nodes have split across
   * vessels. Whole detached elements keep their forces. Defaults off for old replays. */
  requireConnectedAero?: boolean;
  /**
   * Send the hull (default false; plan 007, phase 7.5): every compartment with its volume, then its
   * triangles, after everything else. A craft sent without it floats on nothing, and its state
   * hash has no hull section, so the committed recordings regenerate byte for byte. Water scenes
   * turn it on.
   */
  hull?: boolean;
  /**
   * Send the collision surface (default false; plan 008, phase 8.3): every node's and beam's surface
   * flag, then one coarse capsule per part, after everything else. A craft sent without it has no
   * collide section in its state hash, so the committed recordings regenerate byte for byte.
   */
  collide?: boolean;
  /**
   * Send each node's part tag (`compilePartTags`; plan 016, phase 16.1). Default: on with
   * `collide` (16.3). The core reads tags only once self-collision is on and hashes them only from
   * then.
   */
  partTags?: boolean;
  /**
   * Turn self-collision on with activation (`SELF_ON`; plan 016, phase 16.3) after the tags.
   * Default: on with `collide`, so every craft with a collision surface collides with itself once
   * damaged. The mode is world-wide and hashed once sent; sending it again changes nothing.
   */
  selfCollide?: boolean;
  /**
   * Send the craft's hinges and sliders (default true; plan 014, phases 14.0 and 14.2): in join
   * order, one `CMD_ADD_JOINT` per hinge, or one `CMD_ADD_SLIDER` per slider followed by its
   * `CMD_SET_SLIDER_SPRING` when it has a spring or damper, after the segments and the rigid
   * bodies. A craft with neither sends none.
   */
  joints?: boolean;
}

/** One coarse capsule of a craft: on craft nodes `a` and `b`, of `radius`, brought by tree entry `part`. */
export interface CoarseShape {
  a: number;
  b: number;
  radius: number;
  part: number;
}

/**
 * The coarse capsules of a craft, one per part that has one, in tree order. A capsule rides on the two
 * craft nodes of its part nearest its placed ends (ties: the lower index; the two are always
 * different nodes), and its radius is grown from the part's own radius until every surface node's
 * sphere of the part lies inside it, measured from the segment between those two nodes as placed.
 */
export function coarseShapes(craft: Craft): CoarseShape[] {
  const out: CoarseShape[] = [];
  const at = (i: number): V3 => pos(craft.nodes[i]!);
  for (const [entry, t] of craft.tree.entries()) {
    if (t.capsule === null) continue;
    const mine = [...new Set(t.nodeOf)];
    const nearest = (p: V3, not: number): number => {
      let best = -1;
      let bestD = Infinity;
      for (const i of mine) {
        if (i === not) continue;
        const d = length(sub(at(i), p));
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best;
    };
    const a = nearest(t.capsule.a, -1);
    const b = nearest(t.capsule.b, a);
    if (a < 0 || b < 0) continue;
    const pa = at(a);
    const ab = sub(at(b), pa);
    const len2 = dot(ab, ab);
    let radius = t.capsule.radius;
    for (const i of mine) {
      const n = craft.nodes[i]!;
      if (!n.surface) continue;
      const ap = sub(at(i), pa);
      let s = len2 > 0 ? dot(ap, ab) / len2 : 0;
      s = s < 0 ? 0 : s > 1 ? 1 : s;
      const need = length(sub(ap, scale(ab, s))) + n.radius;
      if (need > radius) radius = need;
    }
    out.push({ a, b, radius, part: entry });
  }
  return out;
}

/** Sends the surface flags and the coarse capsules (see `CompileCraftOptions.collide`). */
export function compileCollide(batch: CommandBatch, craft: Craft): void {
  batch.allCollide('nodes', craft.nodes.map((n) => n.surface));
  batch.allCollide('beams', craft.beams.map((b) => b.surface));
  for (const s of coarseShapes(craft)) batch.addCoarseShape(s.a, s.b, s.radius, s.part);
}

/**
 * Each node's part tag (plan 016, phase 16.1): the first tree entry that lists it (joined parts
 * share their join nodes; the first listed is the parent), as one record per run of nodes with one
 * owner. Nodes no entry lists are left untagged. The core reads tags only for self-collision.
 */
export function partTags(craft: Craft): number[] {
  const owner = new Array<number>(craft.nodes.length).fill(-1);
  for (const [e, t] of craft.tree.entries()) for (const n of t.nodeOf) if (owner[n] === -1) owner[n] = e;
  return owner;
}

/** Sends `partTags` as runs (`CommandBatch.setPartTags`). */
export function compilePartTags(batch: CommandBatch, craft: Craft): void {
  const owner = partTags(craft);
  for (let i = 0; i < owner.length; ) {
    let j = i + 1;
    while (j < owner.length && owner[j] === owner[i]) j++;
    if (owner[i]! >= 0) batch.setPartTags(i, j - i, owner[i]!);
    i = j;
  }
}

/** The part tags and the self-collision mode, as `partTags` and `selfCollide` say (16.3). */
function compileSelf(batch: CommandBatch, craft: Craft, options: CompileCraftOptions): void {
  if (options.partTags ?? options.collide === true) compilePartTags(batch, craft);
  if (options.selfCollide ?? options.collide === true) batch.setSelfCollide(SELF_ON);
}

/**
 * The core's number for craft break group `group`, with `first` groups already in the world before
 * this craft's (`compileBreakGroups` skips empty groups, so they take no number).
 */
export function decouplerGroup(craft: Craft, group: number, first = 0): number {
  let id = first;
  for (let k = 0; k < group; k++) if ((craft.breakGroups ?? [])[k]!.beams.length > 0) id++;
  return id;
}

/** The craft's break groups as commands; the core numbers them from 0 in this order (13.5b). */
export function compileBreakGroups(batch: CommandBatch, craft: Craft): void {
  let id = 0;
  for (const g of craft.breakGroups ?? []) {
    if (g.beams.length === 0) continue;
    batch.addBreakGroup(g.share);
    for (let k = 0; k < g.beams.length; k += 6) batch.addGroupBeams(id, g.beams.slice(k, k + 6));
    id++;
  }
}

/**
 * Appends a craft to `batch`: `compilePart` (nodes, beams, thrusters), its structural damping rate, then, unless `segments` is
 * false, its segments, seams and tree as `CMD_ADD_SEGMENT` and `CMD_SET_NODE_SEGMENT` records, in
 * that order. Returns the core's segment number for each craft segment (for an empty world these
 * are the numbers the records get), or `null` when no segments were emitted.
 *
 * The core's tree is made from the craft's seams: from craft segment 0 (the root part's first), a
 * breadth-first walk over the seams gives every segment its parent and the seam's area and bending;
 * a segment the seams do not reach becomes a root. A core segment needs its parent to exist first,
 * so records go out in "lowest-numbered segment whose parent is already out" order; for the hopper
 * that is craft order, so the core's numbers equal the craft's. They change no physics.
 * With `rigid`, `CMD_MAKE_RIGID` records for the never-live segments follow; those do.
 */
export function compileCraft(batch: CommandBatch, craft: Craft, options: CompileCraftOptions = {}): number[] | null {
  compilePart(batch, craft);
  const rate = options.structDamp ?? STRUCT_DAMP_DEFAULT;
  if (rate !== 0 && craft.nodes.length > 0) batch.setStructDamp(0, craft.nodes.length, rate);
  if (options.breakGroups !== false) compileBreakGroups(batch, craft);
  const skins = craft.skins ?? [];
  if (options.segments === false) {
    if (skins.length > 0) throw new Error('compileCraft: solid parts need the segment commands');
    if (options.rigid) throw new Error('compileCraft: rigid needs the segment commands');
    if (options.joints !== false && (craft.joints ?? []).length > 0) throw new Error('compileCraft: hinges need the segment commands');
    if (options.aero) compileAero(batch, craft, options.requireConnectedAero, options.aero);
    if (options.hull) compileHull(batch, craft);
    if (options.collide) compileCollide(batch, craft);
    compileSelf(batch, craft, options);
    return null;
  }
  const count = craft.segments.length;
  // Tree from the seams, discovered breadth-first from segment 0 and then from any segment left over.
  const parent: (number | null)[] = new Array(count).fill(null);
  const seamOf: (number | null)[] = new Array(count).fill(null);
  const seen: boolean[] = new Array(count).fill(false);
  // A hinge (14.0) is a tree edge too, after the seams, with no seam area; its child is never made rigid with its parent.
  const hinged: boolean[] = new Array(count).fill(false);
  const joints = craft.joints ?? [];
  for (let start = 0; start < count; start++) {
    if (seen[start]) continue;
    seen[start] = true;
    const queue = [start];
    for (let head = 0; head < queue.length; head++) {
      const s = queue[head]!;
      for (const [k, seam] of craft.seams.entries()) {
        const other = seam.segmentA === s ? seam.segmentB : seam.segmentB === s ? seam.segmentA : -1;
        if (other < 0 || other >= count || seen[other]) continue;
        seen[other] = true;
        parent[other] = s;
        seamOf[other] = k;
        queue.push(other);
      }
      for (const j of joints) {
        const a = craft.nodes[j.a0]!.segment;
        const b = craft.nodes[j.b0]!.segment;
        const other = a === s ? b : b === s ? a : -1;
        if (other < 0 || other >= count || seen[other]) continue;
        seen[other] = true;
        parent[other] = s;
        hinged[other] = true;
        queue.push(other);
      }
    }
  }
  // Emit in "lowest ready segment first" order.
  const coreOf: number[] = new Array(count).fill(-1);
  let next = 0;
  for (let emitted = 0; emitted < count; emitted++) {
    let pick = -1;
    for (let s = 0; s < count; s++) {
      if (coreOf[s]! < 0 && (parent[s] === null || coreOf[parent[s]!]! >= 0)) {
        pick = s;
        break;
      }
    }
    const seam = seamOf[pick] === null ? null : craft.seams[seamOf[pick]!]!;
    batch.addSegment(
      parent[pick] === null ? NO_SEGMENT : coreOf[parent[pick]!]!,
      (craft.segments[pick]!.neverLive ? SEG_NEVER_LIVE : 0) | (craft.segments[pick]!.neverSleep ? SEG_NEVER_SLEEP : 0),
      seam?.area ?? 0,
      seam?.bending ?? 0,
    );
    coreOf[pick] = next++;
  }
  for (const [i, n] of craft.nodes.entries()) batch.setNodeSegment(i, coreOf[n.segment]!);
  if (options.rigid || skins.length > 0) {
    // In core order, so a parent's body exists before its child joins it.
    const craftOf: number[] = new Array(count);
    for (let s = 0; s < count; s++) craftOf[coreOf[s]!] = s;
    for (let c = 0; c < count; c++) {
      const s = craftOf[c]!;
      if (!craft.segments[s]!.neverLive) continue;
      const p = parent[s];
      if (p !== null && !hinged[s] && craft.segments[p]!.neverLive) batch.makeRigid(c, coreOf[p]!);
      else batch.makeRigid(c);
    }
  }
  for (const k of skins) {
    const at = pos(craft.nodes[k.nodes[0]!]!);
    batch.addShapes(coreOf[k.segment]!, [{ kind: 'hull', at, points: k.nodes.map((i) => sub(pos(craft.nodes[i]!), at)) }]);
  }
  if (options.joints !== false) {
    // In join order, so the core numbers hinges and sliders as `Craft.joints` does. The craft's
    // nodes are the world's first, and so are its joints: joint `k` is core joint `k`.
    for (const [k, j] of joints.entries()) {
      if (j.kind === 'unit') {
        batch.addWheelUnit(j.a0, j.a1, j.refA, j.b0, j.b1, j.refB, j.min, j.max);
        batch.setUnit(k, j.stiffness ?? 0, j.damping ?? 0, j.rest ?? 0, j.breakLoad ?? Infinity, j.steerMin ?? 0, j.steerMax ?? 0);
        continue;
      }
      if (j.kind !== 'slider') {
        batch.addJoint(j.a0, j.a1, j.refA, j.b0, j.b1, j.refB, j.min, j.max);
        continue;
      }
      batch.addSlider(j.a0, j.a1, j.refA, j.b0, j.b1, j.refB, j.min, j.max);
      if ((j.stiffness ?? 0) > 0 || (j.damping ?? 0) > 0) batch.setSliderSpring(k, j.stiffness ?? 0, j.damping ?? 0, j.rest ?? 0);
    }
  }
  if (options.rigid && options.wheelContact) {
    // A wheel needs its hub on a rigid body; it goes after the bodies and joints (14.3).
    for (const w of craft.wheels ?? []) {
      if (craft.segments[craft.nodes[w.a]!.segment]!.neverLive) batch.addWheel(w.a, w.b, w.radius, 0.12, 0.012);
    }
  }
  if (options.aero) compileAero(batch, craft, options.requireConnectedAero, options.aero);
  if (options.hull) compileHull(batch, craft);
  if (options.collide) compileCollide(batch, craft);
  compileSelf(batch, craft, options);
  return coreOf;
}
