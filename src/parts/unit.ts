/**
 * Purpose: the wheel unit (plan 014, phase 14.6): a knuckle on a vertical steering hinge, a carrier
 * slid down the knuckle's shock axle on a spring and damper, and a wheel hinged on the carrier's hub.
 * `unitFragment` returns the three parts, their joins and their action targets; `unitRoverCraftFile`
 * builds a four-unit rover on the chassis.
 * Value: a rover with real suspension and steering is a few numbers in a craft file, and the
 * `throttle`, `brake` and `steer` actions work it, so no host wires a joint by hand.
 *
 * Frames. The knuckle's steering pins run up the +y axis from the chassis corner (its height is the
 * chassis's) with the reference outboard along +z; its shock axle hangs down from the pins at
 * z = `offset` (the wheel's plane). The carrier is written in the knuckle's frame on that axle,
 * built extended, so a slide of zero is the built pose and compressing is negative. The hub axle
 * lies along z across the carrier's foot, its inboard node first.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`).
 */

import type { ActionTarget, CraftAction } from './actions.ts';
import type { AssemblyJoin } from './assemble.ts';
import type { CraftFile, CraftPartSpec } from './craft-file.ts';
import type { MaterialId } from './material.ts';
import { ZETA_STRUCTURE, emptyPart, type Part } from './part.ts';
import { DEFAULT_NODE_RADIUS, distributeMass, requirePositive } from './shared.ts';
import type { RoverParams } from './rover.ts';

export interface UnitKnuckleParams {
  /** Length of the steering pins (the chassis's height) in metres. */
  height: number;
  /** How far outboard the wheel's plane and the shock axle are from the steering pins, in metres. */
  offset: number;
  /** Where the shock axle starts below the pins, and its length, in metres. */
  drop: number;
  shock: number;
  /** Section across the shock axle in metres. */
  width: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  nodeRadius?: number;
}

/** Nodes: pins 0 (low) and 1 (high), the reference 2 at the shock axle's top, the shock axle 3 to 4 (down) and its reference 5. Ports: `steer`, `shock`. One never-live segment. */
export function unitKnuckle(p: UnitKnuckleParams): Part {
  requirePositive('a unit knuckle height', p.height);
  requirePositive('a unit knuckle offset', p.offset);
  requirePositive('a unit knuckle drop', p.drop);
  requirePositive('a unit knuckle shock length', p.shock);
  requirePositive('a unit knuckle width', p.width);
  requirePositive('a unit knuckle member area', p.memberArea);
  requirePositive('a unit knuckle mass', p.mass);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a unit knuckle node radius', radius);
  const part = emptyPart('unitknuckle');
  part.segments.push({ neverLive: true });
  const node = (x: number, y: number, z: number): void => {
    part.nodes.push({ x, y, z, mass: 0, radius, segment: 0, surface: false });
  };
  node(0, 0, 0);
  node(0, p.height, 0);
  node(0, 0, p.offset);
  node(0, -p.drop, p.offset);
  node(0, -p.drop - p.shock, p.offset);
  node(p.width, -p.drop, p.offset);
  for (const [a, b] of [[0, 1], [0, 2], [1, 2], [0, 3], [2, 3], [1, 3], [3, 4], [2, 5], [3, 5], [4, 5], [0, 5]] as const) {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  }
  part.axles = [
    { id: 'steer', a: 0, b: 1, ref: 2 },
    { id: 'shock', a: 3, b: 4, ref: 5 },
  ];
  distributeMass(part, p.mass);
  return part;
}

export interface UnitCarrierParams {
  /** The knuckle's own numbers it slides on: the shock axle's start below the pins, its length, the offset and the width. */
  offset: number;
  drop: number;
  shock: number;
  width: number;
  /** How far below the shock axle's end the hub axle is, in metres, and the hub axle's length (the wheel's `axleLength`). */
  reach: number;
  stub: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  nodeRadius?: number;
}

/**
 * Nodes: the shock axle 0 (start) and 1 (end) and its reference 2, then the hub axle 3 (inboard)
 * and 4 (outboard), centred on the wheel's plane, and its reference 5 off the axle. Ports: `shock`,
 * `hub`. One never-live segment.
 */
