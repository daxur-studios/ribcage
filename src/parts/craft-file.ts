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
 * A file is saved at the lowest version that says it, so a craft with no moving part is still
 * written as version 1, byte for byte as before.
 */

import { JOINT_MODES, type CraftAction, type JointMode } from './actions.ts';
import { AssemblyError, assemble, type Assembly, type AssemblyJoin, type Craft, type HingeLimits, type RootPlacement, type SliderSpec } from './assemble.ts';
import { chassis, type ChassisParams } from './chassis.ts';
import { wheel, type WheelParams } from './wheel.ts';
import { armLink, rotorHub, type ArmLinkParams, type RotorHubParams } from './arm.ts';
import { unitCarrier, unitKnuckle, type UnitCarrierParams, type UnitKnuckleParams } from './unit.ts';
import { catchArm, catchPin, catchTower, type CatchArmParams, type CatchPinParams, type CatchTowerParams } from './catch.ts';
import { legBracket, legCarriage, legFoot, legStrut, type LegBracketParams, type LegCarriageParams, type LegFootParams, type LegStrutParams } from './gear.ts';
import { engine, type EngineParams } from './engine.ts';
import { leg, type LegParams } from './leg.ts';
import { MATERIALS } from './material.ts';
import type { Part } from './part.ts';
import { pod, type PodParams } from './pod.ts';
import { tank, type TankParams } from './tank.ts';
import { truss, type TrussParams } from './truss.ts';
import { wing, type WingParams } from './wing.ts';

export const CRAFT_FORMAT = 'ribcage-craft';
export const CRAFT_VERSION = 2;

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

export type CraftPartSpec =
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
  | { id: string; type: 'unitknuckle'; params: UnitKnuckleParams }
  | { id: string; type: 'unitcarrier'; params: UnitCarrierParams }
  | { id: string; type: 'armlink'; params: ArmLinkParams }
  | { id: string; type: 'rotorhub'; params: RotorHubParams }
  | { id: string; type: 'catchtower'; params: CatchTowerParams }
  | { id: string; type: 'catcharm'; params: CatchArmParams }
  | { id: string; type: 'catchpin'; params: CatchPinParams };

/** The part types a version 1 file may not use. */
const V2_TYPES: readonly string[] = ['wheel', 'chassis', 'legbracket', 'legstrut', 'legfoot', 'legcarriage', 'unitknuckle', 'unitcarrier', 'armlink', 'rotorhub', 'catchtower', 'catcharm', 'catchpin'];

export type CraftPartType = CraftPartSpec['type'];

/** What a craft file says: parts, joins and the root's place. */
export interface CraftFile {
  root: string;
  place: RootPlacement;
  parts: CraftPartSpec[];
  joins: AssemblyJoin[];
  /** Named actions on the hinges (version 2); none when absent. */
  actions?: CraftAction[];
}

