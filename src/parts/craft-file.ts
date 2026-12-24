/**
 * Purpose: the craft file. A craft is saved as the parts that make it (type and generator
 * parameters), the joins between them and where the root part stands, never as nodes and beams, so
 * a file is small, readable, and builds the same craft on every machine.
 * Value: one text format that the editor, the tests and later milestones share. Saving writes one
 * canonical text (fixed key order, JavaScript's shortest round-trip numbers, two-space indent, one
 * trailing newline), so load-then-save gives the same text and a loaded craft compiles to the same
 * command bytes as the one assembled in code. Anything the file does not say exactly is refused
 * with a reason: an unknown field or part type, a later version, a bad number, a bad join.
 *
 * Layout (version 1), in this key order: `format` ("ribcage-craft"), `version` (1), `root` (a part
 * id), `place` ({x, y, z, yaw}: metres and whole 15° steps), `parts` (each {id, type, params}) and
 * `joins` (each {child, childPort, parent, parentPort, clock}). The order of parts and joins is
 * the order of nodes in the craft, so it is kept. No damage layer yet: wrecks are not saved.
 *
 * Version 2 (plan 014, phase 14.0) adds moving parts: the part types `wheel` and `chassis`, a
 * `hinge` field on a join ({min, max} in radians, either left out for the whole turn) that hinges
 * the child on an axle instead of welding it, and an `actions` list after `joins` (each {name,
 * targets}, each target {joint, mode, scale, rate, cap}, the joint named by the hinged part's id).
 * A join may instead carry a `slider` field ({min, max, stiffness, damping, rest}, every key
 * optional: limits in metres, left out for none, a spring in N/m, a damper in N·s/m and the
 * spring's rest in metres; plan 014, phase 14.2) that places the child as a hinge does but slides
 * it along the parent's axle; a servo target on it is metres.
 * Version 3 (plan 021, phase 21.4) adds rockets: the part type `decoupler`, and three lists after
 * `actions`. `tanks` (each {part, capacity, fuel}, in kilograms) makes a tank of a part's own
 * nodes, the ones it did not merge into an earlier part, its fuel shared by node mass. `feeds`
 * (each {engine, flow, tanks}: an engine part, kilograms a second at full throttle, and tank parts
 * in draw order) feeds the engine's thruster. `staging` is the staging list: each stage a list of
 * actions, {decouple} (a decoupler part) or {engine, throttle} (0 to 1).
 * Version 4 (plan 018, phase 18.5) adds the part type `custom`: a part whose params are its
 * skeleton as data (points, members, rings, patches, air elements and surface quads; `custom.ts`),
 * built with the same compiler and refused by the same budget as a generated part.
 * Version 5 (plan 023, phase 23.8) adds control parts and their actions, two lists after
 * `staging`. `controls` (each {id, type, ...}): a `gimbal` ({engine, limit, rate}: an engine part,
 * radians and rad/s), a `chute` ({at: {part, point}, spec}), an `airbrake` and a `panel` (a flap,
 * an aileron or a grid fin's lattice; each {part, hinge, ref, aft, spec}, and a panel's optional
 * `cuts`). Points are a part's own point numbers. A hinged panel lies from its hinge along `aft`
 * (from its first point towards its second, as the craft stands when built), and a positive angle
 * turns its free edge towards cross(hinge[1] - hinge[0], aft); `cuts` are the part's strip
 * elements that give the panel their area (`shortenStrip`). `controlActions` (each {name, targets},
 * each target {control, scale}, and `seconds` for a chute) are what the host sends by name: a
 * panel or airbrake target holds its angle at value times scale, a chute target opens the canopy
 * to value times scale over `seconds`. A gimbal has no action: the host steers it each step. The
 * builder is `controls.ts`.
 * Version 6 (plan 031, phase 31.7) adds `solid: true` on a tank, truss, pod, engine or chassis: the
 * part is one rigid piece that never bends or breaks, and its convex hull is what the world
 * touches. Neighbouring solid parts, pods and engines make one body.
 * A file is saved at the lowest version that says it, so a craft with no moving part is still
 * written as version 1, one with no rocket part or list as version 1 or 2, one with no custom
 * part as version 3 or lower, one with no control as version 4 or
 * lower, and one with no solid part as version 5 or lower, byte for byte as before.
 */

import { JOINT_MODES, type CraftAction, type JointMode } from './actions.ts';
import { AssemblyError, assemble, type Assembly, type AssemblyJoin, type Craft, type HingeLimits, type RootPlacement, type SliderSpec, type UnitJoinSpec } from './assemble.ts';
import { chassis, type ChassisParams } from './chassis.ts';
import { wheel, type WheelParams } from './wheel.ts';
import { armLink, rotorHub, type ArmLinkParams, type RotorHubParams } from './arm.ts';
import { catchArm, catchPin, catchTower, type CatchArmParams, type CatchPinParams, type CatchTowerParams } from './catch.ts';
import { legBracket, legCarriage, legFoot, legStrut, type LegBracketParams, type LegCarriageParams, type LegFootParams, type LegStrutParams } from './gear.ts';
import { customPart, readCustomParams, type CustomParams } from './custom.ts';
import { decoupler, type DecouplerParams } from './decoupler.ts';
import { engine, type EngineParams } from './engine.ts';
import { leg, type LegParams } from './leg.ts';
import { MATERIALS } from './material.ts';
import { shortenStrip } from './control-surface.ts';
import { SOLID_TYPES, makeSolid } from './solid.ts';
import type { Part } from './part.ts';
import { pod, type PodParams } from './pod.ts';
import { tank, type TankParams } from './tank.ts';
import { truss, type TrussParams } from './truss.ts';
import { wing, type WingParams } from './wing.ts';

