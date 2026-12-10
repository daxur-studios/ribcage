/**
 * The part contract (Plan 018, phase 18.2): what a part generator promises, read beside the part it
 * returns. A CAD program that draws the same part reads the same contract: the same named
 * parameters (units, limits), the same named datums (rings, mount patches, axles, wheels, thrust
 * lines) and the same mass and centre of mass. A join, a joint or a contact only ever uses a datum,
 * so two realizations of one part agree when their datums agree (see `conformance.ts`).
 *
 * The contract is computed on the host from the part the generator already returns: no generator
 * changes, so no compiled byte and no recorded hash moves. Plain arithmetic in index order, so the
 * same part always gives the same contract.
 */

import { buildPart, PART_FIELDS, type CraftPartSpec, type CraftPartType } from './craft-file.ts';
import { MATERIALS } from './material.ts';
import { partBudget, partMass, type Part, type PartBudget, type V3 } from './part.ts';
import { RING_COUNTS } from './shared.ts';

/** What kind of value a parameter takes. */
/** `list` is a custom part's list of points, members, rings, patches, air elements or quads (`custom.ts`). */
export type ParamKind = 'number' | 'material' | 'section' | 'boolean' | 'list';

/**
 * One declared parameter: its name, unit, limits and meaning. The limits here are the ones the
 * generator refuses on its own; a value inside them can still be refused by the part budget (node
 * mass ratio, substeps, aero rate, the gap rule) or by a rule that ties two parameters together,
 * which `meaning` states.
 */
export interface ParamDecl {
  key: string;
  kind: ParamKind;
  /** SI unit (`m`, `m^2`, `kg`, `N`, `N/m`, `N s`, `deg`), `count`, `7.5 deg units`, `share` or `flag`; empty for a material or a section. */
  unit: string;
  optional: boolean;
  /** Lowest value; `minOpen` true means the value must be above it. */
  min?: number;
  minOpen?: boolean;
  /** Highest value; `maxOpen` true means the value must be below it. */
  max?: number;
  maxOpen?: boolean;
  integer?: boolean;
  /** The only values allowed (ring counts, a 0 or 1 flag, a material, a section). */
  choices?: readonly (number | string)[];
  meaning: string;
}

/** What a datum is: where a part joins, hinges, rolls or pushes. */
export type DatumKind = 'ring' | 'patch' | 'axle' | 'wheel' | 'thrust';

/**
 * A named frame both realizations must agree on, in the part's own frame (metres, y up).
 * - `ring`: a weld ring. `origin` its centre, `axis` out of the part through it, `size` its radius.
 * - `patch`: a mount patch. `origin` the mean of its four nodes, `axis` its normal pointing away from the centre of mass, `size` its diagonal.
 * - `axle`: a hinge or slider axle. `origin` node `a`, `axis` from `a` to `b`, `size` its length; the third node is the reference.
 * - `wheel`: `origin` the hub's middle, `axis` the hub from `a` to `b`, `size` the rolling radius.
 * - `thrust`: `origin` the tail node, `axis` the push direction (tail to head), `size` the maximum thrust in newtons.
 */
export interface Datum {
  id: string;
  kind: DatumKind;
  origin: V3;
  axis: V3;
  size: number;
  /** The part's node indices the datum stands on. */
  nodes: readonly number[];
}

/** What the part touches the world with. */
export interface PartContacts {
  /** Nodes and members of the outer skin (they collide with other craft and the ground). */
  surfaceNodes: number;
  surfaceBeams: number;
  /** The coarse capsule, or null. */
  capsule: { a: V3; b: V3; radius: number } | null;
  /** Hull triangles and compartments for the water (0 for a part with no hull). */
  hullTriangles: number;
  compartments: number;
  /** Wheels that meet the ground as true circles. */
  wheels: number;
  /** Smallest and largest node collision radius, metres. */
  nodeRadius: { min: number; max: number };
  /** The box round the nodes, metres. */
  bounds: { min: V3; max: V3 };
}

