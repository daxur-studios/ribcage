/**
 * Purpose: plan 023, phase 23.2: "RCS turn". The hopper with four RCS blocks on its tank falls
 * free, high above the field with no air, and a host controller fires the blocks in short pulses
 * to turn it 90° about its long axis and stop it there.
 * Value: the roadmap's RCS check, and a second controller that follows the rule of ER 023, 23.0:
 * read the state after step N, send the commands before step N+1, record them, so a replay of the
 * recording lands on the same hash with no controller running.
 *
 * The controller follows a braking curve. The yaw `θ` is the heading of the line from block 2's
 * mount to block 0's mount, which are the tank's own (rigid) nodes, so the blocks' small shake on
 * their mounts is not read as turning; its rate `ω` is the change over one step. The wanted rate is
 * `sign(e) min(ω_max, sqrt(2 · BRAKE · α · |e|))` for the error `e` to the target, `α` the turning
 * rate one set of nozzles gives at full throttle (their torque over the craft's moment of inertia
 * about the vertical through its centre of mass, both worked out from the craft at the start). Each
 * step it asks for the throttle that would close the rate gap over `RCS_CLOSE` seconds, clamped to
 * 1, on the nozzles that turn the right way. Closing it in one step fires one way, then the other,
 * every step (361 pulses for the turn, against 18; ER 023, 23.2). A throttle below 1 stands for a
 * pulse shorter than the step, as a real block's pulse-width control does **[assumption]**; below
 * `MIN_PULSE` it fires nothing, which is the block's smallest impulse bit.
 */

import { CommandBatch } from './commands.ts';
import { atan2, hypot3 } from './det-math.ts';
import type { Core } from './core.ts';
import { EVENT_BREAK } from './core.ts';
import { prepareFlight, type Flight } from './flight.ts';
import { partNodes } from './landing.ts';
import { parseCraft, saveCraft } from './parts/craft-file.ts';
import { rcsHopper, RCS_PORTS } from './parts/rcs.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';

type V3 = [number, number, number];

/** The turn asked for, radians (90°). */
export const RCS_TARGET = Math.PI / 2;
/** Where the craft starts: its root this high above the field, metres, so 12 s of fall stays clear. */
export const RCS_HEIGHT = 1000;
/** The fastest turn the controller asks for, radians per second (15°/s). */
export const RCS_MAX_RATE = (15 * Math.PI) / 180;
/** The share of the full turning rate the braking curve plans on, leaving room to correct. */
export const RCS_BRAKE = 0.7;
/** The time over which a rate gap is closed, seconds. */
export const RCS_CLOSE = 0.25;
/** The smallest pulse, as a share of one step at full throttle. */
export const RCS_MIN_PULSE = 0.02;
/** The run: 12 s. */
export const RCS_STEPS = 720;
const DT = 1 / 60;

/** The hopper with its blocks, high above the field with the air turned off. */
export interface RcsCraft {
  flight: Flight;
  /** Each block's mount nodes (the tank's, where the block is joined), block 0 to 3. */
  mounts: number[][];
  /** Every RCS thruster's index in the world, block by block in nozzle order. */
  thrusters: number[];
}

/** The setup: the hopper fixture with four blocks, placed `RCS_HEIGHT` up, engine and blocks off. */
export function prepareRcsCraft(hopperText: string): RcsCraft {
  const file = rcsHopper(parseCraft(hopperText));
  file.place = { ...file.place, y: file.place.y + RCS_HEIGHT };
  const flight = prepareFlight(saveCraft(file));
  // A world starts with sea-level air (`Air::default`); a craft falling through it takes real drag
  // on its legs and tumbles (ER 023, 23.2). The turn is asked for in empty space.
  flight.setup.setAir(0, 0, [0, 0, 0], 340);
  const craft = flight.loaded.craft;
  const tank = new Set(partNodes(craft, file.root));
  const mounts: number[][] = [];
  const thrusters: number[] = [];
  for (let k = 0; k < RCS_PORTS.length; k++) {
    const own = partNodes(craft, `rcs${k}`);
    const tails = new Set(own);
    const mine = craft.thrusters.flatMap((t, i) => (tails.has(t.tail) ? [i] : []));
    if (mine.length !== 4) throw new Error(`block rcs${k} has ${mine.length} thrusters, not 4`);
    const mount = own.filter((i) => tank.has(i));
    if (mount.length !== 4) throw new Error(`block rcs${k} shares ${mount.length} nodes with the tank, not 4`);
    mounts.push(mount);
    thrusters.push(...mine);
  }
  return { flight, mounts, thrusters };
}

