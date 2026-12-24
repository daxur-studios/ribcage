/**
 * Purpose: the gear plane's whole flight (Plan 017, 17.2): from rest on the runway, the take-off,
 * a circuit of two right turns, a glide path, a flare, a touchdown on the runway and a braked
 * rollout to a stop. The plan can fold the gear in the climb and lower it on the upwind leg, but the
 * shipped flight keeps it down: with the gear cycle the circuit is not yet stable (ER 017, 17.2).
 * Value: one recording from standstill to standstill is the full-flight scene; the replay needs no
 * pilot, and the touchdown sink rate, gear stroke and stopping distance are measured on it.
 *
 * The pilot is host-side and reads the plane with host maths (`planeState`), like the take-off
 * pilot (`src/takeoff.ts`, whose craft and runway it flies); its outputs are rounded and sent only
 * when they change, and every command is in the recorded step lists.
 *
 * How it flies (ER 017, 17.2):
 * - In the air, hands off the ailerons: on the 28 m span they reverse (17.1). The rudder flies the
 *   heading; the turns are a heading target that moves at a fixed rate, and the yaw rolls the long
 *   wings into the turn.
 * - On the final and on the rollout the heading target leans toward the line (`lineX`) by the
 *   plane's offset from it.
 * - The elevator holds a pitch that holds a height (the circuit height, then the glide path), with
 *   gains scaled by the dynamic pressure and an integral trim; the throttle holds a speed.
 * - The flare eases the sink down, then holds the plane just off the runway until it slows to the
 *   touchdown speed, so it lands tail-low: landed mains-first it bounces.
 * - On the wheels the ailerons hold the wings level (the wheels take their adverse yaw), the
 *   elevator holds the touchdown pitch and then the nose down, and both brakes are on from the
 *   touchdown, with the steering adding to one wheel and taking from the other. Each wheel's torque
 *   is capped: one wheel braked past it yields the main-gear bracket's seam.
 */

import { CommandBatch, JOINT_ROTOR } from './commands.ts';
import type { Core } from './core.ts';
import { EVENT_BREAK, EVENT_JOINT_BROKEN, EVENT_YIELD } from './core.ts';
import { legMech, PLANE_LOCK_BREAK } from './mech-scenes.ts';
import { controlStrips, DT, planeState, type ControlStrip, type PlaneFlight, type PlaneState } from './plane-flight.ts';
import { Recorder, type Recording } from './recording.ts';
import { runwayFlight } from './takeoff.ts';
import { flatTerrain, type Terrain } from './terrain.ts';
import { World } from './world.ts';
import type { WorldReads } from './world-view.ts';

const DEG = Math.PI / 180;