/** A part's contract: what a generator promises beside the part it returns. */
export interface PartContract {
  type: string;
  /** The declared parameters, in the order a craft file writes them. */
  params: readonly ParamDecl[];
  /** The values this part was built from. */
  values: Readonly<Record<string, unknown>>;
  datums: Datum[];
  /** Kilograms: the node masses added in index order (`partMass`). */
  mass: number;
  centreOfMass: V3;
  contacts: PartContacts;
  budget: PartBudget;
}

type Limits = Partial<Pick<ParamDecl, 'min' | 'minOpen' | 'max' | 'maxOpen' | 'integer' | 'choices'>>;
type Decl = readonly [unit: string, meaning: string, limits?: Limits];

const POS: Limits = { min: 0, minOpen: true };
const FLAG: Limits = { choices: [0, 1] };
const RING: Limits = { choices: RING_COUNTS };
const SHARE_OPEN: Limits = { min: 0, max: 1, maxOpen: true };
const TURN: Limits = { integer: true };

/** Keys that mean the same in every part type. */
const COMMON: Readonly<Record<string, Decl>> = {
  material: ['', 'the members\' material'],
  memberArea: ['m^2', 'cross-section area of every member', POS],
  mass: ['kg', 'stated total mass, at least the members\' own', POS],
  nodeRadius: ['m', 'collision radius of each node (default 0.05)', POS],
  ringNodes: ['count', 'nodes in each ring', RING],
  turn: ['7.5 deg units', 'turns the ring points about the axis; a multiple of 15 or 22.5 degrees (default 0)', TURN],
  dragArea: ['m^2', 'drag area (C_D times frontal area) of one declared station, instead of the bounding-cylinder fallback', POS],
};

