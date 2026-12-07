/**
 * Purpose: the craft page's Flight group (plan 017, phase 17.5): the scenes that show the gear plane's
 * flight and its crashes, the status line they share and the chase camera.
 *
 * - Four scenes replay a committed recording to its hash: the whole runway flight, the gear-up landing,
 *   the hard landing and Plan 016's wing fold. The recording carries the pilot's commands, so the page
 *   needs no pilot, only the craft and the field the recording was made on.
 * - One scene is live: the runway plane at rest on the runway, flown with the plane keys, with the gear's
 *   Retract and Deploy buttons and the wheel brakes.
 * - `FlightWatcher` turns the page's readout and the gear hinges' angles into the status line: speed,
 *   height, sink rate, gear state and phase of flight. The recording does not say which phase the pilot
 *   was in, so the phase is judged from what is seen (clear of the ground or not, climbing or sinking).
 * - `chaseCamera` keeps the plane and the runway in one picture.
 *
 * Value: every new scene ends on a hash a headless browser can compare, and a person can see the flight.
 * Nothing here reaches the core except the live scene's commands, which are plain joint and control commands.
 */

import { JOINT_ROTOR } from './commands.ts';
import type { Scenario } from './craft-page.ts';
import type { Flight } from './flight.ts';
import { legMech, PLANE_LOCK_BREAK, type Mech } from './mech-scenes.ts';
import type { Craft } from './parts/assemble.ts';
import { loadCraft } from './parts/craft-file.ts';
import type { PlaneFlight } from './plane-flight.ts';
import { LoadMeter, PlaneKeyboard } from './plane-page.ts';
import { RUNWAY_LENGTH } from './runway.ts';
import { BELLY_LANDING, crashField, FLIGHT, HARD_LANDING } from './runway-flight.ts';
import { softWingCrash } from './self-scenes.ts';
import { runwayFlight } from './takeoff.ts';
import { flatTerrain } from './terrain.ts';
import type { WorldReads } from './world-view.ts';

export type FlightKind = 'flightrun' | 'flyit' | 'gearup' | 'hardland' | 'wingfold';
export const FLIGHT_KINDS: readonly FlightKind[] = ['flightrun', 'flyit', 'gearup', 'hardland', 'wingfold'];

export function isFlightKind(value: string): value is FlightKind {
  return FLIGHT_KINDS.some((k) => k === value);
}

/** A committed recording a scene replays (served from the page's folder), with the hash it must end on. */
export interface Recorded {
  file: string;
  label: string;
  steps: number;
  hash: bigint;
}

/** The recordings of the four replayed scenes: the hash is the one the plan's tests and the native replays check. */
export const RECORDED: Readonly<Record<'flightrun' | 'gearup' | 'hardland' | 'wingfold', Recorded>> = {
  flightrun: { file: 'flight.rcrd', label: 'runway flight', steps: 16625, hash: 0x669fb210c820d0e9n },
  gearup: { file: 'plane-belly-landing.rcrd', label: 'gear-up landing', steps: 4274, hash: 0x1e657d7cfafcb2edn },
  hardland: { file: 'plane-hard-landing.rcrd', label: 'hard landing', steps: 5361, hash: 0x5cc1d5c432e872e9n },
  wingfold: { file: 'self-wing.rcrd', label: 'wing fold', steps: 300, hash: 0x2c54ed0bc1690bfan },
};

type V3 = readonly [number, number, number];

/** The strut hinges of a craft with gear: their numbers in the core, and the angle each has when stowed. */
export interface GearProbe {
  joints: number[];
  stow: number[];
}

export function gearProbe(craft: Craft): GearProbe {
  const retract = craft.actions.find((a) => a.name === 'retract');
  const joints: number[] = [];
  const stow: number[] = [];
  craft.joints.forEach((j, k) => {
    if (j.kind === 'slider') return;
    const id = craft.tree[j.child]!.id;
    if (!id.endsWith('Strut')) return;
    const target = retract?.targets.find((t) => t.joint === id);
    if (target === undefined || target.scale === 0) return;
    joints.push(k);
    stow.push(target.scale);
  });
  return { joints, stow };
}

/** How far the struts are folded, 0 (down) to 1 (stowed): the mean over the struts of angle over stowed angle. */
export function gearFraction(probe: GearProbe, angles: ArrayLike<number>): number {
  if (probe.joints.length === 0) return 0;
  let sum = 0;
  for (const [i, k] of probe.joints.entries()) sum += Math.max(0, Math.min(1, (angles[k] ?? 0) / probe.stow[i]!));
  return sum / probe.joints.length;
}

export type GearState = 'down' | 'up' | 'retracting' | 'deploying';
export type Phase = 'at rest' | 'take-off roll' | 'climb' | 'level flight' | 'descent' | 'final approach' | 'landing roll' | 'stopped';

/** What the status line is built from, each frame (the page's readout). */
export interface FlightSample {
  /** Lowest point's clearance above the ground, metres. */
  altitude: number;
  speed: number;
  /** Vertical speed, metres per second, up positive. */
  climb: number;
}