/** The flight: where and how fast each part of it is flown. Distances in metres, speeds m/s, angles degrees. */
export interface FlightPlan {
  /** Step the throttle opens. */
  throttleAt: number;
  /** Airspeed at which the elevator starts to fly the take-off pitch. */
  rotateSpeed: number;
  /** Pitch held in the take-off climb. */
  climbPitch: number;
  /** Height at which the gear folds; Infinity keeps it down. */
  retractHeight: number;
  /** Circuit height and speed. */
  height: number;
  speed: number;
  /** Distance along the runway (z) at which the first turn starts. */
  turn1Z: number;
  /** Heading rate of the turns, degrees per second. */
  turnRate: number;
  /** z on the upwind leg at which the folded gear goes down. */
  deployZ: number;
  /** z on the downwind leg at which the second turn starts. */
  turn2Z: number;
  /** Glide path angle and the point on the runway (z) it aims at. */
  glide: number;
  aimZ: number;
  /** The line (x) the final and the rollout track; 0 is the runway's centre line. */
  lineX: number;
  /** Approach speed. */
  approachSpeed: number;
  /** Wheel height at which the flare starts. */
  flareHeight: number;
  /** Sink rate the flare eases to, m/s, and the speed it holds off above until the touchdown. */
  sink: number;
  touchdownSpeed: number;
  /** Brake torque on each main wheel in the rollout (full from 10 m/s), and the cap on one wheel's, newton-metres. */
  brake: number;
  brakeCap: number;
  /**
   * The crash cases (17.3): no circuit. From the climb the plane goes straight to the final, heading
   * on along +z, and comes down on the glide path to `aimZ` ahead of it. Default false.
   */
  straight?: boolean;
  /** Flare and touchdown judged on the craft's lowest point, not the wheels' (a gear-up landing). Default false. */
  bodyClear?: boolean;
  /** z on the final at which the gear folds (a gear-up landing, 17.3); the folded gear rolls the plane, so it folds late. Default: never. */
  foldZ?: number;
  /**
   * Gain of the rudder's integral trim in the air, degrees of rudder per degree of heading error per
   * second; 0 (the default) flies the rudder on heading and its rate alone. The folded gear needs a
   * steady 10 to 15 degrees of left rudder (ER 017, 17.2), which a proportional loop holds only as
   * a standing heading error. The trim integrates while the error is under `RUDDER_TRIM_BAND`, is
   * capped at `RUDDER_TRIM_CAP` and is dropped on the wheels.
   */
  rudderTrim?: number;
}

export const FLIGHT: FlightPlan = {
  throttleAt: 120,
  rotateSpeed: 28,
  climbPitch: 8,
  retractHeight: Infinity,
  height: 60,
  speed: 40,
  turn1Z: 800,
  turnRate: 3,
  deployZ: 600,
  turn2Z: -1300,
  glide: 2,
  aimZ: 165,
  lineX: 0,
  approachSpeed: 36,
  flareHeight: 8,
  sink: 0.6,
  touchdownSpeed: 33,
  brake: 3000,
  brakeCap: 4500,
};

/**
 * Crash scene 1 (17.3): a gear-up belly landing. The gear folds on the final at z 1900 and the plane
 * flares on its lowest point. Measured: touchdown at 37.2 m/s, sink 1.62 m/s, z 2113; slides 160 m;
 * no break, one vessel, 4244 steps, hash e75b1b499ea10eff, 23 substeps at most.
 */
export const BELLY_LANDING: FlightPlan = { ...FLIGHT, straight: true, height: 60, aimZ: 2500, glide: 2, foldZ: 1900, bodyClear: true, flareHeight: 8 };

/**
 * Crash scene 2 (17.3): a hard landing, a steep glide with no flare. Measured: touchdown at 43.2 m/s,
 * sink 6.31 m/s; the main gear's carbon fuse bracket breaks first (step 4804) and the leg leaves as
 * its own vessel; the plane stops 156 m later; 13 bad events, 5348 steps, hash
 * 78d924f9c2f9805d.
 */
export const HARD_LANDING: FlightPlan = { ...FLIGHT, straight: true, height: 60, aimZ: 2500, glide: 9, flareHeight: 0.01 };

/** The long flat field the crash scenes fly over (a runway-sized apron 4 km long). */
/** Heading error (degrees) under which the rudder trim integrates; larger errors (a turn's entry) leave it alone. */
const RUDDER_TRIM_BAND = 10;
/** Gain on the nose's turn rate while steering on the wheels. */
const NOSE_DAMPING = 3;
/** Largest rudder trim, degrees. */
const RUDDER_TRIM_CAP = 20;

export function crashField(): Terrain {
  return flatTerrain(2, 2, -500, -100, 4000, 0.8);
}

/** The pilot looks every this many steps (10 Hz). */
export const FLIGHT_PERIOD = 6;

/** How high the lowest wheel must be to count as off the runway, metres. */
const LIFT_CLEAR = 0.2;
/** How low it must be to count as on it. */
const TOUCH_CLEAR = 0.05;