/** Per-type keys, and per-type meanings of common keys where they differ. */
const TYPED: Readonly<Record<CraftPartType, Readonly<Record<string, Decl>>>> = {
  tank: {
    radius: ['m', 'ring radius', POS],
    length: ['m', 'bottom ring to top ring', POS],
    rings: ['count', 'rings, one bay between each two', { integer: true, min: 2 }],
    wallArea: ['m^2', 'cross-section area of each wall member', POS],
  },
  truss: {
    section: ['', 'square or equilateral triangle'],
    length: ['m', 'bottom ring to top ring', POS],
    width: ['m', 'side of the section', POS],
    bays: ['count', 'bays along the truss', { integer: true, min: 1 }],
    mass: ['kg', 'stated total mass, at least the members\' own; left out, the members\' own mass', POS],
  },
  leg: {
    length: ['m', 'mount centre to foot centre', POS],
    footOffset: ['m', 'how far out from the mount the foot centre is, under the length', POS],
    footSize: ['m', 'side of the square foot', POS],
    mountWidth: ['m', 'mount patch width along the wall tangent', POS],
    mountHeight: ['m', 'mount patch height along the tank axis', POS],
    sprungStiffness: ['N/m', 'spring constant of the sprung bay', POS],
    sprungStroke: ['m', 'spring travel at the crush force', POS],
    crushForce: ['N', 'force along the leg at which the crush bay gives way', POS],
    crushStroke: ['m', 'how far the crush bay shortens before it breaks', POS],
    bodyWidth: ['m', 'side of the soft bays\' section (default: the largest of the mount and foot sides)', POS],
  },
  engine: {
    topRadius: ['m', 'radius of the top ring, where it joins what is above', POS],
    nozzleRadius: ['m', 'radius of the nozzle ring', POS],
    height: ['m', 'nozzle ring to top ring', POS],
    maxThrust: ['N', 'maximum thrust', POS],
    nozzlePort: ['flag', 'true adds a weld ring at the nozzle, so a decoupler can hang below'],
  },
  pod: {
    bottomRadius: ['m', 'radius of the bottom ring, where it joins what is below', POS],
    topRadius: ['m', 'radius of the top ring', POS],
    height: ['m', 'bottom ring to top ring', POS],
    apexRise: ['m', 'apex height above the top ring (default half the top radius)', POS],
  },
  wing: {
    span: ['m', 'root rib to tip', POS],
    chord: ['m', 'root chord', POS],
    taper: ['share', 'tip chord over root chord', { min: 0, minOpen: true, max: 1 }],
    thickness: ['m', 'thickness, the same along the span; give this or thicknessRatio', POS],
    thicknessRatio: ['share', 'thickness as a share of the local chord; give this or thickness', { min: 0, minOpen: true, max: 0.5 }],
    bays: ['count', 'rib bays', { integer: true, min: 1 }],
    sparArea: ['m^2', 'area of each of the four spars (default 4e-4)', POS],
    skinArea: ['m^2', 'area of every skin diagonal, and the ribs unless ribArea is set (default 6e-5)', POS],
    ribArea: ['m^2', 'area of the rib members (default the skin area)', POS],
    mass: ['kg', 'stated total mass, at least the members\' own; left out, the members\' own mass', POS],
    control: ['count', 'control kind of the outermost group: 0 none, 1 aileron, 2 elevator, 3 rudder, 4 flap', { integer: true, min: 0, max: 4 }],
    controlBays: ['count', 'outermost bays that carry it (default 1), at most the bays', { integer: true, min: 1 }],
    controlTau: ['share', 'flap effectiveness (default 0.5)', { min: 0, minOpen: true, max: 1 }],
    control2: ['count', 'a second group, inboard of the first: its kind', { integer: true, min: 0, max: 4 }],
    controlBays2: ['count', 'the second group\'s bays', { integer: true, min: 1 }],
    controlTau2: ['share', 'the second group\'s effectiveness', { min: 0, minOpen: true, max: 1 }],
    control3: ['count', 'a third group, inboard of the second: its kind', { integer: true, min: 0, max: 4 }],
    controlBays3: ['count', 'the third group\'s bays', { integer: true, min: 1 }],
    controlTau3: ['share', 'the third group\'s effectiveness', { min: 0, minOpen: true, max: 1 }],
    sweep: ['deg', 'leading-edge sweep back (default 0)', { min: -60, max: 60 }],
    dihedral: ['deg', 'dihedral (default 0); needs a root adapter', { min: -30, max: 30 }],
    incidence: ['deg', 'incidence, nose up (default 0); needs a root adapter', { min: -20, max: 20 }],
    mountThickness: ['m', 'width of the wall it stands on: adds the root adapter', POS],
    adapterLength: ['m', 'root adapter length (default 0.3 of the root chord); needs a mount thickness', POS],
    adapterArea: ['m^2', 'adapter member area (default four times the spar area); needs a mount thickness', POS],
    mirror: ['flag', '1 for the left-hand wing, its span along -x', FLAG],
  },
  wheel: {
    rimNodes: ['count', 'nodes in the rim', RING],
    radius: ['m', 'rim ring radius (the rolling radius adds the node radius)', POS],
    axleLength: ['m', 'between the two axle nodes', POS],
    mass: ['kg', 'stated mass of the whole wheel, mostly on the rim', POS],
    rimShare: ['share', 'share of the mass on the rim (default 0.8)', { min: 0, minOpen: true, max: 1, maxOpen: true }],
    halfTurn: ['flag', 'turn the rim half a node step so it rests on two nodes (default true)'],
  },
  chassis: {
    length: ['m', 'length along x', POS],
    width: ['m', 'width between the axle corners along z', POS],
    height: ['m', 'height along y', POS],
    stub: ['m', 'each axle stub outside its corner: the wheel\'s axle length', POS],
    mass: ['kg', 'stated mass', POS],
    strutDrop: ['m', 'adds a wheel-unit strut line at each corner reaching this far below it', POS],
  },
  legbracket: {
    mountWidth: ['m', 'patch width along the wall tangent', POS],
    mountHeight: ['m', 'patch height along the wall axis', POS],
    offset: ['m', 'how far outward of the patch the hinge pins sit', POS],
    lean: ['share', 'sine of the deployed strut\'s angle from straight down', { min: 0, max: 1, maxOpen: true }],
    hingeWidth: ['m', 'between the hinge pins (default the mount width)', POS],
    mirror: ['flag', '1 rakes and folds the leg the other way along the wall axis', FLAG],
  },
  legstrut: {
    hingeWidth: ['m', 'between the hinge pins: the bracket\'s hinge width', POS],
    width: ['m', 'side of the square section', POS],
    start: ['m', 'where the shaft starts along the strut', POS],
    end: ['m', 'where the shock axle starts along the strut, past the start', POS],
    shock: ['m', 'shock axle length: slider travel plus the foot\'s overlap', POS],
    crushForce: ['N', 'force at which a crush bay in the shaft gives way, 0 for none'],
    crushStroke: ['m', 'how far the crush bay shortens before it lets go (with a crush force)'],
  },
  legfoot: {
    end: ['m', 'where the shock axle starts along the strut (the strut\'s end)'],
    shock: ['m', 'shock axle length (the strut\'s)', POS],
    width: ['m', 'the strut\'s section side', POS],
    reach: ['m', 'pad centre past the shock axle\'s end', POS],
    pad: ['m', 'side of the square pad', POS],
    lean: ['share', 'sine of the deployed strut\'s angle from straight down, so the pad lies flat', { min: 0, max: 1, maxOpen: true }],
  },
  legcarriage: {
    end: ['m', 'where the shock axle starts along the strut (the strut\'s end)'],
    shock: ['m', 'shock axle length (the strut\'s)', POS],
    width: ['m', 'the strut\'s section side', POS],
    reach: ['m', 'wheel axle past the shock axle\'s end', POS],
    track: ['m', 'between the two wheels\' inboard hub nodes', POS],
    stub: ['m', 'each hub stub', POS],
  },
  armlink: {
    length: ['m', 'between the pin pairs along x', POS],
    width: ['m', 'between the two pins of a pair along z', POS],
    height: ['m', 'height of the top edge', POS],
    rise: ['m', 'pin line above the lowest nodes (default 0)'],
  },
  rotorhub: {
    radius: ['m', 'blade length from the shaft', POS],
    width: ['m', 'between the shaft\'s two pins along z', POS],
  },
  catchtower: {
    height: ['m', 'hinge axles\' middle above the ground', POS],
    width: ['m', 'side of the square column', POS],
    armGap: ['m', 'half the distance between the two hinge lines', POS],
    hingeSpan: ['m', 'hinge axle length along y, and the head\'s height', POS],
    headHalfWidth: ['m', 'half the head\'s width, at least the arm gap plus the arm width', POS],
    bays: ['count', 'column bays', { integer: true, min: 1 }],
    memberArea: ['m^2', 'section area of the legs and head frame (the load-carrying chords)', POS],
    braceArea: ['m^2', 'section area of the bracing (default the chord area)'],
    skin: ['flag', '1 makes every node and member skin, so other craft hit the lattice (default 0)'],
  },
  catcharm: {
    length: ['m', 'along z from the hinge axle', POS],
    width: ['m', 'outboard of the hinge axle along x', POS],
    height: ['m', 'arm height and hinge axle length: the tower\'s hinge span', POS],
    trough: ['m', 'rail floor below the rail lips', POS],
    bays: ['count', 'bays along the arm', { integer: true, min: 1 }],
    railRadius: ['m', 'collision radius of the rail\'s three lines', POS],
    memberArea: ['m^2', 'section area of the chords (lips, floor line, hinge edge)', POS],
    webArea: ['m^2', 'section area of the webs (default the chord area)'],
    inverted: ['flag', 'non-zero builds the mirror-image arm'],
  },
  catchpin: {
    mountWidth: ['m', 'mount patch width along the wall tangent', POS],
    mountHeight: ['m', 'mount patch height along the wall axis', POS],
    offset: ['m', 'how far out of the wall the pin tip sits', POS],
    tip: ['m', 'length of the pin tip', POS],
    tipRadius: ['m', 'collision radius of the pin tip', POS],
  },
  decoupler: {
    radius: ['m', 'ring radius', POS],
    height: ['m', 'bottom ring to top ring', POS],
    impulse: ['N s', 'push on each side when it fires (0 for none)', { min: 0 }],
  },
  custom: {
    material: ["", "the members' material unless a member names its own"],
    points: ['', 'the nodes in order, each {id, at [x, y, z] in m, mass in kg, radius?, segment?, surface?}'],
    members: ['', 'the beams, each {a, b (point ids), area in m^2, material?, zeta?, surface?}'],
    rings: ['', 'weld rings, each {id, points in order round the ring}; flat, round and evenly spaced to 1 mm'],
    patches: ['', 'mount patches, each {id, four points: a pair, then the pair beside it}; flat to 1 mm'],
    aero: ['', 'air elements, each {kind station, strip or plate, segment, five coef, nodes {point, weight}, frame points, control?}'],
    quads: ['', 'surface quads of four points, held to the gap rule'],
  },
};

