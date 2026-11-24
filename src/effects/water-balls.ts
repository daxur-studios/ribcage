/**
 * Purpose: plan 009, phase 9.7, ball-water splashes and wakes. A craft entering the water (a 9.6 splash
 * trigger) throws balls up from the entry point, and a moving craft at the surface drops balls along its
 * track (the wake line). A ball is a spawn record (where, how fast, which step, how big its settling bob
 * is); its place at any step is a closed form (`ballAt`): it flies ballistically over the water, lands on
 * the surface, then bobs on it with a damped spring until its life ends. The shader needs one uniform (the
 * core's step number), so pause or slow motion cannot drift it.
 * Value: water visibly answers a craft, and the balls are bounded (a pool of 4096, oldest recycled first)
 * and one-way: they read the frame input and nothing reads them, so the craft cannot feel the water balls.
 * Seeds come from the step and the node, never the clock or `Math.random`. The balls ride the surface
 * height read at their spawn step (a flat stand-in for the water function in flight; the sea moves by
 * well under a metre over a ball's life).
 */

import type { FrameInput } from './frame-input.ts';
import type { Effect } from './layer.ts';
import { seed } from './gap-particles.ts';
import { triggersBetween, wakeLine } from './triggers.ts';

/** The pool size; the oldest ball is recycled first. */
export const POOL = 4096;
/** Half the pull: `h = vy a + GRAVITY_HALF a^2`. */
export const GRAVITY_HALF = -4.905;
/** [assumption] A splash throws one ball per 1 / this many m/s of entry speed, within `MIN_BALLS` and `MAX_BALLS`. */
export const BALLS_PER_SPEED = 0.5;
export const MIN_BALLS = 3;
export const MAX_BALLS = 40;
/** [assumption] A ball leaves straight up at this fraction of the entry speed (times 0.8 to 1.2). */
export const LAUNCH_UP = 0.3;
/** [assumption] And sideways at up to this fraction of the entry speed. */
export const LAUNCH_OUT = 0.15;
/** [assumption] A wake ball is dropped from each wake point every this many steps. */
export const WAKE_EVERY = 6;
/** [assumption] A wake ball leaves up at this speed and sideways up to `WAKE_OUT`, m/s. */
export const WAKE_UP = 1.2;
export const WAKE_OUT = 0.6;
/** [assumption] The surface spring: damping per second, angular rate, and first height (m, times the root of the entry speed for a splash). */
export const BOB_DAMP = 3;
export const BOB_RATE = 8;
export const BOB_AMP = 0.04;
/** [assumption] A ball lives this long after landing (s). */
export const SETTLE_LIFE = 1.5;
/** Most balls spawned in one frame (a bound on the work per frame). */
export const MAX_PER_FRAME = 256;

export interface Ball {
  p0: ArrayLike<number>;
  v0: ArrayLike<number>;
  /** Seconds after birth the ball lands on the surface. */
  land: number;
  /** Seconds after birth the ball is gone. */
  end: number;
  /** The bob's first height, m. */
  amp: number;
}

/** Where a ball is `age` seconds after its birth (plain numbers, the CPU twin); false outside its life. */
export function ballAt(b: Ball, age: number, out: Float64Array, o = 0): boolean {
  if (!(age >= 0 && age < b.end)) return false;
  const a = Math.min(age, b.land);
  const t = Math.max(0, age - b.land);
  out[o] = b.p0[0]! + b.v0[0]! * a;
  out[o + 2] = b.p0[2]! + b.v0[2]! * a;
  out[o + 1] = b.p0[1]! + a * (b.v0[1]! + a * GRAVITY_HALF) + (t > 0 ? b.amp * Math.exp(-BOB_DAMP * t) * Math.cos(BOB_RATE * t) : 0);
  return true;
}

/** The same in 32-bit, one rounding per operation in the order the TSL version computes them. */
export function ballAtF32(b: Ball, age: number, out: Float64Array, o = 0): boolean {
  const f = Math.fround;
  if (!(f(age) >= 0 && f(age) < f(b.end))) return false;
  const a = f(Math.min(f(age), f(b.land)));
  const t = f(Math.max(0, f(f(age) - f(b.land))));
  out[o] = f(f(b.p0[0]!) + f(f(b.v0[0]!) * a));
  out[o + 2] = f(f(b.p0[2]!) + f(f(b.v0[2]!) * a));
  const flight = f(a * f(f(b.v0[1]!) + f(a * f(GRAVITY_HALF))));
  const bob = t > 0 ? f(f(b.amp) * f(f(Math.exp(f(-BOB_DAMP * t))) * f(Math.cos(f(BOB_RATE * t))))) : 0;
  out[o + 1] = f(f(f(b.p0[1]!) + flight) + bob);
  return true;
}

export interface WaterBallsDebug {
  /** Live balls at the step asked about. */
  live: number;
  /** The highest a live ball is over the surface it was born at, m. */
  maxHeight: number;
  /** Segments from each live ball to its birth point (six numbers each), for a `LineSegments`. */
  lines: Float32Array;
}