const at = (p: Float64Array, i: number): V3 => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];

const centre = (pos: Float64Array, nodes: number[]): V3 => {
  const c: V3 = [0, 0, 0];
  for (const i of nodes) for (let k = 0; k < 3; k++) c[k] += pos[3 * i + k]! / nodes.length;
  return c;
};

/** The heading of the line from block 2's mount to block 0's, radians in (−π, π]. */
export function headingOf(craft: RcsCraft, pos: Float64Array): number {
  const a = centre(pos, craft.mounts[0]!);
  const b = centre(pos, craft.mounts[2]!);
  return atan2(a[2] - b[2], a[0] - b[0]);
}

/** The pulse controller: reads the positions after a step, adds the throttles for the next. */
export class RcsController {
  readonly craft: RcsCraft;
  /** Thrusters that turn the craft toward +θ, and toward −θ, at full throttle. */
  plus: number[] = [];
  minus: number[] = [];
  /** Full-throttle turning rate of one set, radians per second squared. */
  alpha = 0;
  /** Turned so far (unwrapped), its rate, and the last throttle sent (+ on `plus`, − on `minus`). */
  yaw = 0;
  rate = 0;
  last = 0;
  /** The heading to turn to, radians from the start (the page's buttons move it). */
  target = RCS_TARGET;
  /** Pulses started (a set going from off to on) and the steps with any nozzle firing. */
  pulses = 0;
  firing = 0;
  #start: number | null = null;
  #prev = 0;

  constructor(craft: RcsCraft) {
    this.craft = craft;
  }

  /** Splits the tangential nozzles into the two senses and works out `alpha`, from the start positions. */
  #setup(pos: Float64Array): void {
    const c = this.craft.flight.loaded.craft;
    let m = 0;
    const com: V3 = [0, 0, 0];
    for (const [i, n] of c.nodes.entries()) {
      m += n.mass;
      for (let k = 0; k < 3; k++) com[k] += n.mass * pos[3 * i + k]!;
    }
    for (let k = 0; k < 3; k++) com[k] /= m;
    let inertia = 0;
    for (const [i, n] of c.nodes.entries()) {
      const p = at(pos, i);
      inertia += n.mass * ((p[0] - com[0]) ** 2 + (p[2] - com[2]) ** 2);
    }
    let torque = 0;
    for (const t of this.craft.thrusters) {
      const th = c.thrusters[t]!;
      const tail = at(pos, th.tail);
      const head = at(pos, th.head);
      const d: V3 = [head[0] - tail[0], head[1] - tail[1], head[2] - tail[2]];
      const l = hypot3(d[0], d[1], d[2]);
      // Torque about the vertical through the centre of mass: (r × F)·y, half the push on each end.
      let ty = 0;
      for (const q of [tail, head]) ty += 0.5 * ((q[2] - com[2]) * d[0] - (q[0] - com[0]) * d[2]);
      ty *= th.maxThrust / l;
      if (ty > 0.5 * th.maxThrust * 0.5) (this.plus.push(t), (torque += ty));
      else if (ty < -0.5 * th.maxThrust * 0.5) this.minus.push(t);
    }
    if (this.plus.length !== 4 || this.minus.length !== 4) throw new Error(`expected 4 nozzles each way, found ${this.plus.length} and ${this.minus.length}`);
    // The heading line turns with the craft: +θ is a turn from +x toward +z, which is −y.
    const sense = Math.sign(-torque);
    if (sense < 0) [this.plus, this.minus] = [this.minus, this.plus];
    this.alpha = Math.abs(torque) / inertia;
  }

  commands(pos: Float64Array, batch: CommandBatch): void {
    const h = headingOf(this.craft, pos);
    if (this.#start === null) {
      this.#setup(pos);
      this.#start = h;
      this.#prev = h;
    }
    let d = h - this.#prev;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    this.#prev = h;
    this.yaw += d;
    this.rate = d / DT;
    const e = this.target - this.yaw;
    const want = Math.sign(e) * Math.min(RCS_MAX_RATE, Math.sqrt(2 * RCS_BRAKE * this.alpha * Math.abs(e)));
    let u = (want - this.rate) / (this.alpha * RCS_CLOSE);
    u = Math.max(-1, Math.min(1, u));
    if (Math.abs(u) < RCS_MIN_PULSE) u = 0;
    const on = (x: number) => x !== 0;
    if (on(u) && (!on(this.last) || Math.sign(u) !== Math.sign(this.last))) this.pulses++;
    if (on(u)) this.firing++;
    // Only changes are sent: a throttle stays until it is set again.
    const up = Math.max(0, u);
    const down = Math.max(0, -u);
    if (up !== Math.max(0, this.last)) for (const t of this.plus) batch.setThrottle(t, up);
    if (down !== Math.max(0, -this.last)) for (const t of this.minus) batch.setThrottle(t, down);
    this.last = u;
  }
}

