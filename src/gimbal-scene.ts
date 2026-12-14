/**
 * Purpose: plan 023, phase 23.1: "Gimbal hold". The tall rocket lifts off at full thrust into a
 * 15 m/s side wind; a host controller steers the engine's gimbal to hold it upright.
 * Value: the roadmap's gimbal check, and the pattern a consuming game uses for any controller: read
 * the state after step N, send the commands before step N+1, record them. A replay of the
 * recording gives the same hash without running the controller.
 *
 * The controller (Opus-reviewed, ER 023, 23.1) is a PD loop on the rocket's lean. The lean `e` is
 * the horizontal part of the unit axis from the engine to the pod's tip (its length is the sine of
 * the tilt). Pushing the engine's end of the rocket toward the side it leans to turns it back, so
 * the wanted sideways push is `KP e + KD de/dt`, in world terms; it is turned into the two gimbal
 * angles by projecting it on the engine frame the core uses (`setupGimbal`): `q` along the frame's
 * x, `p` along minus its y. The core holds both within the limit and turns them at the slew rate,
 * so the controller needs no clamp of its own; it clamps only so the record says what is sent.
 * Since phase 23.8 the gimbal is in the craft file (`gimbalCraftFile`).
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { EVENT_BREAK } from './core.ts';
import { prepareFlight, type Flight } from './flight.ts';
import { partNodes } from './landing.ts';
import { AIR_RHO0, AIR_SCALE_HEIGHT, AIR_SOUND_SPEED } from './parts/aero.ts';
import { buildControls } from './parts/controls.ts';
import { parseCraft, saveCraft } from './parts/craft-file.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';

type V3 = [number, number, number];

/** The side wind, m/s along +x. */
export const GIMBAL_WIND = 15;
/** The gimbal's limit on each angle, radians (6°). */
export const GIMBAL_LIMIT = (6 * Math.PI) / 180;
/** The gimbal's slew rate, radians per second (30°/s). */
export const GIMBAL_RATE = (30 * Math.PI) / 180;
/** Controller gains: gimbal radians per unit lean, and per unit lean a second (ER 023, 23.1). */
export const GIMBAL_KP = 0.5;
export const GIMBAL_KD = 0.5;
/** The flight: 12 s at full thrust from the pad. */
export const GIMBAL_STEPS = 720;
const DT = 1 / 60;

/** The tall rocket on the pad, its thruster and the nodes the controller reads. */
export interface GimbalRocket {
  flight: Flight;
  tail: number;
  head: number;
  /** The node that fixes the engine frame: an engine ring node. */
  ref: number;
  /** The pod's top node. */
  tip: number;
}

/** The rocket's craft file with a gimbal (`gimbal`) on its engine. */
export function gimbalCraftFile(craftText: string): string {
  const file = parseCraft(craftText);
  file.controls = [{ id: 'gimbal', type: 'gimbal', engine: 'engine', limit: GIMBAL_LIMIT, rate: GIMBAL_RATE }];
  return saveCraft(file);
}

/** The setup: the craft on the landing field, the side wind, and (with `gimbal`) the gimbal. */
export function prepareGimbalRocket(core: Core, craftText: string, gimbal: boolean): GimbalRocket {
  const flight = prepareFlight(gimbal ? gimbalCraftFile(craftText) : craftText);
  const craft = flight.loaded.craft;
  const t = craft.thrusters[0];
  if (!t) throw new Error('the craft has no thruster');
  const ref = partNodes(craft, 'engine').find((i) => i !== t.tail && i !== t.head);
  if (ref === undefined) throw new Error('the engine has no ring node');
  const pod = partNodes(craft, 'pod');
  let tip = pod[0]!;
  for (const i of pod) if (craft.nodes[i]!.y > craft.nodes[tip]!.y) tip = i;
  flight.setup.setAir(AIR_RHO0, AIR_SCALE_HEIGHT, [GIMBAL_WIND, 0, 0], AIR_SOUND_SPEED);
  buildControls(core, flight.setup, flight.loaded.file, craft);
  flight.setup.setThrottle(0, 1);
  return { flight, tail: t.tail, head: t.head, ref, tip };
}