export const CRAFT_FORMAT = 'ribcage-craft';
export const CRAFT_VERSION = 6;

/** Why a craft file is refused. */
export type CraftFileRefusal =
  | 'syntax'
  | 'format'
  | 'version'
  | 'shape'
  | 'unknown-field'
  | 'missing-field'
  | 'bad-value'
  | 'unknown-part-type'
  | 'bad-part'
  | 'bad-join';

export class CraftFileError extends Error {
  readonly code: CraftFileRefusal;
  constructor(code: CraftFileRefusal, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CraftFileError';
    this.code = code;
  }
}

/** A part of a craft file. `solid` (version 6) is only ever `true`, and only on a part type in `SOLID_TYPES`. */
export type CraftPartSpec = { solid?: true } & (
  | { id: string; type: 'tank'; params: TankParams }
  | { id: string; type: 'truss'; params: TrussParams }
  | { id: string; type: 'leg'; params: LegParams }
  | { id: string; type: 'engine'; params: EngineParams }
  | { id: string; type: 'pod'; params: PodParams }
  | { id: string; type: 'wing'; params: WingParams }
  | { id: string; type: 'wheel'; params: WheelParams }
  | { id: string; type: 'chassis'; params: ChassisParams }
  | { id: string; type: 'legbracket'; params: LegBracketParams }
  | { id: string; type: 'legstrut'; params: LegStrutParams }
  | { id: string; type: 'legfoot'; params: LegFootParams }
  | { id: string; type: 'legcarriage'; params: LegCarriageParams }
  | { id: string; type: 'armlink'; params: ArmLinkParams }
  | { id: string; type: 'rotorhub'; params: RotorHubParams }
  | { id: string; type: 'catchtower'; params: CatchTowerParams }
  | { id: string; type: 'catcharm'; params: CatchArmParams }
  | { id: string; type: 'catchpin'; params: CatchPinParams }
  | { id: string; type: 'decoupler'; params: DecouplerParams }
  | { id: string; type: 'custom'; params: CustomParams }
);

/** The part types a version 1 file may not use. */
const V2_TYPES: readonly string[] = ['wheel', 'chassis', 'legbracket', 'legstrut', 'legfoot', 'legcarriage', 'armlink', 'rotorhub', 'catchtower', 'catcharm', 'catchpin'];
/** The part types a version 1 or 2 file may not use. */
const V3_TYPES: readonly string[] = ['decoupler'];
/** The part types a version 1, 2 or 3 file may not use. */
const V4_TYPES: readonly string[] = ['custom'];

export type CraftPartType = CraftPartSpec['type'];

/** What a craft file says: parts, joins and the root's place. */
export interface CraftFile {
  root: string;
  place: RootPlacement;
  parts: CraftPartSpec[];
  joins: AssemblyJoin[];
  /** Named actions on the hinges (version 2); none when absent. */
  actions?: CraftAction[];
  /** Tanks, one per part (version 3); none when absent. */
  tanks?: CraftTank[];
  /** Feeds from tanks to engines (version 3); none when absent. */
  feeds?: CraftFeed[];
  /** The staging list (version 3); none when absent. */
  staging?: CraftStageAction[][];
  /** Control parts (version 5); none when absent. */
  controls?: CraftControl[];
  /** Named actions on the control parts (version 5); none when absent. */
  controlActions?: CraftControlAction[];
}

/** A point of a part: the part's id and its own point (node) number. */
export interface CraftPoint {
  part: string;
  point: number;
}

/** The chute's numbers (`ChuteSpec`, `chute.ts`). */
export interface CraftChuteSpec {
  radius: number;
  dome: number;
  line: number;
  area: number;
  nodeMass: number;
  packed: number;
  lineBreak: number;
  lineCompliance: number;
}

/** The airbrake's numbers (`AirbrakeSpec`, `airbrake.ts`). */
export interface CraftAirbrakeSpec {
  chord: number;
  nodeMass: number;
  open: number;
  rate: number;
  cap: number;
  limit: number;
}

/** A control panel's numbers (`ControlPanelSpec`, `control-surface.ts`). */
export interface CraftPanelSpec {
  chord: number;
  nodeMass: number;
  rate: number;
  cap: number;
  limit: number;
  aspect: number;
  cd0?: number;
  refArea?: number;
}

/** Where a hinged panel sits: points of one part (the hinge in order, a reference off it, and the aft direction from one point to another). */
export interface CraftHinged {
  id: string;
  part: string;
  hinge: [number, number];
  ref: number;
  aft: [number, number];
}

/** A control part (version 5). */
export type CraftControl =
  | { id: string; type: 'gimbal'; engine: string; limit: number; rate: number }
  | { id: string; type: 'chute'; at: CraftPoint; spec: CraftChuteSpec }
  | (CraftHinged & { type: 'airbrake'; spec: CraftAirbrakeSpec })
  | (CraftHinged & { type: 'panel'; spec: CraftPanelSpec; cuts?: number[] });

/** One control a control action drives (version 5). */
export interface CraftControlTarget {
  control: string;
  scale: number;
  /** A chute's opening time, seconds; a chute target only. */
  seconds?: number;
}

/** A named action on control parts (version 5). */
export interface CraftControlAction {
  name: string;
  targets: CraftControlTarget[];
}

/** A tank (version 3): the part whose own nodes hold the fuel, its capacity and the fuel it starts with, in kilograms. */
export interface CraftTank {
  part: string;
  capacity: number;
  fuel: number;
}

/** A feed (version 3): an engine part, its flow at full throttle in kg/s, and the tank parts it draws from in order. */
export interface CraftFeed {
  engine: string;
  flow: number;
  tanks: string[];
}

