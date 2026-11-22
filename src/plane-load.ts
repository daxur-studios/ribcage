/**
 * Purpose: the wing under load (plan 006, phase 6.11). A load-factor pilot that banks the reference
 * plane and pulls it to a commanded load factor, held or ramped, and a probe that reads what the
 * wing does meanwhile: the load factor, the tip deflection of each wing, the root seam's strain as a
 * fraction of yield, which parts have yielded or broken, and how many vessels there are.
 * Value: "the wing flexes in a turn and snaps in a hard pull, but stalls in a slow one" is one pilot
 * flown at different speeds and load factors, so the tests and the craft page (6.12) fly the same
 * code, and the commands it writes are the flight: a recording of it replays with no pilot.
 *
 * Conventions as `src/plane-flight.ts`. The pilot looks every `LOAD_PERIOD` steps (10 Hz). It reads
 * the load factor from the change of its vessel's velocity (the vessel of the nose, so after a wing
 * comes off it still flies the fuselage), `n = (Δv/Δt + g ŷ) · up / g`, with `up` the airframe's
 * normal from the nose, the engine and the two wing roots (never the tips, which bend). The
 * elevator integrates the load-factor error (no proportional term: the short period is fast and
 * lightly damped, and a proportional term on a 10 Hz reading rings it); the aileron holds the bank
 * with the circuit pilot's law. Outputs are rounded (0.1 degree) and a key is written only on a
 * change, as `CircuitPilot` does.
 */

import { CommandBatch } from './commands.ts';
import { BEAM_BROKEN, BEAM_YIELDED } from './core.ts';
import type { Vec } from './aero-reference.ts';
import { DT, GRAVITY, planeCommands, planeState, planeTrim, trimFromDegrees, LIVE_TRIM_DEGREES, CRUISE_SPEED, type ControlKey, type PlaneFlight, type PlaneTrim } from './plane-flight.ts';
import type { LoadedCraft } from './parts/craft-file.ts';
import type { WorldReads } from './world-view.ts';

const DEG = Math.PI / 180;

/** The load pilot looks every this many steps (10 Hz). */
export const LOAD_PERIOD = 6;

/** A point of a load schedule: from step `step` the pilot aims at load factor `n` (g) and bank `bank` (degrees), straight lines between points, the last held. */
export interface LoadPoint {
  step: number;
  n: number;
  bank: number;
}

/** A load schedule: points in increasing step order, the first at step 0. */
export type LoadSchedule = readonly LoadPoint[];

/** A pull-up in the vertical plane: 1 g wings level for `hold` steps, then the load factor ramps at `rate` g per second to `peak`, held. */
export function pullSchedule(hold: number, rate: number, peak: number): LoadSchedule {
  return [
    { step: 0, n: 1, bank: 0 },
    { step: hold, n: 1, bank: 0 },
    { step: hold + Math.round(((peak - 1) / rate) * 60), n: peak, bank: 0 },
  ];
}

/** Steady turns one after the other: 1 g level for `hold` steps, then each load factor in `ns` held for `hold` steps at the bank of a level turn at it (`acos(1/n)`), reached over one second. */
export function turnSchedule(hold: number, ns: readonly number[]): LoadSchedule {
  const out: LoadPoint[] = [{ step: 0, n: 1, bank: 0 }, { step: hold, n: 1, bank: 0 }];
  let at = hold;
  for (const n of ns) {
    const bank = Math.round((Math.acos(1 / n) / DEG) * 10) / 10;
    out.push({ step: at + 60, n, bank }, { step: at + 60 + hold, n, bank });
    at += 60 + hold;
  }
  return out;
}

/** The schedule's target at `step`: load factor and bank. */
export function scheduleAt(schedule: LoadSchedule, step: number): { n: number; bank: number } {
  let i = 0;
  while (i + 1 < schedule.length && schedule[i + 1]!.step <= step) i++;
  const a = schedule[i]!;
  const b = schedule[i + 1];
  if (b === undefined || step <= a.step) return { n: a.n, bank: a.bank };
  const t = (step - a.step) / (b.step - a.step);
  return { n: a.n + (b.n - a.n) * t, bank: a.bank + (b.bank - a.bank) * t };
}

/** The pilot leaves the elevator at trim for this many steps: the air start's elastic ring (the wing starts unbent) is not a load-factor error. */
export const LOAD_SETTLE = 90;