export function unitCarrier(p: UnitCarrierParams): Part {
  requirePositive('a unit carrier offset', p.offset);
  requirePositive('a unit carrier drop', p.drop);
  requirePositive('a unit carrier shock length', p.shock);
  requirePositive('a unit carrier width', p.width);
  requirePositive('a unit carrier stub', p.stub);
  requirePositive('a unit carrier member area', p.memberArea);
  requirePositive('a unit carrier mass', p.mass);
  if (!(p.reach >= 0)) throw new Error(`a unit carrier reach is 0 or more, not ${p.reach}`);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a unit carrier node radius', radius);
  const part = emptyPart('unitcarrier');
  part.segments.push({ neverLive: true });
  const node = (x: number, y: number, z: number): void => {
    part.nodes.push({ x, y, z, mass: 0, radius, segment: 0, surface: false });
  };
  const y = -p.drop - p.shock - p.reach;
  node(0, -p.drop, p.offset);
  node(0, -p.drop - p.shock, p.offset);
  node(p.width, -p.drop, p.offset);
  node(0, y, p.offset - p.stub / 2);
  node(0, y, p.offset + p.stub / 2);
  node(p.width, y, p.offset);
  for (const [a, b] of [[0, 1], [0, 2], [1, 2], [1, 3], [1, 4], [3, 4], [1, 5], [3, 5], [4, 5], [2, 5]] as const) {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  }
  part.axles = [
    { id: 'shock', a: 0, b: 1, ref: 2 },
    { id: 'hub', a: 3, b: 4, ref: 5 },
  ];
  distributeMass(part, p.mass);
  return part;
}

export interface UnitSpec {
  /** Part ids are `<id>Knuckle`, `<id>Carrier` and `<id>Wheel`. */
  id: string;
  /** The chassis (or any part with a vertical `steer` axle) and the port the knuckle hinges on. */
  parent: string;
  parentPort: string;
  /** The pins' length: the chassis's height. */
  height: number;
  /** The wheel's plane outboard of the pins in metres (default half the stub). */
  offset?: number;
  /** The shock axle's start below the pins and its length, the carrier's reach, in metres. */
  drop?: number;
  shock: number;
  reach?: number;
  /** Travel (compression) in metres, spring in N/m and damper in N·s/m. */
  stroke: number;
  stiffness: number;
  damping: number;
  /** Steering limit in radians each way, and the servo's rate in rad/s and torque cap in N·m. */
  steerLimit: number;
  steerRate: number;
  steerCap: number;
  /** The wheel (the same as `WheelParams` less the axle length) and the stub (axle length). */
  wheel: { rimNodes: number; radius: number; material: MaterialId; memberArea: number; mass: number; nodeRadius?: number };
  stub: number;
  material?: MaterialId;
  memberArea?: number;
  /** Masses of the knuckle and the carrier in kilograms. */
  masses: readonly [number, number];
  /** Section across the shock axle (default 0.1 m). */
  width?: number;
  /** Throttle scale (+1 or -1 as the side's hinge axis points) and weight (default 1), steer scale (angle in radians at steer 1) and brake torque cap. */
  throttleScale: number;
  steerScale: number;
  brakeCap: number;
  throttleCap: number;
}

export interface UnitFragment {
  parts: CraftPartSpec[];
  joins: AssemblyJoin[];
  knuckle: string;
  carrier: string;
  wheel: string;
  throttle: ActionTarget;
  brake: ActionTarget;
  steer: ActionTarget;
}

export function unitFragment(s: UnitSpec): UnitFragment {
  const material = s.material ?? 'aluminium';
  const area = s.memberArea ?? 2e-4;
  const offset = s.offset ?? s.stub / 2;
  const drop = s.drop ?? 0.03;
  const reach = s.reach ?? 0.02;
  const width = s.width ?? 0.1;
  const [mk, mc] = s.masses;
  const knuckle = `${s.id}Knuckle`;
  const carrier = `${s.id}Carrier`;
  const wheel = `${s.id}Wheel`;
  const parts: CraftPartSpec[] = [
    { id: knuckle, type: 'unitknuckle', params: { height: s.height, offset, drop, shock: s.shock, width, material, memberArea: area, mass: mk } },
    { id: carrier, type: 'unitcarrier', params: { offset, drop, shock: s.shock, width, reach, stub: s.stub, material, memberArea: area, mass: mc } },
    { id: wheel, type: 'wheel', params: { ...s.wheel, axleLength: s.stub } },
  ];
  const joins: AssemblyJoin[] = [
    { child: knuckle, childPort: 'steer', parent: s.parent, parentPort: s.parentPort, clock: 0, hinge: { min: -s.steerLimit, max: s.steerLimit } },
    { child: carrier, childPort: 'shock', parent: knuckle, parentPort: 'shock', clock: 0, slider: { min: -s.stroke, max: 0, stiffness: s.stiffness, damping: s.damping } },
    { child: wheel, childPort: 'hub', parent: carrier, parentPort: 'hub', clock: 0, hinge: {} },
  ];
  return {
    parts,
    joins,
    knuckle,
    carrier,
    wheel,
    throttle: { joint: wheel, mode: 'rotor', scale: s.throttleScale, rate: 0, cap: s.throttleCap },
    brake: { joint: wheel, mode: 'rotor', scale: 0, rate: 0, cap: s.brakeCap },
    steer: { joint: knuckle, mode: 'servo', scale: s.steerScale, rate: s.steerRate, cap: s.steerCap },
  };
}

