/**
 * Purpose: the gear plane's take-off from the runway (Plan 017, 17.1): the runway craft (the
 * reference plane retuned to fly off its wheels), and a pilot that runs it up, rotates, climbs,
 * retracts the gear and climbs on to a stated height.
 * Value: the first full-flight scene starts on the ground, and the recording of its take-off is the
 * flight, so the replay needs no pilot.
 *
 * The pilot is host-side and reads the plane with host maths (`planeState`), like the circuit
 * pilot; its outputs are rounded and every command it sends is in the recorded step lists, so the
 * replay gives the same hash on any core.
 *
 * Why the craft is not the plain gear plane (17.1, ER 017):
 * - The tail is 4 m in 5 bays with the tailplanes on its last bay: on the 2.4 m tail the elevator's
 *   arm was too short and the plane pitched up after lift-off.
 * - The fin is taller (2.5 m in 3 bays) for yaw stability on a 28 m span.
 * - The wings are 14 m untapered: the stock 5 m wing cannot lift the geared plane inside 400 m.
 * - The main legs are longer (1.6 m struts) with 0.6 m wheels, and the tail legs sit on a side
 *   bay (bay 1) so that the folded strut clears the fuselage.
 * - The engine gives 12 kN.
 */

import { CommandBatch, JOINT_ROTOR } from './commands.ts';
import type { Core } from './core.ts';
import { EVENT_BREAK, EVENT_JOINT_BROKEN, EVENT_YIELD } from './core.ts';
import { legMech, planeGear, PLANE_LOCK_BREAK } from './mech-scenes.ts';
import type { Craft } from './parts/assemble.ts';
import { loadCraft, saveCraft } from './parts/craft-file.ts';
import { withGear } from './parts/legs.ts';
import { controlStrips, DT, planeState, type ControlStrip, type PlaneFlight, type PlaneState } from './plane-flight.ts';
import { Recorder, type Recording } from './recording.ts';
import { prepareRunway, type RunwayStart } from './runway.ts';
import type { Terrain } from './terrain.ts';
import { World } from './world.ts';
import type { WorldReads } from './world-view.ts';

const DEG = Math.PI / 180;

/** Part changes of the runway plane over the reference plane (`test/fixtures/plane.craft.json`). */
export const RUNWAY_PARTS: Readonly<Record<string, Record<string, number>>> = {
  tail: { length: 4, bays: 5 },
  fin: { span: 2.5, mass: 100, bays: 3, controlBays: 2 },
  wingR: { span: 14, taper: 1, mass: 610 },
  wingL: { span: 14, taper: 1, mass: 610 },
  tailplaneR: { span: 3, mass: 100 },
  tailplaneL: { span: 3, mass: 100 },
};
/** Where the moved parts join the longer tail. */
export const RUNWAY_JOINS: Readonly<Record<string, string>> = { fin: 'side-2-0', tailplaneR: 'side-4-3', tailplaneL: 'side-4-1' };
/** The runway plane's engine thrust, newtons. */
export const RUNWAY_THRUST = 12000;

/**
 * Member area, square metres, of the main gear's carbon bracket: the gear's fuse (17.3). Carbon is
 * brittle, so the bracket breaks without yielding and the leg leaves whole. At 4e-4 it holds the
 * take-off, a 0.55 m/s touchdown and the braked rollout, and breaks at a 4.4 m/s touchdown; 3e-4
 * breaks in the braked rollout, 2e-4 at rest (ER 017).
 */
export const GEAR_FUSE_AREA = 5e-4;

/** The runway plane's gear: main legs under the fuselage on a carbon fuse bracket, tail legs on the tail's second bay. */
export function runwayGear() {
  const a = { ...planeGear('gA', 'fuselage', 'side-0-2', 1.5), bracketMaterial: 'carbon' as const, bracketArea: GEAR_FUSE_AREA };
  const b = planeGear('gB', 'tail', 'side-1-2', 0.8);
  return [
    { ...a, mirror: true, strutLength: 1.6, wheels: { ...a.wheels!, radius: 0.6, mass: 60 } },
    { ...b, mirror: true, wheels: { ...b.wheels!, radius: 0.6, track: 2.4, mass: 60 } },
  ];
}

/** The runway plane's craft file, built from the reference plane's. */
export function runwayPlaneText(planeText: string): string {
  const base = JSON.parse(planeText) as { parts: { id: string; type: string; params: Record<string, unknown> }[]; joins: { child: string; parentPort: string }[] };
  for (const j of base.joins) if (RUNWAY_JOINS[j.child]) j.parentPort = RUNWAY_JOINS[j.child]!;
  for (const p of base.parts) {
    if (RUNWAY_PARTS[p.id]) p.params = { ...p.params, ...RUNWAY_PARTS[p.id] };
    if (p.type === 'engine') p.params = { ...p.params, maxThrust: RUNWAY_THRUST };
  }
  const { file } = withGear(loadCraft(JSON.stringify(base)).file, runwayGear());
  return saveCraft(file);
}