/** One action of a stage in a file (version 3): fire a decoupler part, or set an engine part's throttle. */
export type CraftStageAction = { decouple: string } | { engine: string; throttle: number };

/** `list` is a custom part's lists (points, members and so on), read by `readCustomParams`. */
type Kind = 'number' | 'material' | 'section' | 'boolean' | 'list';
/** One parameter of a part type: its key, what kind of value it takes, and whether it may be left out. */
export interface Field {
  key: string;
  kind: Kind;
  optional?: true;
}

const num = (key: string, optional?: true): Field => (optional === undefined ? { key, kind: 'number' } : { key, kind: 'number', optional });
const material: Field = { key: 'material', kind: 'material' };

/** The parameters of each part type, in the order they are written. */
const SCHEMAS: Readonly<Record<CraftPartType, readonly Field[]>> = {
  tank: [num('radius'), num('length'), num('ringNodes'), num('rings'), material, num('wallArea'), num('mass'), num('nodeRadius', true), num('turn', true)],
  truss: [{ key: 'section', kind: 'section' }, num('length'), num('width'), num('bays'), material, num('memberArea'), num('mass', true), num('nodeRadius', true)],
  leg: [
    num('length'),
    num('footOffset'),
    num('footSize'),
    num('mountWidth'),
    num('mountHeight'),
    material,
    num('memberArea'),
    num('mass'),
    num('sprungStiffness'),
    num('sprungStroke'),
    num('crushForce'),
    num('crushStroke'),
    num('bodyWidth', true),
    num('nodeRadius', true),
  ],
  engine: [num('ringNodes'), num('topRadius'), num('nozzleRadius'), num('height'), material, num('memberArea'), num('mass'), num('maxThrust'), num('nodeRadius', true), { key: 'nozzlePort', kind: 'boolean', optional: true }],
  pod: [num('ringNodes'), num('bottomRadius'), num('topRadius'), num('height'), num('apexRise', true), material, num('memberArea'), num('mass'), num('nodeRadius', true), num('turn', true)],
  wheel: [num('rimNodes'), num('radius'), num('axleLength'), material, num('memberArea'), num('mass'), num('rimShare', true), num('nodeRadius', true), { key: 'halfTurn', kind: 'boolean', optional: true }, num('dragArea', true)],
  chassis: [num('length'), num('width'), num('height'), num('stub'), material, num('memberArea'), num('mass'), num('nodeRadius', true), num('strutDrop', true)],
  legbracket: [num('mountWidth'), num('mountHeight'), num('offset'), num('lean'), num('hingeWidth', true), material, num('memberArea'), num('mass'), num('nodeRadius', true), num('dragArea', true), num('mirror', true)],
  legstrut: [num('hingeWidth'), num('width'), num('start'), num('end'), num('shock'), material, num('memberArea'), num('mass'), num('crushForce', true), num('crushStroke', true), num('nodeRadius', true), num('dragArea', true)],
  legfoot: [num('end'), num('shock'), num('width'), num('reach'), num('pad'), num('lean'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  legcarriage: [num('end'), num('shock'), num('width'), num('reach'), num('track'), num('stub'), material, num('memberArea'), num('mass'), num('nodeRadius', true), num('dragArea', true)],
  armlink: [num('length'), num('width'), num('height'), num('rise', true), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  rotorhub: [num('radius'), num('width'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  catchtower: [num('height'), num('width'), num('armGap'), num('hingeSpan'), num('headHalfWidth'), num('bays'), material, num('memberArea'), num('braceArea', true), num('mass'), num('nodeRadius', true), num('skin', true)],
  catcharm: [num('length'), num('width'), num('height'), num('trough'), num('bays'), num('railRadius'), material, num('memberArea'), num('webArea', true), num('mass'), num('nodeRadius', true), num('inverted', true)],
  decoupler: [num('radius'), num('height'), num('ringNodes'), material, num('memberArea'), num('mass'), num('impulse'), num('nodeRadius', true), num('turn', true)],
  custom: [material, { key: 'points', kind: 'list' }, { key: 'members', kind: 'list' }, { key: 'rings', kind: 'list', optional: true }, { key: 'patches', kind: 'list', optional: true }, { key: 'aero', kind: 'list', optional: true }, { key: 'quads', kind: 'list', optional: true }],
  catchpin: [num('mountWidth'), num('mountHeight'), num('offset'), num('tip'), num('tipRadius'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  wing: [
    num('span'),
    num('chord'),
    num('taper'),
    num('thickness', true),
    num('bays'),
    material,
    num('sparArea', true),
    num('skinArea', true),
    num('ribArea', true),
    num('mass', true),
    num('control', true),
    num('controlBays', true),
    num('controlTau', true),
    num('nodeRadius', true),
    num('mirror', true),
    num('thicknessRatio', true),
    num('control2', true),
    num('controlBays2', true),
    num('controlTau2', true),
    num('control3', true),
    num('controlBays3', true),
    num('controlTau3', true),
    num('sweep', true),
    num('dihedral', true),
    num('incidence', true),
    num('mountThickness', true),
    num('adapterLength', true),
    num('adapterArea', true),
  ],
};

/** The parameter fields of each part type, in the order a file writes them (the assembly panel builds its form from these). */
export const PART_FIELDS = SCHEMAS;
export const PART_TYPES = Object.keys(SCHEMAS) as CraftPartType[];

type Raw = Record<string, unknown>;

function isRaw(v: unknown): v is Raw {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function describe(v: unknown): string {
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return 'an array';
  if (v === null) return 'null';
  return typeof v === 'object' ? 'an object' : String(v);
}

/** Checks that `obj` has exactly the keys in `keys` (the ones in `optional` may be left out). */
function exactKeys(obj: unknown, keys: readonly string[], optional: readonly string[], where: string): Raw {
  if (!isRaw(obj)) throw new CraftFileError('shape', `${where} must be an object, not ${describe(obj)}`);
  for (const k of Object.keys(obj)) {
    if (!keys.includes(k)) throw new CraftFileError('unknown-field', `${where} has a field "${k}" that this version does not know`);
  }
  for (const k of keys) {
    if (obj[k] === undefined && !optional.includes(k)) throw new CraftFileError('missing-field', `${where} is missing "${k}"`);
  }
  return obj;
}

function finite(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new CraftFileError('bad-value', `${where} must be a finite number, not ${describe(v)}`);
  return v;
}

function text(v: unknown, where: string): string {
  if (typeof v !== 'string' || v.length === 0) throw new CraftFileError('bad-value', `${where} must be a non-empty text, not ${describe(v)}`);
  return v;
}

function readParams(type: CraftPartType, raw: unknown, where: string): Raw {
  if (type === 'custom') {
    return readCustomParams(raw, where, (code, message) => {
      throw new CraftFileError(code, message);
    }) as unknown as Raw;
  }
  const schema = SCHEMAS[type];
  const obj = exactKeys(raw, schema.map((f) => f.key), schema.filter((f) => f.optional).map((f) => f.key), where);
  const out: Raw = {};
  for (const f of schema) {
    const v = obj[f.key];
    if (v === undefined) continue;
    const at = `${where}.${f.key}`;
    if (f.kind === 'number') out[f.key] = finite(v, at);
    else if (f.kind === 'material') {
      if (typeof v !== 'string' || !Object.hasOwn(MATERIALS, v)) throw new CraftFileError('bad-value', `${at} must be one of ${Object.keys(MATERIALS).join(', ')}, not ${describe(v)}`);
      out[f.key] = v;
    } else if (f.kind === 'boolean') {
      if (typeof v !== 'boolean') throw new CraftFileError('bad-value', `${at} must be true or false, not ${describe(v)}`);
      out[f.key] = v;
    } else {
      if (v !== 'square' && v !== 'triangle') throw new CraftFileError('bad-value', `${at} must be "square" or "triangle", not ${describe(v)}`);
      out[f.key] = v;
    }
  }
  return out;
}

/** Checks a whole file's shape and values (not whether the parts build or join) and returns it in canonical order. */
function readFile(raw: unknown): CraftFile {
  if (!isRaw(raw)) throw new CraftFileError('shape', `a craft file is an object, not ${describe(raw)}`);
  if (raw.format !== CRAFT_FORMAT) throw new CraftFileError('format', `the file's format is ${describe(raw.format)}, not "${CRAFT_FORMAT}"`);
  const v = raw.version;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new CraftFileError('version', `the file's version is ${describe(v)}, not a whole number from 1`);
  if (v > CRAFT_VERSION) throw new CraftFileError('version', `the file is version ${v}, and this build reads versions up to ${CRAFT_VERSION}`);
  const v2 = v >= 2;
  const v3 = v >= 3;
  const v4 = v >= 4;
  const v5 = v >= 5;
  const keys = ['format', 'version', 'root', 'place', 'parts', 'joins', ...(v2 ? ['actions'] : []), ...(v3 ? ['tanks', 'feeds', 'staging'] : []), ...(v5 ? ['controls', 'controlActions'] : [])];
  const top = exactKeys(raw, keys, ['actions', 'tanks', 'feeds', 'staging', 'controls', 'controlActions'], 'the craft file');

  const root = text(top.root, 'root');
  const place = exactKeys(top.place, ['x', 'y', 'z', 'yaw', 'pitch'], ['pitch'], 'place');
  const placed: RootPlacement = { x: finite(place.x, 'place.x'), y: finite(place.y, 'place.y'), z: finite(place.z, 'place.z'), yaw: finite(place.yaw, 'place.yaw') };
  if (place.pitch !== undefined) placed.pitch = finite(place.pitch, 'place.pitch');

  if (!Array.isArray(top.parts)) throw new CraftFileError('shape', `parts must be a list, not ${describe(top.parts)}`);
  const parts = (top.parts as unknown[]).map((p, i): CraftPartSpec => {
    const where = `parts[${i}]`;
    const o = exactKeys(p, ['id', 'type', ...(v >= 6 ? ['solid'] : []), 'params'], ['solid'], where);
    const id = text(o.id, `${where}.id`);
    const type = o.type;
    if (typeof type !== 'string' || !PART_TYPES.includes(type as CraftPartType)) {
      throw new CraftFileError('unknown-part-type', `${where} (${id}) has the part type ${describe(type)}; the types are ${PART_TYPES.join(', ')}`);
    }
    if (!v2 && V2_TYPES.includes(type)) throw new CraftFileError('unknown-part-type', `${where} (${id}) is a ${type}, which needs version 2`);
    if (!v3 && V3_TYPES.includes(type)) throw new CraftFileError('unknown-part-type', `${where} (${id}) is a ${type}, which needs version 3`);
    if (!v4 && V4_TYPES.includes(type)) throw new CraftFileError('unknown-part-type', `${where} (${id}) is a ${type}, which needs version 4`);
    const params = readParams(type as CraftPartType, o.params, `${where}.params`);
    if (!v3 && type === 'engine' && (params as { nozzlePort?: boolean }).nozzlePort !== undefined) throw new CraftFileError('shape', `${where} (${id}) is an engine with a nozzle port, which needs version 3`);
    if (o.solid === undefined) return { id, type, params } as unknown as CraftPartSpec;
    if (o.solid !== true) throw new CraftFileError('bad-value', `${where}.solid must be true or left out, not ${describe(o.solid)}`);
    if (!SOLID_TYPES.includes(type)) throw new CraftFileError('bad-value', `${where} (${id}) is a ${type}, which cannot be solid; ${SOLID_TYPES.join(', ')} can`);
    return { id, type, solid: true, params } as unknown as CraftPartSpec;
  });

  if (!Array.isArray(top.joins)) throw new CraftFileError('shape', `joins must be a list, not ${describe(top.joins)}`);
  const joins = (top.joins as unknown[]).map((j, i): AssemblyJoin => {
    const where = `joins[${i}]`;
    const o = exactKeys(j, v2 ? ['child', 'childPort', 'parent', 'parentPort', 'clock', 'hinge', 'slider', 'unit'] : ['child', 'childPort', 'parent', 'parentPort', 'clock'], ['hinge', 'slider', 'unit'], where);
    const join: AssemblyJoin = {
      child: text(o.child, `${where}.child`),
      childPort: text(o.childPort, `${where}.childPort`),
      parent: text(o.parent, `${where}.parent`),
      parentPort: text(o.parentPort, `${where}.parentPort`),
      clock: finite(o.clock, `${where}.clock`),
    };
    if (o.hinge !== undefined) {
      const h = exactKeys(o.hinge, ['min', 'max'], ['min', 'max'], `${where}.hinge`);
      const hinge: HingeLimits = {};
      if (h.min !== undefined) hinge.min = finite(h.min, `${where}.hinge.min`);
      if (h.max !== undefined) hinge.max = finite(h.max, `${where}.hinge.max`);
      join.hinge = hinge;
    }
    if (o.slider !== undefined) {
      const keys = ['min', 'max', 'stiffness', 'damping', 'rest'] as const;
      const h = exactKeys(o.slider, [...keys], [...keys], `${where}.slider`);
      const slider: SliderSpec = {};
      for (const k of keys) if (h[k] !== undefined) slider[k] = finite(h[k], `${where}.slider.${k}`);
      join.slider = slider;
    }
    if (o.unit !== undefined) {
      const keys = ['min', 'max', 'stiffness', 'damping', 'rest', 'steerMin', 'steerMax', 'breakLoad'] as const;
      const h = exactKeys(o.unit, [...keys], [...keys], `${where}.unit`);
      const unit: UnitJoinSpec = {};
      for (const k of keys) if (h[k] !== undefined) unit[k] = finite(h[k], `${where}.unit.${k}`);
      join.unit = unit;
    }
    return join;
  });

  const file: CraftFile = { root, place: placed, parts, joins };
  if (top.actions !== undefined) {
    if (!Array.isArray(top.actions)) throw new CraftFileError('shape', `actions must be a list, not ${describe(top.actions)}`);
    file.actions = (top.actions as unknown[]).map((a, i): CraftAction => {
      const where = `actions[${i}]`;
      const o = exactKeys(a, ['name', 'targets'], [], where);
      if (!Array.isArray(o.targets)) throw new CraftFileError('shape', `${where}.targets must be a list, not ${describe(o.targets)}`);
      const targets = (o.targets as unknown[]).map((t, k) => {
        const at = `${where}.targets[${k}]`;
        const q = exactKeys(t, ['joint', 'mode', 'scale', 'rate', 'cap'], [], at);
        if (typeof q.mode !== 'string' || !JOINT_MODES.includes(q.mode as JointMode)) {
          throw new CraftFileError('bad-value', `${at}.mode must be one of ${JOINT_MODES.join(', ')}, not ${describe(q.mode)}`);
        }
        return { joint: text(q.joint, `${at}.joint`), mode: q.mode as JointMode, scale: finite(q.scale, `${at}.scale`), rate: finite(q.rate, `${at}.rate`), cap: finite(q.cap, `${at}.cap`) };
      });
      return { name: text(o.name, `${where}.name`), targets };
    });
  }
  readRocket(top, file);
  readControls(top, file);
  return file;
}

/** A whole number from 0, or a refusal. */
function index(v: unknown, where: string): number {
  const n = finite(v, where);
  if (!Number.isInteger(n) || n < 0) throw new CraftFileError('bad-value', `${where} must be a whole number from 0, not ${n}`);
  return n;
}

/** Reads a spec of numbers with exactly `keys` (those in `optional` may be left out), each above 0 unless named in `zero` (0 or more). */
function numbers<T>(raw: unknown, keys: readonly string[], optional: readonly string[], where: string, zero: readonly string[] = []): T {
  const o = exactKeys(raw, keys, optional, where);
  const out: Raw = {};
  for (const k of keys) {
    if (o[k] === undefined) continue;
    const n = finite(o[k], `${where}.${k}`);
    if (zero.includes(k) ? n < 0 : !(n > 0)) throw new CraftFileError('bad-value', `${where}.${k} must be ${zero.includes(k) ? '0 or more' : 'above 0'}, not ${n}`);
    out[k] = n;
  }
  return out as T;
}

const CHUTE_KEYS = ['radius', 'dome', 'line', 'area', 'nodeMass', 'packed', 'lineBreak', 'lineCompliance'] as const;
const AIRBRAKE_KEYS = ['chord', 'nodeMass', 'open', 'rate', 'cap', 'limit'] as const;
const PANEL_KEYS = ['chord', 'nodeMass', 'rate', 'cap', 'limit', 'aspect', 'cd0', 'refArea'] as const;

/** Reads a version 5 file's controls and control actions into `file`, checking every part and control they name. */
function readControls(top: Raw, file: CraftFile): void {
  const typeOf = new Map(file.parts.map((p) => [p.id, p.type] as const));
  const part = (v: unknown, where: string): string => {
    const id = text(v, where);
    if (!typeOf.has(id)) throw new CraftFileError('bad-value', `${where} names ${describe(id)}, which is not a part of the craft`);
    return id;
  };
  const pair = (v: unknown, where: string): [number, number] => {
    if (!Array.isArray(v) || v.length !== 2) throw new CraftFileError('shape', `${where} must be a list of two points, not ${describe(v)}`);
    const p: [number, number] = [index(v[0], `${where}[0]`), index(v[1], `${where}[1]`)];
    if (p[0] === p[1]) throw new CraftFileError('bad-value', `${where} names point ${p[0]} twice`);
    return p;
  };
  if (top.controls !== undefined) {
    if (!Array.isArray(top.controls)) throw new CraftFileError('shape', `controls must be a list, not ${describe(top.controls)}`);
    const seen = new Set<string>();
    const gimballed = new Set<string>();
    file.controls = (top.controls as unknown[]).map((c, i): CraftControl => {
      const where = `controls[${i}]`;
      if (!isRaw(c)) throw new CraftFileError('shape', `${where} must be an object, not ${describe(c)}`);
      const id = text(c.id, `${where}.id`);
      if (seen.has(id)) throw new CraftFileError('bad-value', `${where}.id: two controls are called ${id}`);
      seen.add(id);
      if (c.type === 'gimbal') {
        const o = exactKeys(c, ['id', 'type', 'engine', 'limit', 'rate'], [], where);
        const engine = part(o.engine, `${where}.engine`);
        if (typeOf.get(engine) !== 'engine') throw new CraftFileError('bad-value', `${where}.engine names ${engine}, a ${typeOf.get(engine)}, not an engine`);
        if (gimballed.has(engine)) throw new CraftFileError('bad-value', `${where}.engine: ${engine} already has a gimbal`);
        gimballed.add(engine);
        const n = numbers<{ limit: number; rate: number }>({ limit: o.limit, rate: o.rate }, ['limit', 'rate'], [], where);
        return { id, type: 'gimbal', engine, limit: n.limit, rate: n.rate };
      }
      if (c.type === 'chute') {
        const o = exactKeys(c, ['id', 'type', 'at', 'spec'], [], where);
        const at = exactKeys(o.at, ['part', 'point'], [], `${where}.at`);
        const spec = numbers<CraftChuteSpec>(o.spec, CHUTE_KEYS, [], `${where}.spec`);
        if (spec.packed > 1) throw new CraftFileError('bad-value', `${where}.spec.packed must be at most 1, not ${spec.packed}`);
        return { id, type: 'chute', at: { part: part(at.part, `${where}.at.part`), point: index(at.point, `${where}.at.point`) }, spec };
      }
      if (c.type === 'airbrake' || c.type === 'panel') {
        const panel = c.type === 'panel';
        const o = exactKeys(c, ['id', 'type', 'part', 'hinge', 'ref', 'aft', 'spec', ...(panel ? ['cuts'] : [])], ['cuts'], where);
        const hinged: CraftHinged = { id, part: part(o.part, `${where}.part`), hinge: pair(o.hinge, `${where}.hinge`), ref: index(o.ref, `${where}.ref`), aft: pair(o.aft, `${where}.aft`) };
        if (hinged.hinge.includes(hinged.ref)) throw new CraftFileError('bad-value', `${where}.ref is on the hinge`);
        if (!panel) return { ...hinged, type: 'airbrake', spec: numbers<CraftAirbrakeSpec>(o.spec, AIRBRAKE_KEYS, [], `${where}.spec`, ['open']) };
        const spec = numbers<CraftPanelSpec>(o.spec, PANEL_KEYS, ['cd0', 'refArea'], `${where}.spec`, ['cd0']);
        const out: CraftControl = { ...hinged, type: 'panel', spec };
        if (o.cuts !== undefined) {
          if (!Array.isArray(o.cuts)) throw new CraftFileError('shape', `${where}.cuts must be a list, not ${describe(o.cuts)}`);
          const cuts = (o.cuts as unknown[]).map((e, k) => index(e, `${where}.cuts[${k}]`));
          if (cuts.length === 0 || new Set(cuts).size !== cuts.length) throw new CraftFileError('bad-value', `${where}.cuts must name at least one strip, each once`);
          out.cuts = cuts;
        }
        return out;
      }
      throw new CraftFileError('bad-value', `${where}.type is ${describe(c.type)}; the control types are gimbal, chute, airbrake, panel`);
    });
  }
  if (top.controlActions !== undefined) {
    if (!Array.isArray(top.controlActions)) throw new CraftFileError('shape', `controlActions must be a list, not ${describe(top.controlActions)}`);
    const typeOfControl = new Map((file.controls ?? []).map((c) => [c.id, c.type] as const));
    const names = new Set((file.actions ?? []).map((a) => a.name));
    file.controlActions = (top.controlActions as unknown[]).map((a, i): CraftControlAction => {
      const where = `controlActions[${i}]`;
      const o = exactKeys(a, ['name', 'targets'], [], where);
      const name = text(o.name, `${where}.name`);
      if (names.has(name)) throw new CraftFileError('bad-value', `${where}.name: two actions are called ${name}`);
      names.add(name);
      if (!Array.isArray(o.targets)) throw new CraftFileError('shape', `${where}.targets must be a list, not ${describe(o.targets)}`);
      const targets = (o.targets as unknown[]).map((t, k): CraftControlTarget => {
        const at = `${where}.targets[${k}]`;
        const q = exactKeys(t, ['control', 'scale', 'seconds'], ['seconds'], at);
        const control = text(q.control, `${at}.control`);
        const type = typeOfControl.get(control);
        if (type === undefined) throw new CraftFileError('bad-value', `${at}.control names ${describe(control)}, which is not a control of the craft`);
        if (type === 'gimbal') throw new CraftFileError('bad-value', `${at}.control names ${control}, a gimbal, which the host steers itself`);
        const target: CraftControlTarget = { control, scale: finite(q.scale, `${at}.scale`) };
        if (type === 'chute') {
          if (q.seconds === undefined) throw new CraftFileError('missing-field', `${at} drives a chute and is missing "seconds"`);
          const seconds = finite(q.seconds, `${at}.seconds`);
          if (!(seconds > 0)) throw new CraftFileError('bad-value', `${at}.seconds must be above 0, not ${seconds}`);
          target.seconds = seconds;
        } else if (q.seconds !== undefined) throw new CraftFileError('unknown-field', `${at} drives a ${type}, which takes no "seconds"`);
        return target;
      });
      return { name, targets };
    });
  }
}

/** Reads a version 3 file's tanks, feeds and staging list into `file`, checking every part they name. */
function readRocket(top: Raw, file: CraftFile): void {
  const typeOf = new Map(file.parts.map((p) => [p.id, p.type] as const));
  const part = (v: unknown, where: string, type?: CraftPartType): string => {
    const id = text(v, where);
    const t = typeOf.get(id);
    if (t === undefined) throw new CraftFileError('bad-value', `${where} names ${describe(id)}, which is not a part of the craft`);
    if (type !== undefined && t !== type) throw new CraftFileError('bad-value', `${where} names ${id}, a ${t}, not a ${type}`);
    return id;
  };
  const list = (v: unknown, where: string): unknown[] => {
    if (!Array.isArray(v)) throw new CraftFileError('shape', `${where} must be a list, not ${describe(v)}`);
    return v as unknown[];
  };
  if (top.tanks !== undefined) {
    const seen = new Set<string>();
    file.tanks = list(top.tanks, 'tanks').map((t, i): CraftTank => {
      const where = `tanks[${i}]`;
      const o = exactKeys(t, ['part', 'capacity', 'fuel'], [], where);
      const id = part(o.part, `${where}.part`);
      if (seen.has(id)) throw new CraftFileError('bad-value', `${where}.part names ${id}, which already has a tank`);
      seen.add(id);
      const capacity = finite(o.capacity, `${where}.capacity`);
      const fuel = finite(o.fuel, `${where}.fuel`);
      if (!(capacity > 0)) throw new CraftFileError('bad-value', `${where}.capacity must be above 0, not ${capacity}`);
      if (!(fuel >= 0 && fuel <= capacity)) throw new CraftFileError('bad-value', `${where}.fuel must be from 0 to the capacity ${capacity}, not ${fuel}`);
      return { part: id, capacity, fuel };
    });
  }
  if (top.feeds !== undefined) {
    const tanked = new Set((file.tanks ?? []).map((t) => t.part));
    file.feeds = list(top.feeds, 'feeds').map((f, i): CraftFeed => {
      const where = `feeds[${i}]`;
      const o = exactKeys(f, ['engine', 'flow', 'tanks'], [], where);
      const engine = part(o.engine, `${where}.engine`, 'engine');
      const flow = finite(o.flow, `${where}.flow`);
      if (!(flow > 0)) throw new CraftFileError('bad-value', `${where}.flow must be above 0, not ${flow}`);
      const tanks = list(o.tanks, `${where}.tanks`).map((t, k) => {
        const at = `${where}.tanks[${k}]`;
        const id = part(t, at);
        if (!tanked.has(id)) throw new CraftFileError('bad-value', `${at} names ${id}, which has no tank`);
        return id;
      });
      if (tanks.length === 0) throw new CraftFileError('bad-value', `${where}.tanks must name at least one tank`);
      if (new Set(tanks).size !== tanks.length) throw new CraftFileError('bad-value', `${where}.tanks names a tank twice`);
      return { engine, flow, tanks };
    });
  }
  if (top.staging !== undefined) {
    file.staging = list(top.staging, 'staging').map((s, i) =>
      list(s, `staging[${i}]`).map((a, k): CraftStageAction => {
        const where = `staging[${i}][${k}]`;
        if (isRaw(a) && a.decouple !== undefined) {
          const o = exactKeys(a, ['decouple'], [], where);
          return { decouple: part(o.decouple, `${where}.decouple`, 'decoupler') };
        }
        const o = exactKeys(a, ['engine', 'throttle'], [], where);
        const engine = part(o.engine, `${where}.engine`, 'engine');
        const throttle = finite(o.throttle, `${where}.throttle`);
        if (!(throttle >= 0 && throttle <= 1)) throw new CraftFileError('bad-value', `${where}.throttle must be from 0 to 1, not ${throttle}`);
        return { engine, throttle };
      }),
    );
  }
}

/** Reads the text of a craft file and checks it. Refuses with the reason; builds nothing. */
export function parseCraft(source: string): CraftFile {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (e) {
    throw new CraftFileError('syntax', `the file is not valid JSON: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  return readFile(raw);
}

/** The lists after `joins`, in file order. */
const LISTS = ['actions', 'tanks', 'feeds', 'staging', 'controls', 'controlActions'] as const;

/** The canonical text of a craft file. Checks the file first, so it never writes what it would refuse to read. */
export function saveCraft(file: CraftFile): string {
  const version = craftVersion(file);
  const raw: Raw = { format: CRAFT_FORMAT, version, root: file.root, place: file.place, parts: file.parts, joins: file.joins };
  for (const k of LISTS) if (file[k] !== undefined) raw[k] = file[k];
  const c = readFile(raw);
  const out: Raw = { format: CRAFT_FORMAT, version, root: c.root, place: c.place, parts: c.parts, joins: c.joins };
  for (const k of LISTS) if (c[k] !== undefined) out[k] = c[k];
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * The lowest version that says the file: 6 once it has a solid part; 5 once it has a control or a control action; 4 once it has a custom part; 3 once it has a decoupler, an engine with a nozzle port,
 * a tank, a feed or a staging
 * list; else 2 once it has a wheel, a chassis, a hinge, a slider or an action; else 1.
 */
export function craftVersion(file: CraftFile): number {
  if (file.parts.some((p) => p.solid !== undefined)) return 6;
  if (file.controls !== undefined || file.controlActions !== undefined) return 5;
  if (file.parts.some((p) => V4_TYPES.includes(p.type))) return 4;
  const rocket = file.tanks !== undefined || file.feeds !== undefined || file.staging !== undefined || file.parts.some((p) => V3_TYPES.includes(p.type) || (p.type === 'engine' && p.params.nozzlePort !== undefined));
  if (rocket) return 3;
  const moving = file.actions !== undefined || file.joins.some((j) => j.hinge !== undefined || j.slider !== undefined || j.unit !== undefined) || file.parts.some((p) => V2_TYPES.includes(p.type));
  return moving ? 2 : 1;
}

/** Builds one part from its spec with its generator (the generator refuses bad parameters by throwing). */
export function buildPart(spec: CraftPartSpec): Part {
  const part = generate(spec);
  return spec.solid === true ? makeSolid(part) : part;
}

function generate(spec: CraftPartSpec): Part {
  switch (spec.type) {
    case 'tank':
      return tank(spec.params);
    case 'truss':
      return truss(spec.params);
    case 'leg':
      return leg(spec.params);
    case 'engine':
      return engine(spec.params);
    case 'pod':
      return pod(spec.params);
    case 'wing':
      return wing(spec.params);
    case 'wheel':
      return wheel(spec.params);
    case 'chassis':
      return chassis(spec.params);
    case 'legbracket':
      return legBracket(spec.params);
    case 'legstrut':
      return legStrut(spec.params);
    case 'legfoot':
      return legFoot(spec.params);
    case 'legcarriage':
      return legCarriage(spec.params);
    case 'armlink':
      return armLink(spec.params);
    case 'rotorhub':
      return rotorHub(spec.params);
    case 'catchtower':
      return catchTower(spec.params);
    case 'catcharm':
      return catchArm(spec.params);
    case 'catchpin':
      return catchPin(spec.params);
    case 'decoupler':
      return decoupler(spec.params);
    case 'custom':
      return customPart(spec.params);
  }
}

/** Builds the parts of a file with their generators. A generator that refuses its parameters refuses the file. */
export function buildAssembly(file: CraftFile): Assembly {
  const parts = file.parts.map((spec) => {
    try {
      return { id: spec.id, part: buildPart(spec) };
    } catch (e) {
      if (e instanceof Error) throw new CraftFileError('bad-part', `part ${spec.id} (${spec.type}): ${e.message}`, { cause: e });
      throw e;
    }
  });
  cutControls(file, parts);
  const assembly: Assembly = { parts, root: file.root, joins: file.joins.map((j) => ({ ...j, ...(j.hinge === undefined ? {} : { hinge: { ...j.hinge } }), ...(j.slider === undefined ? {} : { slider: { ...j.slider } }), ...(j.unit === undefined ? {} : { unit: { ...j.unit } }) })), place: { ...file.place } };
  if (file.actions !== undefined) assembly.actions = file.actions.map((a) => ({ name: a.name, targets: a.targets.map((t) => ({ ...t })) }));
  return assembly;
}

/**
 * Checks every control's points against its part, and takes each panel's area off the strips it
 * names (`cuts`): the panel's hinge width times its chord, shared evenly.
 */
function cutControls(file: CraftFile, parts: { id: string; part: Part }[]): void {
  const of = (id: string): Part => parts.find((p) => p.id === id)!.part;
  (file.controls ?? []).forEach((c, i) => {
    const where = `controls[${i}] (${c.id})`;
    const check = (id: string, points: readonly number[]): void => {
      const n = of(id).nodes.length;
      for (const p of points) if (p >= n) throw new CraftFileError('bad-value', `${where} names point ${p} of ${id}, which has ${n} points`);
    };
    if (c.type === 'chute') check(c.at.part, [c.at.point]);
    if (c.type !== 'airbrake' && c.type !== 'panel') return;
    check(c.part, [...c.hinge, c.ref, ...c.aft]);
    if (c.type !== 'panel' || c.cuts === undefined) return;
    const entry = parts.find((p) => p.id === c.part)!;
    const [a, b] = c.hinge.map((k) => entry.part.nodes[k]!);
    const area = (Math.hypot(b!.x - a!.x, b!.y - a!.y, b!.z - a!.z) * c.spec.chord) / c.cuts.length;
    for (const e of c.cuts) {
      try {
        entry.part = shortenStrip(entry.part, e, area);
      } catch (err) {
        if (err instanceof Error) throw new CraftFileError('bad-value', `${where}.cuts: ${err.message}`, { cause: err });
        throw err;
      }
    }
  });
}

export interface LoadedCraft {
  file: CraftFile;
  assembly: Assembly;
  craft: Craft;
}

/** Reads, checks, builds and assembles a craft file. Every refusal is a `CraftFileError` with its reason. */
export function loadCraft(source: string): LoadedCraft {
  const file = parseCraft(source);
  const assembly = buildAssembly(file);
  try {
    return { file, assembly, craft: assemble(assembly) };
  } catch (e) {
    if (e instanceof AssemblyError) throw new CraftFileError('bad-join', e.message, { cause: e });
    throw e;
  }
}