export type FlightPhase = 'roll' | 'climb' | 'upwind' | 'turn1' | 'downwind' | 'turn2' | 'final' | 'flare' | 'rollout' | 'stopped';

/** What the pilot measured. */
export interface FlightMarks {
  liftoffStep: number;
  rollLength: number;
  liftoffSpeed: number;
  retractStep: number;
  deployStep: number;
  touchdownStep: number;
  /** At the touchdown: sink rate (m/s, down positive), speed, distance along the runway, offset from the centre line. */
  touchdownSink: number;
  touchdownSpeed: number;
  touchdownZ: number;
  touchdownX: number;
  stopStep: number;
  /** Distance from the touchdown to the stop, and where the plane stopped. */
  stoppingDistance: number;
  stopZ: number;
  stopX: number;
}

export class FlightPilot {
  readonly flight: PlaneFlight;
  readonly plan: FlightPlan;
  readonly mech: ReturnType<typeof legMech>['mech'];
  readonly #lockScript: ReturnType<typeof legMech>['script'];
  readonly #strips: ControlStrip[];
  readonly #brakes: [number, number];
  readonly #wheelNodes: number[];
  phase: FlightPhase = 'roll';
  /** The step each phase started. */
  readonly phaseSteps: Partial<Record<FlightPhase, number>> = { roll: 0 };
  readonly marks: FlightMarks = { liftoffStep: -1, rollLength: 0, liftoffSpeed: 0, retractStep: -1, deployStep: -1, touchdownStep: -1, touchdownSink: 0, touchdownSpeed: 0, touchdownZ: 0, touchdownX: 0, stopStep: -1, stoppingDistance: 0, stopZ: 0, stopX: 0 };
  done = false;
  /** Heading flown, degrees, unwrapped (360 after the circuit). */
  heading = 0;
  #rawHeading = 0;
  #target = 0;
  #startZ = Number.NaN;
  #last = { pitch: 0, heading: 0, roll: 0 };
  #lastNose: number | undefined;
  #trim = { elevator: 0, throttle: 0.3, pitch: 0, rudder: 0 };
  #still = 0;
  #flare = { pitch: 0, sink: 0 };
  #out = { aileron: 0, elevator: Number.NaN, rudder: Number.NaN, throttle: Number.NaN, brakeL: Number.NaN, brakeR: Number.NaN };

  constructor(flight: PlaneFlight, plan: FlightPlan = FLIGHT) {
    this.flight = flight;
    this.plan = plan;
    const { mech, script } = legMech(flight.craft, PLANE_LOCK_BREAK);
    this.mech = mech;
    this.#lockScript = script;
    this.#strips = controlStrips(flight.craft);
    const joint = (id: string) => flight.craft.joints.findIndex((j) => flight.craft.tree[j.child]!.id === id);
    this.#brakes = [joint('gAWheelL'), joint('gAWheelR')];
    this.#wheelNodes = [...new Set(flight.craft.tree.filter((t) => /Wheel[LR]$/.test(t.id)).flatMap((t) => t.nodeOf))];
  }

  /** Lowest wheel point above the runway (flat at height 0), metres. */
  wheelClearance(world: WorldReads): number {
    const p = world.positions();
    let low = Infinity;
    for (const i of this.#wheelNodes) low = Math.min(low, p[3 * i + 1]! - this.flight.craft.nodes[i]!.radius);
    return low;
  }

  /** Lowest point of the whole craft above the runway (flat at height 0), metres. */
  bodyClearance(world: WorldReads): number {
    const p = world.positions();
    const nodes = this.flight.craft.nodes;
    let low = Infinity;
    for (let i = 0; i < nodes.length; i++) low = Math.min(low, p[3 * i + 1]! - nodes[i]!.radius);
    return low;
  }

  #enter(phase: FlightPhase, step: number): void {
    this.phase = phase;
    this.phaseSteps[phase] = step;
  }