/** Clear of the ground above this (metres): flying. */
export const LIFT_CLEARANCE = 0.3;
/** Folded this far (0..1) or less counts as down, this far or more as up. */
const DOWN_BELOW = 0.04;
const UP_ABOVE = 0.96;

/**
 * Turns what the page reads each frame into the flight line. The phase is a judgment from what is
 * seen: the plane's own pilot is not in a recording. The sink at touchdown is the sink the frame
 * before the wheels touched, so at fast replay rates it is as old as one frame.
 */
export class FlightWatcher {
  phase: Phase = 'at rest';
  gear: GearState = 'down';
  fraction = 0;
  speed = 0;
  height = 0;
  sink = 0;
  /** Sink rate, m/s, as the plane came down onto the ground after flying, or `null` before it has. */
  touchdownSink: number | null = null;
  #flown = false;
  #air = false;
  #lastSink = 0;
  #lastFraction = 0;
  readonly #probe: GearProbe | null;

  constructor(probe: GearProbe | null) {
    this.#probe = probe;
  }

  look(s: FlightSample, angles: ArrayLike<number> | null): void {
    this.speed = s.speed;
    this.height = Math.max(0, s.altitude);
    this.sink = Math.max(0, -s.climb);
    const air = s.altitude > LIFT_CLEARANCE;
    if (this.#flown && this.#air && !air && this.touchdownSink === null) this.touchdownSink = this.#lastSink;
    if (air) this.#flown = true;
    this.#air = air;
    this.#lastSink = this.sink;
    if (!this.#flown) this.phase = s.speed < 1 ? 'at rest' : 'take-off roll';
    else if (air) this.phase = s.climb > 1.5 ? 'climb' : s.climb < -0.8 ? (s.altitude < 15 ? 'final approach' : 'descent') : 'level flight';
    else this.phase = s.speed < 0.5 ? 'stopped' : 'landing roll';
    if (angles !== null && this.#probe !== null) {
      const f = gearFraction(this.#probe, angles);
      const moved = f - this.#lastFraction;
      this.gear = f <= DOWN_BELOW ? 'down' : f >= UP_ABOVE ? 'up' : moved > 1e-4 ? 'retracting' : moved < -1e-4 ? 'deploying' : this.gear === 'up' || this.gear === 'retracting' ? 'retracting' : 'deploying';
      this.fraction = f;
      this.#lastFraction = f;
    }
  }

  /** The line: `phase P · speed S m/s · height H m · sink R m/s · gear G`, and the touchdown once there is one. */
  text(): string {
    const td = this.touchdownSink === null ? '' : ` · touchdown sink ${this.touchdownSink.toFixed(2)} m/s`;
    return `phase ${this.phase} · speed ${this.speed.toFixed(1)} m/s · height ${this.height.toFixed(1)} m · sink ${this.sink.toFixed(1)} m/s · gear ${this.gear}${td}`;
  }
}

// ---- the chase camera --------------------------------------------------------------------------

/** Where a camera goes to see the plane and the runway together: the eye, and the point it looks at. */
export interface ChaseView {
  eye: V3;
  look: V3;
}

/**
 * The camera sits behind the plane (against its heading, in the horizontal plane), higher and further
 * back the further the plane is from the runway, and looks at a point between the plane and the
 * runway, nearer the runway the further away the plane is. Both points are in one frame (the page's
 * render frame). `forward` need not be a unit vector; a zero one means +z.
 */
export function chaseCamera(plane: V3, forward: V3, anchor: V3): ChaseView {
  let fx = forward[0];
  let fz = forward[2];
  const fl = Math.hypot(fx, fz);
  if (fl < 1e-6) {
    fx = 0;
    fz = 1;
  } else {
    fx /= fl;
    fz /= fl;
  }
  const d = Math.hypot(anchor[0] - plane[0], anchor[2] - plane[2]);
  const back = Math.min(420, 28 + 0.22 * d);
  const up = Math.min(200, 7 + 0.1 * d);
  const side = Math.min(60, 0.04 * d);
  // Toward the runway, but never so far that the plane leaves the picture: the look point stays within 0.4 of the back distance of the plane (about 22 degrees off the camera's axis).
  const w = Math.min((0.55 * d) / (d + 250), d > 0 ? (0.4 * back) / d : 0);
  const look: V3 = [plane[0] + w * (anchor[0] - plane[0]), plane[1] + w * (anchor[1] - plane[1]), plane[2] + w * (anchor[2] - plane[2])];
  // The camera stands a little to the plane's right as well (its right is (fz, -fx) with y up), so a plane flying straight at the camera is not a dot.
  const eye: V3 = [plane[0] - fx * back + fz * side, plane[1] + up, plane[2] - fz * back - fx * side];
  return { eye, look };
}

/** The plane's heading in the horizontal plane, from its tail to its nose (positions in any one frame). */
export function planeForward(positions: ArrayLike<number>, nose: number, tail: number): V3 {
  return [positions[3 * nose]! - positions[3 * tail]!, 0, positions[3 * nose + 2]! - positions[3 * tail + 2]!];
}

// ---- the scenes --------------------------------------------------------------------------------

/** Brake torque on each main wheel for the page's Brake button, newton-metres (the pilots' cap is 4500 per wheel). */
export const PAGE_BRAKE = 3000;

/** The runway strip the plane scenes draw, metres: x and z limits. */
export interface Strip {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

const RUNWAY_STRIP: Strip = { x0: -15, x1: 15, z0: 0, z1: RUNWAY_LENGTH };
/** Where the crash scenes' plane lands: a strip along the line it comes in on. */
const APRON_STRIP: Strip = { x0: -15, x1: 15, z0: 2000, z1: 2400 };

function chaseOf(flight: PlaneFlight, strip: Strip): NonNullable<Scenario['chase']> {
  return { anchor: [(strip.x0 + strip.x1) / 2, 0, (strip.z0 + strip.z1) / 2], nose: flight.marks.nose, tail: flight.marks.tail };
}

/** A replayed flight on the runway plane: the craft and the field its recording was made on. */
function replayedFlight(kind: 'flightrun' | 'gearup' | 'hardland', planeText: string): Scenario {
  const crash = kind !== 'flightrun';
  const { start, flight } = runwayFlight(planeText, crash ? crashField() : undefined);
  const strip = crash ? APRON_STRIP : RUNWAY_STRIP;
  return { kind, flight: start, script: null, steps: null, recorded: RECORDED[kind], chase: chaseOf(flight, strip), gear: gearProbe(flight.craft), strip };
}

/** Plan 016's wing fold: the reference plane in a soft crash with its wing root cut, as `self-wing.rcrd` recorded it. */
function wingFold(planeText: string): Scenario {
  const scene = softWingCrash(planeText, { sink: 6, bank: 20, forward: 20, rootKeep: 2, collide: true, self: true });
  const loaded = loadCraft(planeText);
  const flight: Flight = { loaded: { ...loaded, craft: scene.craft }, field: flatTerrain(9, 9, -100, -100, 25), setup: scene.setup, thrusterCount: 0, segmentOf: null };
  return { kind: 'wingfold', flight, script: null, steps: null, self: true, view: [-16, 6, -24], recorded: RECORDED.wingfold };
}

/** The runway plane at rest on the runway, flown by hand: the plane keys, Retract and Deploy, the wheel brakes. */
function flyIt(planeText: string): Scenario {
  const { start, flight } = runwayFlight(planeText);
  const pf: PlaneFlight = { ...flight, trim: { alpha: 0, elevator: 0, throttle: 0 } };
  const keyboard = new PlaneKeyboard(pf);
  const meter = new LoadMeter(pf);
  const { mech: legs, script: lock } = legMech(pf.craft, PLANE_LOCK_BREAK);
  const joint = (id: string): number => pf.craft.joints.findIndex((j) => pf.craft.tree[j.child]!.id === id);
  const brakes = [joint('gAWheelL'), joint('gAWheelR')];
  let gearOut = true;
  let braking = false;
  const mech: Mech = {
    controls: [
      ...legs.controls,
      { id: 'brake', label: 'Brake', title: 'Brake both main wheels (key B)' },
      { id: 'release', label: 'Release', title: 'Let the brakes go (key B)' },
    ],
    press(batch, id, step) {
      if (id === 'brake' || id === 'release') {
        braking = id === 'brake';
        for (const k of brakes) batch.setJointTarget(k, JOINT_ROTOR, 0, 100, braking ? PAGE_BRAKE : 0);
        return;
      }
      gearOut = id === 'deploy';
      legs.press(batch, id, step);
    },
  };
  let world: WorldReads | null = null;
  return {
    kind: 'flyit',
    flight: start,
    script: (batch, step) => {
      if (world) meter.look(world, step + 1);
      lock(batch, step);
      if (step === 0) for (let t = 0; t < pf.thrusterCount; t++) batch.setThrottle(t, 0);
      keyboard.commands(batch, step + 1);
    },
    steps: null,
    bind: (w) => {
      world = w;
    },
    plane: { flight: pf, keyboard, meter },
    mech,
    keys: { g: () => (gearOut ? 'retract' : 'deploy'), b: () => (braking ? 'release' : 'brake') },
    chase: chaseOf(pf, RUNWAY_STRIP),
    gear: gearProbe(pf.craft),
    strip: RUNWAY_STRIP,
  };
}

/** The scenario of a Flight scene, built from the reference plane's craft file. */
export function flightScenario(kind: FlightKind, planeText: string): Scenario {
  switch (kind) {
    case 'flyit':
      return flyIt(planeText);
    case 'wingfold':
      return wingFold(planeText);
    default:
      return replayedFlight(kind, planeText);
  }
}

/** Plans the replayed flights were recorded with, for the tests (each recording's file names its plan). */
export const FLIGHT_PLANS = { flightrun: FLIGHT, gearup: BELLY_LANDING, hardland: HARD_LANDING } as const;