/** The take-off: when to open the throttle, when to rotate, when to retract, how high to climb. */
export interface TakeoffPlan {
  /** Step the throttle opens to full. */
  throttleAt: number;
  /** Airspeed, m/s, at which the pilot starts flying the elevator. */
  rotateSpeed: number;
  /** Pitch the pilot holds, degrees. */
  pitch: number;
  /** Height of the centre of mass above the runway, metres, at which the gear retracts. */
  retractHeight: number;
  /** Height at which the climb is done. */
  climbHeight: number;
}

export const TAKEOFF: TakeoffPlan = { throttleAt: 120, rotateSpeed: 28, pitch: 8, retractHeight: 30, climbHeight: 150 };

/** The pilot looks every this many steps (10 Hz). */
export const TAKEOFF_PERIOD = 6;

/** How high the lowest wheel must be, metres, to count as off the runway. */
const LIFT_CLEAR = 0.2;

/**
 * A pilot that flies the runway plane off: full throttle, differential braking on the main wheels to
 * hold the centre line, an elevator pitch hold from the rotate speed, a rudder heading hold, hands
 * off the ailerons (the 28 m span's adverse yaw turns any aileron loop round, ER 017), the gear up
 * at the retract height and done at the climb height.
 */
export class TakeoffPilot {
  readonly flight: PlaneFlight;
  readonly plan: TakeoffPlan;
  readonly mech: ReturnType<typeof legMech>['mech'];
  readonly #lockScript: ReturnType<typeof legMech>['script'];
  readonly #strips: ControlStrip[];
  readonly #brakes: [number, number];
  readonly #wheelNodes: number[];
  startZ = Number.NaN;
  liftoffStep = -1;
  rollLength = 0;
  liftoffSpeed = 0;
  retractStep = -1;
  done = false;
  #last = { pitch: 0, heading: 0 };
  #out = { elevator: Number.NaN, rudder: Number.NaN, brakeL: Number.NaN, brakeR: Number.NaN };