const PARAMS: Readonly<Record<CraftPartType, readonly ParamDecl[]>> = Object.fromEntries(
  (Object.keys(PART_FIELDS) as CraftPartType[]).map((type) => [
    type,
    PART_FIELDS[type].map((f): ParamDecl => {
      const d = TYPED[type][f.key] ?? COMMON[f.key];
      if (d === undefined) throw new Error(`the ${type} parameter ${f.key} has no declaration`);
      const [unit, meaning, limits] = d;
      const decl: ParamDecl = { key: f.key, kind: f.kind, unit, optional: f.optional === true, meaning, ...limits };
      if (f.kind === 'material') decl.choices = Object.keys(MATERIALS);
      if (f.kind === 'section') decl.choices = ['square', 'triangle'];
      return decl;
    }),
  ]),
) as unknown as Record<CraftPartType, readonly ParamDecl[]>;

/** The declared parameters of a part type, in the order a craft file writes them. */
export function partParams(type: CraftPartType): readonly ParamDecl[] {
  return PARAMS[type];
}

/** Why a value breaks its declaration, or null when it keeps it. */
export function paramProblem(decl: ParamDecl, value: unknown): string | null {
  if (value === undefined) return decl.optional ? null : `${decl.key} is missing`;
  if (decl.kind === 'list') return Array.isArray(value) ? null : `${decl.key} must be a list`;
  if (decl.kind === 'boolean') return typeof value === 'boolean' ? null : `${decl.key} must be true or false`;
  if (decl.choices !== undefined) return decl.choices.includes(value as number | string) ? null : `${decl.key} must be one of ${decl.choices.join(', ')}, not ${String(value)}`;
  if (typeof value !== 'number' || !Number.isFinite(value)) return `${decl.key} must be a finite number`;
  if (decl.integer === true && !Number.isInteger(value)) return `${decl.key} must be a whole number, not ${value}`;
  if (decl.min !== undefined && (decl.minOpen === true ? !(value > decl.min) : !(value >= decl.min))) return `${decl.key} must be ${decl.minOpen === true ? 'above' : 'at least'} ${decl.min}, not ${value}`;
  if (decl.max !== undefined && (decl.maxOpen === true ? !(value < decl.max) : !(value <= decl.max))) return `${decl.key} must be ${decl.maxOpen === true ? 'below' : 'at most'} ${decl.max}, not ${value}`;
  return null;
}

