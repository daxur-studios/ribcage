/**
 * Purpose: the plane in flight (plan 006, phase 6.10). An air start at trim: the reference plane
 * (test/fixtures/plane.craft.json) pitched to its trim angle, its elevator at the trim deflection,
 * its throttle at the drag, launched at cruise speed in level flight; then a control script
 * (elevator, aileron, rudder, throttle) played into it as commands, step by step, the way
 * `flightCommands` plays a throttle into the hopper.
 * Value: a flight is just command lists, so a scripted circuit is a recording that replays to the
 * same hash in Node, in a browser and natively, and the craft page (6.12) flies the same code.
 *
 * Conventions (as `src/aero-reference.ts`): the plane flies towards +z, lift is +y, the right wing
 * is +x. The plane is live (only its never-live segments, the pod and the engine, are rigid
 * bodies), its wings never sleep, and the in-flight rule of 6.7 keeps the rest awake.
 *
 * Controls in a script are offsets from trim in radians (elevator and rudder) or the roll command
 * (aileron), plus an absolute throttle. Signs: positive elevator pitches the nose up, positive
 * aileron rolls right (right wing down), positive rudder yaws the nose right (towards +x). The
 * commands sent are the strips' own deflections, with the sign each strip needs.
 *
 * Only `+ - * /` and `Math.sqrt` reach the command bytes: the trim is rounded to 1e-4 degree and
 * its sine and cosine come from a short series, so the same script always gives the same bytes.
 */

import { centreOfMass, G, referenceLoads, trim as referenceTrim, type Loads, type Vec } from './aero-reference.ts';
import { CommandBatch } from './commands.ts';
import { aeroElementsFor } from './parts/aero.ts';
import { compileCraft } from './parts/assemble.ts';
import { loadCraft, type LoadedCraft } from './parts/craft-file.ts';
import type { Part } from './parts/part.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';
import type { WorldReads } from './world-view.ts';

/** The step of the core, seconds. */
export const DT = 1 / 60;
/** The core's gravity, m/s². */
export const GRAVITY = 9.81;
const DEG = Math.PI / 180;

/** Cruise speed of the reference plane, m/s (6.9's [assumption]). */
export const CRUISE_SPEED = 70;
/** Height of the centre of mass at the air start, metres. There is no terrain: the air start needs none. */
export const START_HEIGHT = 300;

/** A plane's trim: angle of attack and elevator deflection in radians, throttle 0 to 1. */
export interface PlaneTrim {
  alpha: number;
  /** The elevator strips' deflection (strip sense: negative is trailing edge up, nose up). */
  elevator: number;
  throttle: number;
  /** Roll and yaw trims, radians, in control sense (positive rolls right / yaws right); absent is zero. */
  aileron?: number;
  rudder?: number;
}

/** From step `step` (0-based, applied before that step) the given controls; the others keep their last value. */
export interface ControlKey {
  step: number;
  /** Elevator offset from trim, radians, positive nose up. */
  elevator?: number;
  /** Aileron, radians, positive rolls right. */
  aileron?: number;
  /** Rudder, radians, positive yaws the nose right. */
  rudder?: number;
  /** Throttle, 0 to 1, absolute. */
  throttle?: number;
}

/** A control script: keys in strictly increasing step order. */
export type ControlScript = readonly ControlKey[];

/** One control strip: its core element index and the sign its deflection takes for a positive control (the elevator's adds to the trim deflection). */
export interface ControlStrip {
  element: number;
  control: 'aileron' | 'elevator' | 'rudder';
  sign: number;
}

/** The plane placed for an air start. */
export interface PlaneFlight {
  loaded: LoadedCraft;
  /** The craft as flown: pitched to the trim angle about its centre of mass and lifted to `START_HEIGHT`. */
  craft: LoadedCraft['craft'];
  /** List 0: the craft, the air, the trim controls and the launch. */
  setup: CommandBatch;
  trim: PlaneTrim;
  speed: number;
  controls: ControlStrip[];
  thrusterCount: number;
  /** The core's segment number for each craft segment (the page reads segments, sleep and vessels with it). */
  segmentOf: number[] | null;
  mass: number;
  /** Nodes that give the attitude: the nose tip, the engine's aft end, the two wing tips. */
  marks: { nose: number; tail: number; left: number; right: number };
}