  /** Appends the commands for step `step` (before it is taken). */
  commands(batch: CommandBatch, world: WorldReads, step: number): void {
    this.#lockScript(batch, step);
    if (step === 0) {
      for (let t = 0; t < this.flight.thrusterCount; t++) batch.setThrottle(t, 0);
      this.#out.throttle = 0;
      return;
    }
    const plan = this.plan;
    const m = this.marks;
    const st = planeState(world, this.flight);
    // Unwrapped heading; at a crawl the velocity's direction is noise, so it is taken as read.
    let d = st.heading - this.#rawHeading;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    this.#rawHeading = st.heading;
    if (st.speed < 5 && this.phase === 'roll') this.heading = st.heading;
    else if (st.speed >= 1 || (this.phase !== 'rollout' && this.phase !== 'stopped')) this.heading += d;
    if (Number.isNaN(this.#startZ)) this.#startZ = st.centre[2];
    const clear = this.plan.bodyClear ? this.bodyClearance(world) : this.wheelClearance(world);
    const z = st.centre[2];
    switch (this.phase) {
      case 'roll':
        if (step > 200 && clear > LIFT_CLEAR) {
          m.liftoffStep = step;
          m.rollLength = z - this.#startZ;
          m.liftoffSpeed = st.speed;
          this.#enter('climb', step);
        }
        break;
      case 'climb':
        if (m.retractStep < 0 && st.height >= plan.retractHeight) {
          m.retractStep = step;
          this.mech.press(batch, 'retract', step);
        }
        if (st.height >= plan.height - 15) this.#enter(plan.straight ? 'final' : 'upwind', step);
        break;
      case 'upwind':
        if (m.retractStep >= 0 && m.deployStep < 0 && z >= plan.deployZ) {
          m.deployStep = step;
          this.mech.press(batch, 'deploy', step);
        }
        if (z >= plan.turn1Z) this.#enter('turn1', step);
        break;
      case 'turn1':
        this.#target = Math.min(180, this.#target + plan.turnRate * DT);
        if (this.heading >= 175) this.#enter('downwind', step);
        break;
      case 'downwind':
        if (z <= plan.turn2Z) this.#enter('turn2', step);
        break;
      case 'turn2':
        this.#target = Math.min(360, this.#target + plan.turnRate * DT);
        if (this.heading >= 355) this.#enter('final', step);
        break;
      case 'final':
        if (plan.foldZ !== undefined && m.retractStep < 0 && z >= plan.foldZ) {
          m.retractStep = step;
          this.mech.press(batch, 'retract', step);
        }
        if (clear <= plan.flareHeight) {
          this.#flare = { pitch: st.pitch, sink: -st.velocity[1] };
          this.#enter('flare', step);
        }
        break;
      case 'flare':
        if (clear <= TOUCH_CLEAR) {
          m.touchdownStep = step;
          m.touchdownSink = -st.velocity[1];
          m.touchdownSpeed = st.speed;
          m.touchdownZ = z;
          m.touchdownX = st.centre[0];
          this.#flare.pitch = st.pitch;
          this.#enter('rollout', step);
        }
        break;
      case 'rollout':
        this.#still = st.speed < 0.2 ? this.#still + 1 : 0;
        if (this.#still >= 60) {
          m.stopStep = step;
          m.stopZ = z;
          m.stopX = st.centre[0];
          m.stoppingDistance = z - m.touchdownZ;
          this.#enter('stopped', step);
          this.done = true;
        }
        break;
      case 'stopped':
        break;
    }
    if (step === plan.throttleAt) {
      for (let t = 0; t < this.flight.thrusterCount; t++) batch.setThrottle(t, 1);
      this.#out.throttle = 1;
    }
    if (step % FLIGHT_PERIOD === 0) this.#look(batch, st, clear);
  }

  #look(batch: CommandBatch, st: PlaneState, clear: number): void {
    const plan = this.plan;
    const period = FLIGHT_PERIOD * DT;
    const pitchRate = (st.pitch - this.#last.pitch) / period;
    const headingRate = (this.heading - this.#last.heading) / period;
    const headingStep = this.heading - this.#last.heading;
    const rollRate = (st.roll - this.#last.roll) / period;
    this.#last = { pitch: st.pitch, heading: this.heading, roll: st.roll };
    const round = (x: number, by: number): number => Math.round(x / by) * by;
    const limit = (x: number, a: number): number => Math.max(-a, Math.min(a, x));
    const phase = this.phase;
    const air = phase !== 'roll' && phase !== 'rollout' && phase !== 'stopped';
    // Elevator gains fall with the dynamic pressure above the rotate speed.
    const q = Math.min(1, plan.rotateSpeed / Math.max(st.speed, 1));

    // Pitch target: the take-off pitch, a height hold, or the flare.
    let pitch = plan.climbPitch;
    // Up from the runway, the climb pitch rises to hold the climb speed (44 m/s).
    if (phase === 'climb' && st.height > 15) pitch = Math.max(plan.climbPitch, Math.min(16, plan.climbPitch + 0.7 * (st.speed - 44)));
    let holdHeight = Number.NaN;
    if (phase === 'upwind' || phase === 'turn1' || phase === 'downwind' || phase === 'turn2') holdHeight = plan.height;
    if (phase === 'final') holdHeight = Math.min(plan.height, Math.tan(plan.glide * DEG) * (plan.aimZ - st.centre[2]));
    // On the final the glide path's sink is fed forward, so the hold tracks the path instead of levelling off.
    const pathSink = phase === 'final' && holdHeight < plan.height ? st.speed * Math.tan(plan.glide * DEG) : 0;
    if (!Number.isNaN(holdHeight)) {
      this.#trim.pitch = limit(this.#trim.pitch + 0.02 * (holdHeight - st.height) * period, 6);
      pitch = limit(2 + this.#trim.pitch + 0.1 * (holdHeight - st.height) - 0.5 * (st.velocity[1] + pathSink), 10);
    }
    if (phase === 'flare') {
      // The sink target eases from the final's to the stated sink as the wheels come down; above the
      // touchdown speed the plane is held off half a metre up while the speed bleeds.
      let want = plan.sink + Math.max(0, this.#flare.sink - plan.sink) * Math.max(0, Math.min(1, clear / plan.flareHeight));
      if (st.speed > plan.touchdownSpeed) want = Math.min(want, 0.3 * Math.max(0, clear - 0.5));
      pitch = limit(this.#flare.pitch + 6 * (-want - st.velocity[1]), 12);
    }
    let elevator = 0;
    if (air && st.speed >= plan.rotateSpeed - 4) {
      if (phase !== 'climb' || st.height > 15) this.#trim.elevator = limit(this.#trim.elevator + 0.5 * q * (pitch - st.pitch) * period, 15);
      elevator = round(limit(this.#trim.elevator + 2.5 * q * (pitch - st.pitch - pitchRate), 25), 0.5);
    } else if (phase === 'roll' && st.speed >= plan.rotateSpeed) {
      elevator = round(limit(pitch - st.pitch - 2 * pitchRate, 25), 0.5);
    } else if (phase === 'rollout' || phase === 'stopped') {
      // On the wheels: above 20 m/s hold 3 degrees under the touchdown pitch, so the wings unload
      // onto the braked wheels; then let the trim go and hold the nose down.
      if (st.speed > 20) elevator = round(limit(this.#trim.elevator + 2.5 * q * (this.#flare.pitch - 3 - st.pitch - pitchRate), 25), 0.5);
      else {
        this.#trim.elevator = 0;
        elevator = st.speed <= 5 ? 0 : 10;
      }
    }

    // Heading target: the runway's, the turns' (moved in `commands`), or a lean toward the line. The final
    // leans on the distance alone: adding the sideways speed made the plane weave 10 m across the line,
    // because the heading is the track, so that speed is already in the heading error (ER 014, 2026-12-24).
    let target = this.#target;
    const base = plan.straight ? 0 : 360;
    if (phase === 'final' || phase === 'flare') target = base - limit(0.05 * (st.centre[0] - plan.lineX), 20);
    if (phase === 'rollout' || phase === 'stopped') target = base - limit(0.05 * (st.centre[0] - plan.lineX) + 0.3 * st.velocity[0], 8);
    // On the wheels steer the nose, not the track: the track trails it by the slip, and steering by it
    // swung the plane into a ground loop.
    const wheels = phase === 'rollout' || phase === 'stopped';
    let slip = wheels && st.speed >= 3 ? st.yaw - st.heading : 0;
    slip -= 360 * Math.round(slip / 360);
    const nose = this.heading + slip;
    const noseRate = wheels ? (NOSE_DAMPING * (nose - (this.#lastNose ?? nose))) / period : headingRate;
    this.#lastNose = wheels ? nose : undefined;
    const error = target - nose;
    const gain = plan.rudderTrim ?? 0;
    if (!air) this.#trim.rudder = 0;
    else if (gain > 0 && Math.abs(error) < RUDDER_TRIM_BAND) this.#trim.rudder = limit(this.#trim.rudder + gain * error * period, RUDDER_TRIM_CAP);
    const rudder = st.speed > 3 ? round(limit(this.#trim.rudder + error - noseRate, 25), 0.5) : 0;

    // Throttle: full for the take-off, a speed hold in the circuit and on the final, shut from the flare.
    let throttle = 1;
    const holdSpeed = phase === 'final' ? plan.approachSpeed : plan.speed;
    if (phase === 'upwind' || phase === 'turn1' || phase === 'downwind' || phase === 'turn2' || phase === 'final') {
      const e = holdSpeed - st.speed;
      this.#trim.throttle = Math.max(0, Math.min(1, this.#trim.throttle + 0.02 * e * period));
      throttle = round(Math.max(0, Math.min(1, this.#trim.throttle + 0.1 * e)), 0.02);
    }
    if (phase === 'flare' || phase === 'rollout' || phase === 'stopped') throttle = 0;
    if (phase === 'roll' && this.#out.throttle === 0) throttle = 0;

    // Brakes: differential on the take-off roll to hold the heading; in the rollout both on, the
    // steering adding to one wheel and taking as much from the other, each wheel capped.
    let brakeL = 0;
    let brakeR = 0;
    if (phase === 'roll' || phase === 'rollout' || phase === 'stopped') {
      const e = phase === 'roll' ? this.heading + headingStep : noseRate * period - error;
      const steer = round(Math.min(phase === 'roll' ? 4000 : 3000, 1500 * Math.abs(e)), 50);
      const base = phase === 'roll' ? 0 : round(plan.brake * Math.min(1, st.speed / 10), 50);
      brakeL = Math.max(0, Math.min(plan.brakeCap, base + (e > 0 ? steer : -steer)));
      brakeR = Math.max(0, Math.min(plan.brakeCap, base + (e > 0 ? -steer : steer)));
    }

    // On the wheels the ailerons hold the wings level: the wheels take the adverse yaw.
    const aileron = (phase === 'rollout' || phase === 'stopped') && st.speed > 5 ? round(limit(-0.5 * st.roll - 0.3 * rollRate, 20), 0.5) : 0;
    const set = (c: 'aileron' | 'elevator' | 'rudder', deg: number): void => {
      for (const s of this.#strips) if (s.control === c) batch.setAeroDeflection(s.element, s.sign * deg * DEG);
    };
    if (aileron !== this.#out.aileron) set('aileron', aileron);
    if (elevator !== this.#out.elevator) set('elevator', elevator);
    if (rudder !== this.#out.rudder) set('rudder', rudder);
    if (throttle !== this.#out.throttle) for (let t = 0; t < this.flight.thrusterCount; t++) batch.setThrottle(t, throttle);
    if (brakeL !== this.#out.brakeL) batch.setJointTarget(this.#brakes[0], JOINT_ROTOR, 0, 100, brakeL);
    if (brakeR !== this.#out.brakeR) batch.setJointTarget(this.#brakes[1], JOINT_ROTOR, 0, 100, brakeR);
    this.#out = { aileron, elevator, rudder, throttle, brakeL, brakeR };
  }
}

/** The whole flight flown and recorded, with its measurements. */
export interface FlownFlight {
  recording: Recording;
  pilot: FlightPilot;
  steps: number;
  /** Breaks, yields and broken joints over the whole run, and the step of the first (-1 for none). */
  badEvents: number;
  firstBadStep: number;
  /** The first 40 of them: step, event kind and beam or joint index. */
  badList: { step: number; kind: number; index: number }[];
  /** Vessel ids handed out by the end (1 if the craft never split). */
  vessels: number;
  maxSubsteps: number;
  /** Deepest shock slider travel (from the built pose) in the 3 s after the touchdown, and at rest on the runway before the throttle opens, metres. */
  touchdownStroke: number;
  restStroke: number;
}

/** Steps after the touchdown over which the gear stroke is measured (3 s). */
const STROKE_WINDOW = 180;

/** Called after each step with the pilot and the plane's state. */
export type FlightWatch = (step: number, pilot: FlightPilot, state: PlaneState) => void;

/**
 * Flies the runway plane's whole flight in a fresh world on `core`, recording every step, until it
 * has stood still for a second after the rollout (or `maxSteps`).
 */
export function recordFlight(core: Core, planeText: string, plan: FlightPlan = FLIGHT, maxSteps = 20000, onStep?: FlightWatch, field?: Terrain): FlownFlight {
  const { start, flight } = runwayFlight(planeText, field);
  const world = new World(core);
  try {
    const pilot = new FlightPilot(flight, plan);
    const rec = new Recorder(world);
    const r = rec.setup(start.setup);
    if (r.rejected > 0) throw new Error(`flight: the core refused ${r.rejected} setup commands`);
    // The shock sliders' travel at rest (read just before the throttle opens), then their deepest after the touchdown.
    const sliders = flight.craft.joints.flatMap((j, k) => (j.kind === 'slider' ? [k] : []));
    let rest = 0;
    let stroke = 0;
    let bad = 0;
    let firstBad = -1;
    const badList: { step: number; kind: number; index: number }[] = [];
    let maxSubsteps = 0;
    let s = 0;
    for (; s < maxSteps && !pilot.done; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      maxSubsteps = Math.max(maxSubsteps, rec.step(batch));
      for (const e of world.events())
        if (e.kind === EVENT_BREAK || e.kind === EVENT_YIELD || e.kind === EVENT_JOINT_BROKEN) {
          bad++;
          if (firstBad < 0) firstBad = s;
          if (badList.length < 40) badList.push({ step: s, kind: e.kind, index: e.index });
        }
      const td = pilot.marks.touchdownStep;
      if (s === plan.throttleAt - 1 || (td >= 0 && s - td <= STROKE_WINDOW)) {
        const a = world.joints().angle;
        for (const k of sliders) {
          if (s === plan.throttleAt - 1) rest = Math.max(rest, -a[k]!);
          else stroke = Math.max(stroke, -a[k]!);
        }
      }
      onStep?.(s, pilot, planeState(world, flight));
    }
    const vessels = world.vessels().ids;
    return { recording: rec.finish(), pilot, steps: rec.steps, badEvents: bad, firstBadStep: firstBad, badList, vessels, maxSubsteps, touchdownStroke: stroke, restStroke: rest };
  } finally {
    world.free();
  }
}