  constructor(flight: PlaneFlight, plan: TakeoffPlan = TAKEOFF) {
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

  /** Lowest wheel point above the ground (flat runway at height 0), metres. */
  wheelClearance(world: WorldReads): number {
    const p = world.positions();
    let low = Infinity;
    for (const i of this.#wheelNodes) low = Math.min(low, p[3 * i + 1]! - this.flight.craft.nodes[i]!.radius);
    return low;
  }

  /** Appends the commands for step `step` (before it is taken). */
  commands(batch: CommandBatch, world: WorldReads, step: number): void {
    this.#lockScript(batch, step);
    if (step === 0) {
      for (let t = 0; t < this.flight.thrusterCount; t++) batch.setThrottle(t, 0);
      return;
    }
    const st = planeState(world, this.flight);
    if (Number.isNaN(this.startZ)) this.startZ = st.centre[2];
    if (this.liftoffStep < 0 && step > 200 && this.wheelClearance(world) > LIFT_CLEAR) {
      this.liftoffStep = step;
      this.rollLength = st.centre[2] - this.startZ;
      this.liftoffSpeed = st.speed;
    }
    if (step === this.plan.throttleAt) for (let t = 0; t < this.flight.thrusterCount; t++) batch.setThrottle(t, 1);
    if (this.retractStep < 0 && this.liftoffStep >= 0 && st.height >= this.plan.retractHeight) {
      this.retractStep = step;
      this.mech.press(batch, 'retract', step);
    }
    if (this.retractStep >= 0 && st.height >= this.plan.climbHeight) this.done = true;
    if (step % TAKEOFF_PERIOD === 0) this.#look(batch, st);
  }

  #look(batch: CommandBatch, st: PlaneState): void {
    const period = TAKEOFF_PERIOD * DT;
    const pitchRate = (st.pitch - this.#last.pitch) / period;
    const headingRate = (st.heading - this.#last.heading) / period;
    const headingStep = st.heading - this.#last.heading;
    this.#last = { pitch: st.pitch, heading: st.heading };
    const round = (x: number, by: number): number => Math.round(x / by) * by;
    const limit = (x: number, a: number): number => Math.max(-a, Math.min(a, x));
    const elevator = st.speed >= this.plan.rotateSpeed ? round(limit(this.plan.pitch - st.pitch - 2 * pitchRate, 25), 0.5) : 0;
    const rudder = st.speed > 3 ? round(limit(-st.heading - headingRate, 20), 0.5) : 0;
    // Differential braking on the roll: the wheel on the side the plane drifts to brakes.
    let brakeL = 0;
    let brakeR = 0;
    if (this.liftoffStep < 0) {
      const e = st.heading + headingStep;
      const torque = round(Math.min(4000, 1500 * Math.abs(e)), 50);
      if (e > 0) brakeL = torque;
      else brakeR = torque;
    }
    const set = (c: 'elevator' | 'rudder', deg: number): void => {
      for (const s of this.#strips) if (s.control === c) batch.setAeroDeflection(s.element, s.sign * deg * DEG);
    };
    if (elevator !== this.#out.elevator) set('elevator', elevator);
    if (rudder !== this.#out.rudder) set('rudder', rudder);
    if (brakeL !== this.#out.brakeL) batch.setJointTarget(this.#brakes[0], JOINT_ROTOR, 0, 100, brakeL);
    if (brakeR !== this.#out.brakeR) batch.setJointTarget(this.#brakes[1], JOINT_ROTOR, 0, 100, brakeR);
    this.#out = { elevator, rudder, brakeL, brakeR };
  }
}

/** The runway plane at rest on the runway, with what `planeState` needs. */
export function runwayFlight(planeText: string, field?: Terrain): { start: RunwayStart; flight: PlaneFlight } {
  const start = prepareRunway(runwayPlaneText(planeText), field);
  const craft: Craft = start.loaded.craft;
  let mass = 0;
  for (const n of craft.nodes) mass += n.mass;
  const nodesOf = (id: string): number[] => [...new Set(craft.tree.find((t) => t.id === id)!.nodeOf)];
  const pick = (id: string, key: (i: number) => number): number => nodesOf(id).reduce((b, i) => (key(i) > key(b) ? i : b));
  const nose = pick('nose', (i) => craft.nodes[i]!.z);
  const marks = {
    nose,
    tail: pick('engine', (i) => -craft.nodes[i]!.z - Math.abs(craft.nodes[i]!.x) - Math.abs(craft.nodes[i]!.y - craft.nodes[nose]!.y)),
    right: pick('wingR', (i) => craft.nodes[i]!.x),
    left: pick('wingL', (i) => -craft.nodes[i]!.x),
  };
  const flight = { loaded: start.loaded, craft, setup: start.setup, controls: controlStrips(craft), thrusterCount: start.thrusterCount, segmentOf: start.segmentOf, mass, marks } as unknown as PlaneFlight;
  return { start, flight };
}

/** A take-off flown and recorded, with its measurements. */
export interface FlownTakeoff {
  recording: Recording;
  pilot: TakeoffPilot;
  stanceDegrees: number;
  steps: number;
  /** Breaks, yields and broken joints over the whole run. */
  badEvents: number;
  maxSubsteps: number;
  /** Height and speed at the end. */
  endHeight: number;
  endSpeed: number;
  endClimb: number;
  /** Smallest gap, metres, between a folded gear part and the rest of the craft, 6 s after the retract. */
  foldClearance: number;
  /** Pitch, degrees, just before the retract and its largest change over the 6 s that follow. */
  retractPitch: number;
  retractPitchShift: number;
}

/**
 * Flies the runway plane off the runway in a fresh world on `core`, recording every step, until the
 * climb is done and the gear has had 6 s to fold (or `maxSteps`). `onStep` is called after each step.
 */
export function recordTakeoff(core: Core, planeText: string, plan: TakeoffPlan = TAKEOFF, maxSteps = 4000, onStep?: (step: number, pilot: TakeoffPilot) => void): FlownTakeoff {
  const { start, flight } = runwayFlight(planeText);
  const world = new World(core);
  try {
    const pilot = new TakeoffPilot(flight, plan);
    const rec = new Recorder(world);
    const r = rec.setup(start.setup);
    if (r.rejected > 0) throw new Error(`takeoff: the core refused ${r.rejected} setup commands`);
    const craft = flight.craft;
    const gear = new Set<number>();
    const body = new Set<number>();
    for (const t of craft.tree) for (const i of t.nodeOf) (/^g[AB]/.test(t.id) ? (t.id.endsWith('Bracket') ? null : gear) : body)?.add(i);
    for (const i of gear) body.delete(i);
    let bad = 0;
    let maxSubsteps = 0;
    let foldClearance = Number.NaN;
    let retractPitch = Number.NaN;
    let retractPitchShift = 0;
    let s = 0;
    for (; s < maxSteps; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      maxSubsteps = Math.max(maxSubsteps, rec.step(batch));
      for (const e of world.events()) if (e.kind === EVENT_BREAK || e.kind === EVENT_YIELD || e.kind === EVENT_JOINT_BROKEN) bad++;
      onStep?.(s, pilot);
      if (pilot.retractStep >= 0) {
        const since = s - pilot.retractStep;
        const pitch = planeState(world, flight).pitch;
        if (since === 0) retractPitch = pitch;
        else if (since <= 360) retractPitchShift = Math.max(retractPitchShift, Math.abs(pitch - retractPitch));
        if (since === 360) {
          const p = world.positions();
          let m = Infinity;
          for (const i of gear)
            for (const j of body) m = Math.min(m, Math.hypot(p[3 * i]! - p[3 * j]!, p[3 * i + 1]! - p[3 * j + 1]!, p[3 * i + 2]! - p[3 * j + 2]!) - craft.nodes[i]!.radius - craft.nodes[j]!.radius);
          foldClearance = m;
        }
        if (pilot.done && since >= 360) break;
      }
    }
    const end = planeState(world, flight);
    return { recording: rec.finish(), pilot, stanceDegrees: start.stanceDegrees, steps: rec.steps, badEvents: bad, maxSubsteps, endHeight: end.height, endSpeed: end.speed, endClimb: end.climb, foldClearance, retractPitch, retractPitchShift };
  } finally {
    world.free();
  }
}