/** Options of the air start. */
export interface PlaneOptions {
  /** Keep the world's atmosphere. The original air start sets still air. */
  aero?: true | 'world';
  speed?: number;
  height?: number;
  /** A trim to fly at instead of the live trim (`LIVE_TRIM_DEGREES`, made for the default speed and height). */
  trim?: PlaneTrim;
  /** Let segments sleep (default true; the in-flight rule keeps them awake). */
  sleeping?: boolean;
  /** Send the collision surface and part tags (default false). */
  collide?: boolean;
  /** With `collide`: turn self-collision on (default false; opt-in). */
  selfCollide?: boolean;
}

/**
 * Sine and cosine of a small angle (|x| up to 0.5 rad) by their series, `+ - * /` only, to well
 * under 1e-15 there. The core has its own; the host needs one only for the air start's pitch.
 */
export function smallSinCos(x: number): [number, number] {
  if (!(Math.abs(x) <= 0.5)) throw new Error(`smallSinCos: ${x} rad is outside ±0.5`);
  const x2 = x * x;
  let s = 0;
  let c = 0;
  let ts = x;
  let tc = 1;
  for (let k = 1; k <= 10; k++) {
    s += ts;
    c += tc;
    ts = (-ts * x2) / ((2 * k) * (2 * k + 1));
    tc = (-tc * x2) / ((2 * k - 1) * (2 * k));
  }
  return [s, c];
}

/** `craft` moved so its centre of mass is at height `height` above x = z = 0. */
function shifted(craft: Part, height: number): Part {
  const { centre } = centreOfMass(craft);
  return { ...craft, nodes: craft.nodes.map((n) => ({ ...n, x: n.x - centre[0], y: n.y - centre[1] + height, z: n.z - centre[2] })) };
}

/**
 * The reference model's trim at `speed` with the plane's centre of mass at `height` (the density
 * there): angle of attack and elevator by `trim` in `src/aero-reference.ts`, and the throttle that
 * matches the drag with the plane's engines. Rounded to 1e-4 degree and 1e-6 throttle.
 */
export function planeTrim(craft: LoadedCraft['craft'], speed = CRUISE_SPEED, height = START_HEIGHT): PlaneTrim {
  const at = shifted(craft, height);
  const { mass } = centreOfMass(at);
  const loads = (alpha: number, elevator: number): Loads => referenceLoads(at, alpha, speed, { aileron: 0, elevator, rudder: 0 });
  const t = referenceTrim(loads, mass * G);
  const alpha = (Math.round(t.alpha / DEG * 1e4) / 1e4) * DEG;
  const elevator = (Math.round(t.elevator / DEG * 1e4) / 1e4) * DEG;
  const drag = loads(alpha, elevator).drag;
  let thrust = 0;
  for (const th of craft.thrusters) thrust += th.maxThrust;
  const throttle = Math.round((drag / thrust) * 1e6) / 1e6;
  return { alpha, elevator, throttle };
}

/** A trim given in degrees (the throttle as it is), in radians. */
export function trimFromDegrees(t: { alpha: number; elevator: number; throttle: number; aileron?: number; rudder?: number }): PlaneTrim {
  return { alpha: t.alpha * DEG, elevator: t.elevator * DEG, throttle: t.throttle, aileron: (t.aileron ?? 0) * DEG, rudder: (t.rudder ?? 0) * DEG };
}

/**
 * The live plane's trim at `CRUISE_SPEED` and `START_HEIGHT`, in degrees, found on the core by
 * `scripts/plane-trim.mjs` (ER 006, phase 6.10): the elastic plane flies at the reference model's
 * angle of attack but needs about 7 degrees more up elevator than the rigid one, less throttle, and
 * a small rudder trim (no aileron trim to speak of). The reference model's trim (`planeTrim`)
 * holds the rigid plane.
 */