export class WaterBalls implements Effect {
  readonly name = 'water-balls';
  readonly pool: number;
  readonly p0: Float64Array;
  readonly v0: Float64Array;
  readonly born: Float64Array;
  readonly land: Float64Array;
  readonly end: Float64Array;
  readonly amp: Float64Array;
  /** 0 empty, 1 splash ball, 2 wake ball. */
  readonly kind: Uint8Array;
  /** Balls spawned over the effect's life (more than the pool once slots are recycled). */
  spawned = 0;
  lastStep = -1;
  #prev: FrameInput | null = null;
  #head = 0;

  constructor(options: { pool?: number } = {}) {
    this.pool = options.pool ?? POOL;
    this.p0 = new Float64Array(this.pool * 3);
    this.v0 = new Float64Array(this.pool * 3);
    this.born = new Float64Array(this.pool).fill(-1);
    this.land = new Float64Array(this.pool);
    this.end = new Float64Array(this.pool);
    this.amp = new Float64Array(this.pool);
    this.kind = new Uint8Array(this.pool);
  }

  update(f: FrameInput): void {
    // A repeated frame (a paused page) changes nothing.
    if (f.step <= this.lastStep) return;
    this.lastStep = f.step;
    const prev = this.#prev;
    this.#prev = f;
    if (!prev || !f.sea) return;
    let budget = MAX_PER_FRAME;
    for (const t of triggersBetween(prev, f)) {
      if (t.kind !== 'splash-in' || budget <= 0) continue;
      const n = Math.min(budget, Math.max(MIN_BALLS, Math.min(MAX_BALLS, Math.round(t.speed * BALLS_PER_SPEED))));
      for (let c = 0; c < n; c++) {
        const ang = 2 * Math.PI * seed(f.step, t.node, 4 * c);
        const out = LAUNCH_OUT * t.speed * seed(f.step, t.node, 4 * c + 1);
        const up = LAUNCH_UP * t.speed * (0.8 + 0.4 * seed(f.step, t.node, 4 * c + 2));
        this.#emit(f, 1, t.x, t.y, t.z, Math.cos(ang) * out, up, Math.sin(ang) * out, BOB_AMP * Math.sqrt(t.speed));
      }
      budget -= n;
    }
    if (f.step % WAKE_EVERY === 0) {
      for (const w of wakeLine(prev, f)) {
        if (budget <= 0) break;
        const ang = 2 * Math.PI * seed(f.step, w.node, 0);
        const out = WAKE_OUT * seed(f.step, w.node, 1);
        this.#emit(f, 2, w.x, w.y, w.z, Math.cos(ang) * out, WAKE_UP, Math.sin(ang) * out, BOB_AMP);
        budget--;
      }
    }
  }

  #emit(f: FrameInput, kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, amp: number): void {
    const i = this.#head;
    this.#head = (this.#head + 1) % this.pool;
    this.p0.set([x, y, z], i * 3);
    this.v0.set([vx, vy, vz], i * 3);
    this.born[i] = f.step;
    this.kind[i] = kind;
    const land = vy / -GRAVITY_HALF;
    this.land[i] = land;
    this.end[i] = land + SETTLE_LIFE;
    this.amp[i] = amp;
    this.spawned++;
  }

  /** The ball in slot `i` as a record. */
  ball(i: number): Ball {
    return { p0: this.p0.subarray(i * 3, i * 3 + 3), v0: this.v0.subarray(i * 3, i * 3 + 3), land: this.land[i]!, end: this.end[i]!, amp: this.amp[i]! };
  }

  #age(i: number, step: number): number {
    return (step - this.born[i]!) / 60;
  }

  /** Balls alive at `step` (of one kind, or all with 0). */
  liveCount(step: number, kind = 0): number {
    let n = 0;
    for (let i = 0; i < this.pool; i++) {
      if (this.kind[i] === 0 || (kind !== 0 && this.kind[i] !== kind)) continue;
      const a = this.#age(i, step);
      if (a >= 0 && a < this.end[i]!) n++;
    }
    return n;
  }

  /** The debug view as plain data: live count, highest ball over its birth surface, and a segment per ball to its birth point. */
  debug(step: number): WaterBallsDebug {
    const tmp = new Float64Array(3);
    const lines: number[] = [];
    let live = 0;
    let maxHeight = 0;
    for (let i = 0; i < this.pool; i++) {
      if (this.kind[i] === 0 || !ballAt(this.ball(i), this.#age(i, step), tmp)) continue;
      live++;
      maxHeight = Math.max(maxHeight, tmp[1]! - this.p0[i * 3 + 1]!);
      lines.push(tmp[0]!, tmp[1]!, tmp[2]!, this.p0[i * 3]!, this.p0[i * 3 + 1]!, this.p0[i * 3 + 2]!);
    }
    return { live, maxHeight, lines: Float32Array.from(lines) };
  }

  /** A copy of the pool's state, for equality between runs. */
  snapshot(): { p0: Float64Array; v0: Float64Array; born: Float64Array; kind: Uint8Array; spawned: number } {
    return { p0: Float64Array.from(this.p0), v0: Float64Array.from(this.v0), born: Float64Array.from(this.born), kind: Uint8Array.from(this.kind), spawned: this.spawned };
  }
}