const sub = (p: Float64Array, a: number, b: number): V3 => [p[3 * a]! - p[3 * b]!, p[3 * a + 1]! - p[3 * b + 1]!, p[3 * a + 2]! - p[3 * b + 2]!];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The rocket's tilt from vertical, radians, and its lean vector (horizontal part of the unit axis). */
export function leanOf(rocket: GimbalRocket, pos: Float64Array): { tilt: number; lean: V3 } {
  const a = unit(sub(pos, rocket.tip, rocket.head));
  return { tilt: Math.acos(Math.max(-1, Math.min(1, a[1]))), lean: [a[0], 0, a[2]] };
}

/** The PD controller: reads the positions after a step, adds the gimbal target for the next. */
export class GimbalController {
  #prev: V3 | null = null;
  /** The last target sent, radians [p, q]. */
  last: [number, number] = [0, 0];

  readonly rocket: GimbalRocket;

  constructor(rocket: GimbalRocket) {
    this.rocket = rocket;
  }

  commands(pos: Float64Array, batch: CommandBatch): void {
    const { lean } = leanOf(this.rocket, pos);
    const rate: V3 = this.#prev === null ? [0, 0, 0] : [(lean[0] - this.#prev[0]) / DT, 0, (lean[2] - this.#prev[2]) / DT];
    this.#prev = lean;
    const want: V3 = [GIMBAL_KP * lean[0] + GIMBAL_KD * rate[0], 0, GIMBAL_KP * lean[2] + GIMBAL_KD * rate[2]];
    // The engine frame, as the core builds it.
    const z = unit(sub(pos, this.rocket.head, this.rocket.tail));
    const d = sub(pos, this.rocket.ref, this.rocket.tail);
    const k = dot(d, z);
    const x = unit([d[0] - z[0] * k, d[1] - z[1] * k, d[2] - z[2] * k]);
    const y = cross(z, x);
    const clamp = (v: number) => Math.max(-GIMBAL_LIMIT, Math.min(GIMBAL_LIMIT, v));
    const p = clamp(-dot(want, y));
    const q = clamp(dot(want, x));
    this.last = [p, q];
    batch.setGimbal(0, p, q);
  }
}

export interface GimbalRun {
  /** Largest tilt over the flight, degrees, and over its second half. */
  maxTiltDeg: number;
  lateTiltDeg: number;
  /** Tilt at the end, degrees. */
  endTiltDeg: number;
  /** Largest gimbal target sent, degrees, and the share of steps at the limit. */
  maxGimbalDeg: number;
  saturated: number;
  /** Height of the tip at the end, metres. */
  height: number;
  breaks: number;
  hash: bigint;
  recording: Recording;
}

/** Flies the rocket for `steps`, with the controller when `gimbal`, recording every command list. */
export function runGimbalHold(core: Core, craftText: string, gimbal: boolean, steps = GIMBAL_STEPS, onSecond?: (s: number) => void): GimbalRun {
  const rocket = prepareGimbalRocket(core, craftText, gimbal);
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    const setup = rec.setup(rocket.flight.setup);
    if (setup.rejected > 0) throw new Error(`${setup.rejected} setup records refused`);
    const ctl = gimbal ? new GimbalController(rocket) : null;
    let maxTilt = 0;
    let lateTilt = 0;
    let maxGimbal = 0;
    let atLimit = 0;
    let breaks = 0;
    let pos = world.positions();
    for (let s = 0; s < steps; s++) {
      const batch = new CommandBatch();
      if (ctl) {
        ctl.commands(pos, batch);
        const g = Math.max(Math.abs(ctl.last[0]), Math.abs(ctl.last[1]));
        maxGimbal = Math.max(maxGimbal, g);
        if (g >= GIMBAL_LIMIT - 1e-12) atLimit++;
      }
      rec.step(batch);
      for (const e of world.events()) if (e.kind === EVENT_BREAK) breaks++;
      pos = world.positions();
      const { tilt } = leanOf(rocket, pos);
      maxTilt = Math.max(maxTilt, tilt);
      if (s >= steps / 2) lateTilt = Math.max(lateTilt, tilt);
      if (onSecond && (s + 1) % 60 === 0) onSecond((s + 1) / 60);
    }
    const deg = 180 / Math.PI;
    return {
      maxTiltDeg: maxTilt * deg,
      lateTiltDeg: lateTilt * deg,
      endTiltDeg: leanOf(rocket, pos).tilt * deg,
      maxGimbalDeg: maxGimbal * deg,
      saturated: steps > 0 ? atLimit / steps : 0,
      height: pos[3 * rocket.tip + 1]!,
      breaks,
      hash: world.stateHash,
      recording: rec.finish(),
    };
  } finally {
    world.free();
  }
}