export const LIVE_TRIM_DEGREES = { alpha: 5.9517, elevator: -3.7779, throttle: 0.24189, aileron: -0.0009, rudder: 0.0242 } as const;

/**
 * The same for the plane whose fuselage, nose, tail and engine are solid (plan 031, phase 31.7;
 * test/fixtures/plane-solid.craft.json): it no longer bends, so it needs half the up elevator.
 */
export const SOLID_TRIM_DEGREES = { alpha: 5.9559, elevator: -1.9221, throttle: 0.24208, aileron: 0, rudder: -0.0006 } as const;

/** The control strips of a craft, with the sign each takes: ailerons by side, elevators and the rudder by the measured sense. */
export function controlStrips(craft: Part): ControlStrip[] {
  const out: ControlStrip[] = [];
  aeroElementsFor(craft).forEach((e, element) => {
    if (e.control === undefined || e.control === 'flap') return;
    let x = 0;
    let w = 0;
    for (const n of e.nodes) {
      x += n.weight * craft.nodes[n.node]!.x;
      w += n.weight;
    }
    x /= w;
    // A positive deflection raises a strip's effective angle of attack, so it adds force along the
    // strip's normal: +y on the wings and the tailplanes, -x on the fin (chord +z cross span +y).
    // Roll right: more lift on the left wing, less on the right. Nose up: less tail lift. Nose
    // right: a tail force to the left (-x), so the fin's own sign.
    const sign = e.control === 'aileron' ? (x < 0 ? 1 : -1) : e.control === 'elevator' ? -1 : 1;
    out.push({ element, control: e.control, sign });
  });
  return out;
}

/**
 * Loads the plane and builds its air start: the craft pitched up by the trim angle about its centre
 * of mass, which is at `height` above the origin; segments, rigid never-live parts, sleeping on, the
 * air and the elements; the trim deflections and throttle; and the launch, a force on every node of
 * its mass times `speed / DT` along +z plus its weight, so that after step 0 every node moves at
 * `speed` level, whatever the lattice (a uniform acceleration loads no beam), and the air sees the
 * trim angle from step 1.
 */
export function preparePlaneFlight(craftText: string, options: PlaneOptions = {}): PlaneFlight {
  const loaded = loadCraft(craftText);
  const speed = options.speed ?? CRUISE_SPEED;
  const height = options.height ?? START_HEIGHT;
  const level = shifted(loaded.craft, height);
  const trim = options.trim ?? trimFromDegrees(LIVE_TRIM_DEGREES);
  const [s, c] = smallSinCos(trim.alpha);
  const nodes = level.nodes.map((n) => {
    const y = n.y - height;
    return { ...n, y: height + y * c + n.z * s, z: n.z * c - y * s };
  });
  const craft = { ...loaded.craft, nodes };
  const setup = new CommandBatch();
  const segmentOf = compileCraft(setup, craft, { segments: true, rigid: true, aero: options.aero ?? true, ...(options.collide ? { collide: true, selfCollide: options.selfCollide ?? false } : {}) });
  if (options.sleeping ?? true) setup.setSleeping(true);
  const controls = controlStrips(craft);
  setControls(setup, controls, trim, {});
  for (let t = 0; t < craft.thrusters.length; t++) setup.setThrottle(t, trim.throttle);
  let mass = 0;
  for (const [i, n] of craft.nodes.entries()) {
    mass += n.mass;
    setup.addForce(i, 0, n.mass * GRAVITY, (n.mass * speed) / DT);
  }
  return { loaded, craft, setup, trim, speed, controls, thrusterCount: craft.thrusters.length, segmentOf, mass, marks: marksOf(loaded.craft) };
}