const sub = (p: V3, q: V3): V3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const dot = (p: V3, q: V3): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p: V3, q: V3): V3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
function unit(v: V3): V3 {
  const l = Math.sqrt(dot(v, v));
  return l === 0 ? [0, 0, 0] : [v[0] / l + 0, v[1] / l + 0, v[2] / l + 0];
}

/** The centre of mass in the part's frame: node positions weighted by mass, added in index order. */
export function centreOfMass(part: Part): V3 {
  let m = 0;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const n of part.nodes) {
    m += n.mass;
    x += n.mass * n.x;
    y += n.mass * n.y;
    z += n.mass * n.z;
  }
  return m === 0 ? [0, 0, 0] : [x / m, y / m, z / m];
}

/** The datums a part stands on: rings, patches, axles, wheels and thrust lines, in that order and each in the part's own order. */
export function partDatums(part: Part, com: V3 = centreOfMass(part)): Datum[] {
  const at = (i: number): V3 => {
    const n = part.nodes[i];
    if (n === undefined) throw new Error(`a ${part.type} datum names node ${i}, which does not exist`);
    return [n.x, n.y, n.z];
  };
  const out: Datum[] = [];
  for (const r of part.rings) out.push({ id: r.id, kind: 'ring', origin: r.centre, axis: r.axis, size: r.radius, nodes: r.nodes });
  for (const p of part.patches) {
    const [a, b, c, d] = p.nodes.map(at) as [V3, V3, V3, V3];
    const origin: V3 = [(a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4, (a[2] + b[2] + c[2] + d[2]) / 4];
    let normal = unit(cross(sub(b, a), sub(c, a)));
    if (dot(normal, sub(origin, com)) < 0) normal = [-normal[0] + 0, -normal[1] + 0, -normal[2] + 0];
    out.push({ id: p.id, kind: 'patch', origin, axis: normal, size: Math.sqrt(dot(sub(c, a), sub(c, a))), nodes: p.nodes });
  }
  for (const x of part.axles ?? []) {
    const a = at(x.a);
    const d = sub(at(x.b), a);
    out.push({ id: x.id, kind: 'axle', origin: a, axis: unit(d), size: Math.sqrt(dot(d, d)), nodes: [x.a, x.b, x.ref] });
  }
  (part.wheels ?? []).forEach((w, k) => {
    const a = at(w.a);
    const b = at(w.b);
    out.push({ id: `wheel${k}`, kind: 'wheel', origin: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], axis: unit(sub(b, a)), size: w.radius, nodes: [w.a, w.b] });
  });
  part.thrusters.forEach((t, k) => {
    out.push({ id: `thrust${k}`, kind: 'thrust', origin: at(t.tail), axis: unit(sub(at(t.head), at(t.tail))), size: t.maxThrust, nodes: [t.tail, t.head] });
  });
  return out;
}

