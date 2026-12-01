/**
 * Purpose: the wheel unit (plan 014, phases 14.6 and 14.9): a wheel hung on the chassis by ONE
 * joint that carries a suspension line with spring, damper and stops, a steering angle servo and
 * the wheel's spin. `unitFragment` returns the wheel part, its one join and its action targets;
 * `unitRoverCraftFile` builds a four-unit rover on the chassis.
 * Value: a rover with real suspension and steering is a few numbers in a craft file, and the
 * `throttle`, `brake` and `steer` actions work it, so no host wires a joint by hand. A corner is one
 * wheel body and one joint (the first form, phase 14.6, was three bodies and three joints).
 *
 * Frames. The chassis (built with `strutDrop`) has a strut line per corner, `strut<i>`: a vertical
 * line through the middle of the axle stub, from its low node (where the hub is built, fully
 * extended) up to its high node, with the stub as the outboard reference. The wheel's `hub` axle
 * goes outboard, its rim reference up the line. Travel is metres of compression from the built pose,
 * so it is zero to `stroke`.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`).
 */

import type { ActionTarget, CraftAction } from './actions.ts';
import type { AssemblyJoin } from './assemble.ts';
import type { CraftFile, CraftPartSpec } from './craft-file.ts';
import type { MaterialId } from './material.ts';
import type { RoverParams } from './rover.ts';

export interface UnitSpec {
  /** The wheel part's id is `<id>Wheel`. */
  id: string;
  /** The chassis (or any part with a strut port) and the port the wheel hangs on. */
  parent: string;
  parentPort: string;
  /** Travel (compression) in metres, spring in N/m and damper in N·s/m. */
  stroke: number;
  stiffness: number;
  damping: number;
  /** Steering limit in radians each way (0 for a wheel that does not steer), and the servo's rate in rad/s and torque cap in N·m. */
  steerLimit: number;
  steerRate: number;
  steerCap: number;
  /** The wheel (the same as `WheelParams` less the axle length) and the stub (axle length). */
  wheel: { rimNodes: number; radius: number; material: MaterialId; memberArea: number; mass: number; nodeRadius?: number };
  stub: number;
  /** Throttle scale (+1 or -1 as the side's axle points, times its share of the turn), steer scale (angle in radians at steer 1) and the torque caps. */
  throttleScale: number;
  steerScale: number;
  brakeCap: number;
  throttleCap: number;
  /** The hub load in newtons that breaks the unit (default: never). */
  breakLoad?: number;
}

export interface UnitFragment {
  parts: CraftPartSpec[];
  joins: AssemblyJoin[];
  wheel: string;
  throttle: ActionTarget;
  brake: ActionTarget;
  steer: ActionTarget;
}

export function unitFragment(s: UnitSpec): UnitFragment {
  const wheel = `${s.id}Wheel`;
  const parts: CraftPartSpec[] = [{ id: wheel, type: 'wheel', params: { ...s.wheel, axleLength: s.stub } }];
  const joins: AssemblyJoin[] = [
    {
      child: wheel,
      childPort: 'hub',
      parent: s.parent,
      parentPort: s.parentPort,
      clock: 0,
      unit: {
        min: 0,
        max: s.stroke,
        stiffness: s.stiffness,
        damping: s.damping,
        steerMin: -s.steerLimit,
        steerMax: s.steerLimit,
        ...(s.breakLoad === undefined ? {} : { breakLoad: s.breakLoad }),
      },
    },
  ];
  return {
    parts,
    joins,
    wheel,
    throttle: { joint: wheel, mode: 'rotor', scale: s.throttleScale, rate: 0, cap: s.throttleCap },
    brake: { joint: wheel, mode: 'rotor', scale: 0, rate: 0, cap: s.brakeCap },
    steer: { joint: wheel, mode: 'servo', scale: s.steerScale, rate: s.steerRate, cap: s.steerCap },
  };
}

export interface UnitRoverParams {
  /** The chassis and wheel numbers (the hand-wired rover's), with the wheels' stub. */
  rover: RoverParams;
  /** Sprung mass per corner is the chassis's quarter; the unit sags `sag` metres under it at rest. */
  sag: number;
  /** The strut's length below the chassis bottom less 0.05 m, and the travel, in metres. */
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
  /** The hub load in newtons that breaks a unit (default 40 times a corner's weight). */
  breakLoad?: number;
}

const G = 9.81;

/**
 * The four-unit rover as a craft file: the chassis (its `strut0` to `strut3` lines), a unit on each
 * corner, and four actions: `throttle` (the rotor speed in rad/s of the rear axle's centre's rolling,
 * each wheel scaled to its own distance from the turn's centre for the design radius, so no wheel
 * scrubs), `cruise` (the same rotor speed on every wheel, for driving straight), `brake` (value 1 holds every wheel still) and `steer` (value 1 turns the front wheels to
 * the Ackermann angles for the design radius, to the left, -z; negative turns right). Corners 0 and
 * 1 are on +z and 0 and 3 in front, as the chassis numbers them.
 */
export function unitRoverCraftFile(p: UnitRoverParams): CraftFile {
  const r = p.rover;
  const strutDrop = p.shock + 0.05;
  const sprung = r.chassisMass / 4;
  const k = (sprung * G) / p.sag;
  const c = 2 * (p.dampingRatio ?? 0.5) * Math.sqrt(k * sprung);
  const breakLoad = p.breakLoad ?? 40 * sprung * G;
  const R = p.designRadius;
  const half = r.length / 2;
  const track = r.width / 2 + r.stub / 2;
  const six = (x: number): number => Math.round(x * 1e6) / 1e6;
  const specs: UnitFragment[] = [];
  const parts: CraftPartSpec[] = [{ id: 'chassis', type: 'chassis', params: { length: r.length, width: r.width, height: r.height, stub: r.stub, material: 'aluminium', memberArea: 5e-4, mass: r.chassisMass, nodeRadius: 0.05, strutDrop } }];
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
      parentPort: `strut${i}`,
      stroke: p.stroke,
      stiffness: six(k),
      damping: six(c),
      steerLimit: front ? 0.7 : 0,
      steerRate: p.steerRate,
      steerCap: p.steerCap,
      wheel: r.wheel,
      stub: r.stub,
      throttleScale: six((i < 2 ? -1 : 1) * (dist / R)),
      steerScale: angle,
      brakeCap: p.brakeCap,
      throttleCap: p.throttleCap,
      breakLoad: six(breakLoad),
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
  return { root: 'chassis', place: { x: r.x, y: r.axleHeight + strutDrop, z: r.z, yaw: 0 }, parts, joins, actions };
}