function marksOf(craft: LoadedCraft['craft']): PlaneFlight['marks'] {
  const nodesOf = (id: string): number[] => {
    const entry = craft.tree.find((t) => t.id === id);
    if (!entry) throw new Error(`the plane has no part ${id}`);
    return [...new Set(entry.nodeOf)];
  };
  const pick = (id: string, key: (i: number) => number): number => nodesOf(id).reduce((best, i) => (key(i) > key(best) ? i : best));
  const nose = pick('nose', (i) => craft.nodes[i]!.z);
  return {
    nose,
    // The engine's aft face is a ring and its centre; the centre is on the axis.
    tail: pick('engine', (i) => -craft.nodes[i]!.z - Math.abs(craft.nodes[i]!.x) - Math.abs(craft.nodes[i]!.y - craft.nodes[nose]!.y)),
    right: pick('wingR', (i) => craft.nodes[i]!.x),
    left: pick('wingL', (i) => -craft.nodes[i]!.x),
  };
}

/** The deflection commands for controls `c` (offsets from trim; absent ones at zero). */
function setControls(batch: CommandBatch, strips: readonly ControlStrip[], trim: PlaneTrim, c: { elevator?: number; aileron?: number; rudder?: number }): void {
  for (const s of strips) {
    const offset = s.control === 'elevator' ? (c.elevator ?? 0) : s.control === 'aileron' ? (trim.aileron ?? 0) + (c.aileron ?? 0) : (trim.rudder ?? 0) + (c.rudder ?? 0);
    batch.setAeroDeflection(s.element, (s.control === 'elevator' ? trim.elevator : 0) + s.sign * offset);
  }
}

/** Checks a script: whole steps from 1 in strictly increasing order, throttles from 0 to 1, deflections within ±30°. */
export function checkControlScript(script: ControlScript): void {
  let last = 0;
  for (const [i, k] of script.entries()) {
    if (!Number.isInteger(k.step) || k.step <= last) throw new Error(`control key ${i}: step ${k.step} is not a whole number after step ${last}`);
    if (k.throttle !== undefined && !(k.throttle >= 0 && k.throttle <= 1)) throw new Error(`control key ${i}: throttle ${k.throttle} is not from 0 to 1`);
    for (const name of ['elevator', 'aileron', 'rudder'] as const) {
      const v = k[name];
      if (v !== undefined && !(Math.abs(v) <= 30 * DEG)) throw new Error(`control key ${i}: ${name} ${v} rad is not within ±30°`);
    }
    last = k.step;
  }
}

/** The controls in force at `step` (offsets from trim, and the throttle). */
export function controlsAt(flight: PlaneFlight, script: ControlScript, step: number): Required<Omit<ControlKey, 'step'>> {
  const c = { elevator: 0, aileron: 0, rudder: 0, throttle: flight.trim.throttle };
  for (const k of script) {
    if (k.step > step) break;
    if (k.elevator !== undefined) c.elevator = k.elevator;
    if (k.aileron !== undefined) c.aileron = k.aileron;
    if (k.rudder !== undefined) c.rudder = k.rudder;
    if (k.throttle !== undefined) c.throttle = k.throttle;
  }
  return c;
}

/**
 * Appends the commands for step `step`: when a key starts on this step, the deflection of every
 * strip of each control the key sets, and, if it sets the throttle, the throttle of every engine.
 * A step with no key adds nothing.
 */
export function planeCommands(batch: CommandBatch, flight: PlaneFlight, script: ControlScript, step: number): void {
  const key = script.find((k) => k.step === step);
  if (key === undefined) return;
  const strips = flight.controls.filter((s) => key[s.control] !== undefined);
  setControls(batch, strips, flight.trim, key);
  if (key.throttle !== undefined) for (let t = 0; t < flight.thrusterCount; t++) batch.setThrottle(t, key.throttle);
}

/** What the plane is doing: centre of mass, velocity, speed, and the attitude in degrees. */
export interface PlaneState {
  centre: Vec;
  velocity: Vec;
  speed: number;
  /** Height of the centre of mass, metres. */
  height: number;
  /** Direction of flight over the ground, degrees from +z towards +x (right turn positive). */
  heading: number;
  /** Climb angle of the flight path, degrees. */
  climb: number;
  /** Nose pitch above the horizon, degrees (fuselage axis, engine to nose). */
  pitch: number;
  /** Bank, degrees, positive right wing down. */
  roll: number;
  /** Nose heading, degrees from +z towards +x. */
  yaw: number;
  /** Angle of attack and sideslip from the fuselage axis, degrees. */
  alpha: number;
  beta: number;
}