type Kind = 'number' | 'material' | 'section' | 'boolean';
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
  engine: [num('ringNodes'), num('topRadius'), num('nozzleRadius'), num('height'), material, num('memberArea'), num('mass'), num('maxThrust'), num('nodeRadius', true)],
  pod: [num('ringNodes'), num('bottomRadius'), num('topRadius'), num('height'), num('apexRise', true), material, num('memberArea'), num('mass'), num('nodeRadius', true), num('turn', true)],
  wheel: [num('rimNodes'), num('radius'), num('axleLength'), material, num('memberArea'), num('mass'), num('rimShare', true), num('nodeRadius', true), { key: 'halfTurn', kind: 'boolean', optional: true }],
  chassis: [num('length'), num('width'), num('height'), num('stub'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  legbracket: [num('mountWidth'), num('mountHeight'), num('offset'), num('lean'), num('hingeWidth', true), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  legstrut: [num('hingeWidth'), num('width'), num('start'), num('end'), num('shock'), material, num('memberArea'), num('mass'), num('crushForce', true), num('crushStroke', true), num('nodeRadius', true)],
  legfoot: [num('end'), num('shock'), num('width'), num('reach'), num('pad'), num('lean'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  legcarriage: [num('end'), num('shock'), num('width'), num('reach'), num('track'), num('stub'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  unitknuckle: [num('height'), num('offset'), num('drop'), num('shock'), num('width'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  unitcarrier: [num('offset'), num('drop'), num('shock'), num('width'), num('reach'), num('stub'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  armlink: [num('length'), num('width'), num('height'), num('rise', true), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  rotorhub: [num('radius'), num('width'), material, num('memberArea'), num('mass'), num('nodeRadius', true)],
  catchtower: [num('height'), num('width'), num('armGap'), num('hingeSpan'), num('headHalfWidth'), num('bays'), material, num('memberArea'), num('braceArea', true), num('mass'), num('nodeRadius', true)],
  catcharm: [num('length'), num('width'), num('height'), num('trough'), num('bays'), num('railRadius'), material, num('memberArea'), num('webArea', true), num('mass'), num('nodeRadius', true), num('inverted', true)],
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
  const top = exactKeys(raw, v2 ? ['format', 'version', 'root', 'place', 'parts', 'joins', 'actions'] : ['format', 'version', 'root', 'place', 'parts', 'joins'], ['actions'], 'the craft file');

  const root = text(top.root, 'root');
  const place = exactKeys(top.place, ['x', 'y', 'z', 'yaw', 'pitch'], ['pitch'], 'place');
  const placed: RootPlacement = { x: finite(place.x, 'place.x'), y: finite(place.y, 'place.y'), z: finite(place.z, 'place.z'), yaw: finite(place.yaw, 'place.yaw') };
  if (place.pitch !== undefined) placed.pitch = finite(place.pitch, 'place.pitch');

  if (!Array.isArray(top.parts)) throw new CraftFileError('shape', `parts must be a list, not ${describe(top.parts)}`);
  const parts = (top.parts as unknown[]).map((p, i): CraftPartSpec => {
    const where = `parts[${i}]`;
    const o = exactKeys(p, ['id', 'type', 'params'], [], where);
    const id = text(o.id, `${where}.id`);
    const type = o.type;
    if (typeof type !== 'string' || !PART_TYPES.includes(type as CraftPartType)) {
      throw new CraftFileError('unknown-part-type', `${where} (${id}) has the part type ${describe(type)}; the types are ${PART_TYPES.join(', ')}`);
    }
    if (!v2 && V2_TYPES.includes(type)) throw new CraftFileError('unknown-part-type', `${where} (${id}) is a ${type}, which needs version 2`);
    const params = readParams(type as CraftPartType, o.params, `${where}.params`);
    return { id, type, params } as unknown as CraftPartSpec;
  });

  if (!Array.isArray(top.joins)) throw new CraftFileError('shape', `joins must be a list, not ${describe(top.joins)}`);
  const joins = (top.joins as unknown[]).map((j, i): AssemblyJoin => {
    const where = `joins[${i}]`;
    const o = exactKeys(j, v2 ? ['child', 'childPort', 'parent', 'parentPort', 'clock', 'hinge', 'slider'] : ['child', 'childPort', 'parent', 'parentPort', 'clock'], ['hinge', 'slider'], where);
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
  return file;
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

/** The canonical text of a craft file. Checks the file first, so it never writes what it would refuse to read. */
export function saveCraft(file: CraftFile): string {
  const version = craftVersion(file);
  const raw: Raw = { format: CRAFT_FORMAT, version, root: file.root, place: file.place, parts: file.parts, joins: file.joins };
  if (file.actions !== undefined) raw.actions = file.actions;
  const c = readFile(raw);
  const out: Raw = { format: CRAFT_FORMAT, version, root: c.root, place: c.place, parts: c.parts, joins: c.joins };
  if (c.actions !== undefined) out.actions = c.actions;
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** The lowest version that says the file: 2 once it has a wheel, a chassis, a hinge, a slider or an action, else 1. */
export function craftVersion(file: CraftFile): number {
  const moving = file.actions !== undefined || file.joins.some((j) => j.hinge !== undefined || j.slider !== undefined) || file.parts.some((p) => V2_TYPES.includes(p.type));
  return moving ? 2 : 1;
}

function buildPart(spec: CraftPartSpec): Part {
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
    case 'unitknuckle':
      return unitKnuckle(spec.params);
    case 'unitcarrier':
      return unitCarrier(spec.params);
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
  const assembly: Assembly = { parts, root: file.root, joins: file.joins.map((j) => ({ ...j, ...(j.hinge === undefined ? {} : { hinge: { ...j.hinge } }), ...(j.slider === undefined ? {} : { slider: { ...j.slider } }) })), place: { ...file.place } };
  if (file.actions !== undefined) assembly.actions = file.actions.map((a) => ({ name: a.name, targets: a.targets.map((t) => ({ ...t })) }));
  return assembly;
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