export interface RcsRun {
  /** Turned at the end, degrees, and the rate then, degrees per second. */
  endYawDeg: number;
  endRateDeg: number;
  /** Largest error from the target over the last `settle` seconds, degrees. */
  settledErrDeg: number;
  /** Largest rate over the run, degrees per second. */
  maxRateDeg: number;
  pulses: number;
  firingSteps: number;
  alpha: number;
  breaks: number;
  hash: bigint;
  recording: Recording;
}

/** Turns the craft for `steps`, recording every command list; `settle` is the closing window, seconds. */
export function runRcsTurn(core: Core, hopperText: string, steps = RCS_STEPS, settle = 3, onSecond?: (s: number) => void): RcsRun {
  const craft = prepareRcsCraft(hopperText);
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    const setup = rec.setup(craft.flight.setup);
    if (setup.rejected > 0) throw new Error(`${setup.rejected} setup records refused`);
    const ctl = new RcsController(craft);
    let breaks = 0;
    let maxRate = 0;
    let settled = 0;
    let pos = world.positions();
    for (let s = 0; s < steps; s++) {
      const batch = new CommandBatch();
      ctl.commands(pos, batch);
      maxRate = Math.max(maxRate, Math.abs(ctl.rate));
      if (s >= steps - settle * 60) settled = Math.max(settled, Math.abs(RCS_TARGET - ctl.yaw));
      rec.step(batch);
      for (const e of world.events()) if (e.kind === EVENT_BREAK) breaks++;
      pos = world.positions();
      if (onSecond && (s + 1) % 60 === 0) onSecond((s + 1) / 60);
    }
    // One more reading after the last step, without sending anything.
    ctl.commands(pos, new CommandBatch());
    const deg = 180 / Math.PI;
    return {
      endYawDeg: ctl.yaw * deg,
      endRateDeg: ctl.rate * deg,
      settledErrDeg: Math.max(settled, Math.abs(RCS_TARGET - ctl.yaw)) * deg,
      maxRateDeg: maxRate * deg,
      pulses: ctl.pulses,
      firingSteps: ctl.firing,
      alpha: ctl.alpha,
      breaks,
      hash: world.stateHash,
      recording: rec.finish(),
    };
  } finally {
    world.free();
  }
}