/** Reads the plane's state from the world. Uses only host maths (diagnostics, never commands). */
export function planeState(world: WorldReads, flight: PlaneFlight): PlaneState {
  const p = world.positions();
  const centre: Vec = [0, 0, 0];
  for (const [i, n] of flight.craft.nodes.entries()) {
    centre[0] += n.mass * p[3 * i]!;
    centre[1] += n.mass * p[3 * i + 1]!;
    centre[2] += n.mass * p[3 * i + 2]!;
  }
  for (let k = 0; k < 3; k++) centre[k] = centre[k]! / flight.mass;
  const props = world.vesselProps(0);
  const velocity: Vec = [props.momentum[0] / props.mass, props.momentum[1] / props.mass, props.momentum[2] / props.mass];
  const at = (i: number): Vec => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];
  const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const unit = (a: Vec): Vec => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const axis = unit(sub(at(flight.marks.nose), at(flight.marks.tail)));
  const span = unit(sub(at(flight.marks.right), at(flight.marks.left)));
  const up: Vec = unit([axis[1] * span[2] - axis[2] * span[1], axis[2] * span[0] - axis[0] * span[2], axis[0] * span[1] - axis[1] * span[0]]);
  const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
  const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return {
    centre,
    velocity,
    speed,
    height: centre[1],
    heading: Math.atan2(velocity[0], velocity[2]) / DEG,
    climb: Math.asin(velocity[1] / speed) / DEG,
    pitch: Math.asin(axis[1]) / DEG,
    roll: -Math.asin(span[1]) / DEG,
    yaw: Math.atan2(axis[0], axis[2]) / DEG,
    alpha: Math.atan2(-dot(velocity, up), dot(velocity, axis)) / DEG,
    beta: Math.atan2(dot(velocity, span), dot(velocity, axis)) / DEG,
  };
}

/** A circuit: `turns` right turns of 90 degrees at `bank` degrees, straight legs of `leg` steps between them and half a leg before the first and after the last. */
export interface CircuitPlan {
  bank: number;
  leg: number;
  turns: number;
}

/** The scripted circuit of phase 6.10: four right turns at 30 degrees of bank, 6 s legs; it closes on its start. */
export const CIRCUIT: CircuitPlan = { bank: 30, leg: 360, turns: 4 };

/** The pilot looks every this many steps (2 Hz). */
export const PILOT_PERIOD = 30;

/**
 * A simple pilot that writes a control script while it flies: every `PILOT_PERIOD` steps it reads
 * the plane (`planeState`, host maths) and sets the aileron to hold a bank (the turn's, or on a leg
 * a small one that holds the leg's heading), the elevator to hold the start height and pull the
 * turn's extra lift, and the throttle to hold cruise speed. Its outputs are rounded (0.5 degree,
 * 0.01 throttle) and a key is written only when one changes, so the script is short and is the
 * flight: replaying the recorded commands needs no pilot, and gives the same hash on any core.
 */
export class CircuitPilot {
  readonly script: ControlKey[] = [];
  /** Heading flown so far, degrees, unwrapped (360 after a closed circuit of right turns). */
  heading = 0;
  turnsDone = 0;
  done = false;
  private phase: 'leg' | 'turn' = 'leg';
  private target = 0;
  private legEnd: number;
  private lastHeading = 0;
  private lastRoll = 0;
  private current: { aileron: number; elevator: number; throttle: number };

  readonly flight: PlaneFlight;
  readonly plan: CircuitPlan;
  readonly height: number;
  /** Times the elevator gains: a plane that does not bend answers the elevator about twice as strongly. */
  readonly elevatorGain: number;