/** What a part touches the world with. */
export function partContacts(part: Part): PartContacts {
  let surfaceNodes = 0;
  let rMin = Infinity;
  let rMax = 0;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const n of part.nodes) {
    if (n.surface) surfaceNodes++;
    if (n.radius < rMin) rMin = n.radius;
    if (n.radius > rMax) rMax = n.radius;
    const p = [n.x, n.y, n.z];
    for (let i = 0; i < 3; i++) {
      if (p[i]! < lo[i]!) lo[i] = p[i]!;
      if (p[i]! > hi[i]!) hi[i] = p[i]!;
    }
  }
  if (part.nodes.length === 0) rMin = 0;
  let surfaceBeams = 0;
  for (const b of part.beams) if (b.surface) surfaceBeams++;
  return {
    surfaceNodes,
    surfaceBeams,
    capsule: part.capsule === null ? null : { a: part.capsule.a, b: part.capsule.b, radius: part.capsule.radius },
    hullTriangles: part.hull.length,
    compartments: part.compartments.length,
    wheels: (part.wheels ?? []).length,
    nodeRadius: { min: rMin, max: rMax },
    bounds: { min: lo as unknown as V3, max: hi as unknown as V3 },
  };
}

/** The contract of a part built from `values`, read off the part itself. */
export function contractOf(type: string, params: readonly ParamDecl[], values: Readonly<Record<string, unknown>>, part: Part): PartContract {
  const centre = centreOfMass(part);
  return { type, params, values, datums: partDatums(part, centre), mass: partMass(part), centreOfMass: centre, contacts: partContacts(part), budget: partBudget(part) };
}

/** Builds a part with its generator and returns it with its contract. The part is the generator's own, unchanged. */
export function generatePart(spec: CraftPartSpec): { part: Part; contract: PartContract } {
  const part = buildPart(spec);
  return { part, contract: contractOf(spec.type, PARAMS[spec.type], spec.params as unknown as Record<string, unknown>, part) };
}