/** Elevator integral gain, degrees of elevator per g of error per look (3 degrees per second per g at 10 Hz). */
export const LOAD_GAIN = 0.3;
/** The elevator offset from trim stays within this, degrees (inside the ±30° a script allows). */
export const ELEVATOR_LIMIT = 25;
/** The aileron stays within this, degrees. */
export const AILERON_LIMIT = 10;

/**
 * A trim for an air start at `speed` that is not the cruise: the reference model's trim there, with
 * the live plane's extra elevator at cruise added (the boom's bend under the tail load is about the
 * same at 1 g at any speed) and the throttle scaled likewise, at most 1. The load pilot's 1 g hold
 * takes out what is left.
 */
export function trimAt(craft: LoadedCraft['craft'], speed: number): PlaneTrim {
  const live = trimFromDegrees(LIVE_TRIM_DEGREES);
  if (speed === CRUISE_SPEED) return live;
  const ref70 = planeTrim(craft, CRUISE_SPEED);
  const ref = planeTrim(craft, speed);
  const round = (x: number): number => (Math.round(x / DEG * 1e4) / 1e4) * DEG;
  return {
    alpha: ref.alpha,
    elevator: round(ref.elevator + (live.elevator - ref70.elevator)),
    throttle: Math.min(1, Math.round((ref.throttle * live.throttle) / ref70.throttle * 1e6) / 1e6),
    aileron: live.aileron,
    rudder: live.rudder,
  };
}

/** The airframe's axes now: nose direction, span (right root minus left root) and up, unit vectors. */
export function airframe(p: Float64Array, flight: PlaneFlight, roots: { right: number[]; left: number[] }): { axis: Vec; span: Vec; up: Vec } {
  const axis = unit(sub(at(p, [flight.marks.nose]), at(p, [flight.marks.tail])));
  const span = unit(sub(at(p, roots.right), at(p, roots.left)));
  return { axis, span, up: unit(cross(axis, span)) };
}

/** The node lists the probe and the pilot use: each wing's root rib (welded to the fuselage) and tip rib, and the root seam beams. */
export interface WingMarks {
  rootR: number[];
  rootL: number[];
  tipR: number[];
  tipL: number[];
  /** Beams that cross each wing's root seam (the assembler's seam beams of the wing part). */
  seamR: number[];
  seamL: number[];
}

export function wingMarks(flight: PlaneFlight): WingMarks {
  const entry = (id: string) => {
    const e = flight.craft.tree.find((t) => t.id === id);
    if (!e) throw new Error(`the plane has no part ${id}`);
    return e;
  };
  const r = entry('wingR');
  const l = entry('wingL');
  return { rootR: r.nodeOf.slice(0, 4), rootL: l.nodeOf.slice(0, 4), tipR: r.nodeOf.slice(-4), tipL: l.nodeOf.slice(-4), seamR: [...r.seamBeams], seamL: [...l.seamBeams] };
}

/** The pilot that flies a load schedule: it holds the scheduled bank and pulls the scheduled load factor. */
export class LoadPilot {
  readonly script: ControlKey[] = [];
  /** The last filtered load-factor reading, g. */
  n = 1;
  /** The load factor commanded at the last look, g. */
  target = 1;
  private elevator = 0;
  private keyed = { elevator: 0, aileron: 0 };
  private lastV: Vec | null = null;
  private lastRoll = 0;
  private readonly marks: WingMarks;

  readonly flight: PlaneFlight;
  readonly schedule: LoadSchedule;

  constructor(flight: PlaneFlight, schedule: LoadSchedule) {
    this.flight = flight;
    this.schedule = schedule;
    this.marks = wingMarks(flight);
  }

  /** Appends the commands for step `step` (1-based, before the step), looking at the plane first when it is time to. */
  commands(batch: CommandBatch, world: WorldReads, step: number): void {
    if (step % LOAD_PERIOD === 0) this.look(world, step);
    planeCommands(batch, this.flight, this.script, step);
  }