  constructor(flight: PlaneFlight, plan: CircuitPlan = CIRCUIT, height = START_HEIGHT, elevatorGain = 1) {
    this.elevatorGain = elevatorGain;
    this.flight = flight;
    this.plan = plan;
    this.height = height;
    this.legEnd = plan.leg / 2;
    this.current = { aileron: 0, elevator: 0, throttle: flight.trim.throttle };
  }

  /** Appends the commands for step `step` (1-based, before the step), first looking at the plane if it is the pilot's turn to. */
  commands(batch: CommandBatch, world: WorldReads, step: number): void {
    if (step % PILOT_PERIOD === 0 && !this.done) this.look(world, step);
    planeCommands(batch, this.flight, this.script, step);
  }

  private look(world: WorldReads, step: number): void {
    const st = planeState(world, this.flight);
    let d = st.heading - this.lastHeading;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    this.heading += d;
    this.lastHeading = st.heading;
    const rollRate = (st.roll - this.lastRoll) / (PILOT_PERIOD * DT);
    this.lastRoll = st.roll;
    const { plan } = this;
    if (this.phase === 'leg' && step >= this.legEnd) {
      if (this.turnsDone === plan.turns) {
        this.done = true;
        return;
      }
      this.phase = 'turn';
      this.target += 90;
    }
    // Roll out a little early: the roll-out itself turns the plane a few degrees more.
    if (this.phase === 'turn' && this.heading >= this.target - 8) {
      this.phase = 'leg';
      this.turnsDone++;
      this.legEnd = step + (this.turnsDone === plan.turns ? plan.leg / 2 : plan.leg);
    }
    const round = (x: number, by: number): number => Math.round(x / by) * by;
    const limit = (x: number, a: number): number => Math.max(-a, Math.min(a, x));
    const bank = this.phase === 'turn' ? plan.bank : limit(2 * (this.target - this.heading), 10);
    const aileron = limit(round(0.2 * (bank - st.roll) - 0.08 * rollRate, 0.5), 6);
    // Gains halved in 6.11, when the tailplane got a full-span elevator (twice the authority); the turn feed-forward measured down to 6.
    const elevator = limit(round(this.elevatorGain * (0.05 * (this.height - st.height) - 0.2 * st.velocity[1] + 6 * (1 / Math.cos(st.roll * DEG) - 1)), 0.5 * this.elevatorGain), 6);
    const throttle = Math.max(0, Math.min(1, round(this.flight.trim.throttle + 0.05 * (this.flight.speed - st.speed), 0.01)));
    const key: ControlKey = { step };
    if (aileron !== this.current.aileron) key.aileron = aileron * DEG;
    if (elevator !== this.current.elevator) key.elevator = elevator * DEG;
    if (throttle !== this.current.throttle) key.throttle = throttle;
    this.current = { aileron, elevator, throttle };
    if (key.aileron !== undefined || key.elevator !== undefined || key.throttle !== undefined) this.script.push(key);
  }
}

/** A circuit flown and recorded: the recording, the pilot that flew it, and the most substeps a step took. */
export interface FlownCircuit {
  recording: Recording;
  pilot: CircuitPilot;
  maxSubsteps: number;
}

/**
 * Flies `flight` round a circuit with a `CircuitPilot` in `world` (a fresh world), recording every
 * step's commands, and stops when the pilot is done (or after `maxSteps`).
 */
export function recordCircuit(world: World, flight: PlaneFlight, plan: CircuitPlan = CIRCUIT, maxSteps = 12000, elevatorGain = 1): FlownCircuit {
  const pilot = new CircuitPilot(flight, plan, START_HEIGHT, elevatorGain);
  const rec = new Recorder(world);
  rec.setup(flight.setup);
  let maxSubsteps = 0;
  for (let s = 1; s <= maxSteps; s++) {
    const batch = new CommandBatch();
    pilot.commands(batch, world, s);
    if (pilot.done) break;
    maxSubsteps = Math.max(maxSubsteps, rec.step(batch));
  }
  return { recording: rec.finish(), pilot, maxSubsteps };
}