export interface UnitRoverParams {
  /** The chassis and wheel numbers (the hand-wired rover's), with the wheels' stub. */
  rover: RoverParams;
  /** Sprung mass per corner is the chassis's quarter; the unit sags `sag` metres under it at rest. */
  sag: number;
  /** Shock length and travel in metres. */
  shock: number;
  stroke: number;
  /** Damper as a share of critical damping on the corner's sprung mass (default 0.5). */
  dampingRatio?: number;
  /** The turning radius in metres the `steer` action's value 1 is set for (the rear axle's centre's radius), left. */
  designRadius: number;
  /** Per-wheel torque caps in N·m. */
  throttleCap: number;
  brakeCap: number;
  steerCap: number;
  steerRate: number;
}

const G = 9.81;

/**
 * The four-unit rover as a craft file: the chassis (its `steer0` to `steer3` axles), a unit on each
 * corner, and four actions: `throttle` (the rotor speed in rad/s of the rear axle's centre's rolling,
 * each wheel scaled to its own distance from the turn's centre for the design radius, so no wheel
 * scrubs), `cruise` (the same rotor speed on every wheel, for driving straight), `brake` (value 1 holds every wheel still) and `steer` (value 1 turns the front wheels to
 * the Ackermann angles for the design radius, to the left, -z; negative turns right). Corners 0 and
 * 1 are on +z and 0 and 3 in front, as the chassis numbers them.
 */
export function unitRoverCraftFile(p: UnitRoverParams): CraftFile {
  const r = p.rover;
  const [mk, mc] = [10, 8];
  const drop = 0.03;
  const reach = 0.02;
  const sprung = r.chassisMass / 4 + mk;
  const k = (sprung * G) / p.sag;
  const c = 2 * (p.dampingRatio ?? 0.5) * Math.sqrt(k * sprung);
  const R = p.designRadius;
  const half = r.length / 2;
  const track = r.width / 2 + r.stub / 2;
  const six = (x: number): number => Math.round(x * 1e6) / 1e6;
  const specs: UnitFragment[] = [];
  const parts: CraftPartSpec[] = [{ id: 'chassis', type: 'chassis', params: { length: r.length, width: r.width, height: r.height, stub: r.stub, material: 'aluminium', memberArea: 5e-4, mass: r.chassisMass, nodeRadius: 0.05 } }];
  const joins: AssemblyJoin[] = [];
  // Corner i: (+x,+z) (-x,+z) (-x,-z) (+x,-z). A left turn (toward -z) has its centre at z = -R: lateral distance R + z.
  for (let i = 0; i < 4; i++) {
    const x = i === 0 || i === 3 ? half : -half;
    const z = i < 2 ? track : -track;
    const lateral = R + z;
    const dist = Math.sqrt((x + half) * (x + half) + lateral * lateral);
    const front = x > 0;
    const angle = front ? six(Math.atan2(2 * half, lateral)) : 0;
    const f = unitFragment({
      id: `unit${i}`,
      parent: 'chassis',
      parentPort: `steer${i}`,
      height: r.height,
      drop,
      reach,
      shock: p.shock,
      stroke: p.stroke,
      stiffness: six(k),
      damping: six(c),
      steerLimit: front ? 0.7 : 0,
      steerRate: p.steerRate,
      steerCap: p.steerCap,
      wheel: r.wheel,
      stub: r.stub,
      masses: [mk, mc],
      throttleScale: six((i < 2 ? -1 : 1) * (dist / R)),
      steerScale: angle,
      brakeCap: p.brakeCap,
      throttleCap: p.throttleCap,
    });
    specs.push(f);
    parts.push(...f.parts);
    joins.push(...f.joins);
  }
  const actions: CraftAction[] = [
    { name: 'throttle', targets: specs.map((f) => ({ ...f.throttle })) },
    { name: 'cruise', targets: specs.map((f, i) => ({ ...f.throttle, scale: i < 2 ? -1 : 1 })) },
    { name: 'brake', targets: specs.map((f) => ({ ...f.brake })) },
    { name: 'steer', targets: specs.filter((_, i) => i === 0 || i === 3).map((f) => ({ ...f.steer })) },
  ];
  return { root: 'chassis', place: { x: r.x, y: r.axleHeight + drop + p.shock + reach, z: r.z, yaw: 0 }, parts, joins, actions };
}