  private look(world: WorldReads, step: number): void {
    const v = noseVelocity(world, this.flight);
    const p = world.positions();
    const { up } = airframe(p, this.flight, { right: this.marks.rootR, left: this.marks.rootL });
    if (this.lastV !== null) {
      const t = LOAD_PERIOD * DT;
      const a: Vec = [(v[0] - this.lastV[0]) / t, (v[1] - this.lastV[1]) / t + GRAVITY, (v[2] - this.lastV[2]) / t];
      this.n = 0.5 * this.n + 0.5 * (dot(a, up) / GRAVITY);
    }
    this.lastV = v;
    const st = planeState(world, this.flight);
    const rollRate = (st.roll - this.lastRoll) / (LOAD_PERIOD * DT);
    this.lastRoll = st.roll;
    const { n: target, bank } = scheduleAt(this.schedule, step);
    this.target = target;
    const round = (x: number): number => Math.round(x * 10) / 10;
    const limit = (x: number, a: number): number => Math.max(-a, Math.min(a, x));
    if (step > LOAD_SETTLE) this.elevator = limit(round(this.elevator + LOAD_GAIN * (this.target - this.n)), ELEVATOR_LIMIT);
    const aileron = limit(round(0.2 * (bank - st.roll) - 0.08 * rollRate), AILERON_LIMIT);
    const key: ControlKey = { step };
    if (this.elevator !== this.keyed.elevator) key.elevator = this.elevator * DEG;
    if (aileron !== this.keyed.aileron) key.aileron = aileron * DEG;
    this.keyed = { elevator: this.elevator, aileron };
    if (key.elevator !== undefined || key.aileron !== undefined) this.script.push(key);
  }
}

/** The velocity of the vessel the nose is in, m/s. */
export function noseVelocity(world: WorldReads, flight: PlaneFlight): Vec {
  const vessel = world.vessels().nodeVessel[flight.marks.nose]!;
  const pr = world.vesselProps(vessel);
  return [pr.momentum[0] / pr.mass, pr.momentum[1] / pr.mass, pr.momentum[2] / pr.mass];
}

/** What the wing is doing after a step. */
export interface WingReading {
  /** Tip deflection along the airframe's up, right and left, metres, from the air start's. */
  tip: [number, number];
  /** Largest root-seam strain of either wing as a fraction of yield (the core's beam ratio, unsigned). */
  rootRatio: number;
  /** Root seam beams yielded and broken, both wings. */
  rootYielded: number;
  rootBroken: number;
  /** Yielded or broken beams anywhere, by part id. */
  damage: Record<string, number>;
  vessels: number;
}

/** Reads the wing; `zero` is the tip offset at the air start (from `tipOffset`). */
export function readWing(world: WorldReads, flight: PlaneFlight, marks: WingMarks, zero: [number, number]): WingReading {
  const t = tipOffset(world.positions(), flight, marks);
  const beams = world.snapshot().beams;
  let rootRatio = 0;
  let rootYielded = 0;
  let rootBroken = 0;
  for (const i of [...marks.seamR, ...marks.seamL]) {
    const f = beams.flags[i]!;
    if ((f & BEAM_BROKEN) !== 0) rootBroken++;
    else rootRatio = Math.max(rootRatio, Math.abs(beams.ratio[i]!));
    if ((f & BEAM_YIELDED) !== 0) rootYielded++;
  }
  const damage: Record<string, number> = {};
  beams.flags.forEach((f, i) => {
    if ((f & (BEAM_YIELDED | BEAM_BROKEN)) === 0) return;
    const id = flight.craft.tree[flight.craft.beams[i]!.part]!.id;
    damage[id] = (damage[id] ?? 0) + 1;
  });
  return { tip: [t[0] - zero[0], t[1] - zero[1]], rootRatio, rootYielded, rootBroken, damage, vessels: world.vessels().ids };
}

/** Each wing's tip rib centre above its root rib centre, along the airframe's up, metres. */
export function tipOffset(p: Float64Array, flight: PlaneFlight, marks: WingMarks): [number, number] {
  const { up } = airframe(p, flight, { right: marks.rootR, left: marks.rootL });
  return [dot(sub(at(p, marks.tipR), at(p, marks.rootR)), up), dot(sub(at(p, marks.tipL), at(p, marks.rootL)), up)];
}

function at(p: Float64Array, ids: readonly number[]): Vec {
  const c: Vec = [0, 0, 0];
  for (const i of ids) for (let k = 0; k < 3; k++) c[k] = c[k]! + p[3 * i + k]! / ids.length;
  return c;
}
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const l = Math.sqrt(dot(a, a));
  return [a[0] / l, a[1] / l, a[2] / l];
};
