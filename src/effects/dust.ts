/**
 * Purpose: plan 009, phase 9.8, dust and ground effects. A wheel or skid moving on soft ground (a 9.6 dust
 * trigger) puffs dust, a fast landing (a 9.6 ground-impact trigger) throws a ring of dust, and an engine
 * close over soft ground blows it outward (the plume). A puff is a spawn record; its place and size at any
 * step are closed forms (`dustAt`): it leaves with a velocity that a drag decays, so it travels
 * `v0 (1 - exp(-K a)) / K`, grows and is gone at its end. The shader needs one uniform (the step).
 * Value: ground visibly answers a craft, with counts that follow the surface material (sand and snow throw
 * more than mud, rock none), bounded (a pool of 4096, oldest recycled first) and one-way: the effect reads
 * the frame input and nothing reads it. Seeds come from the step and the node, never the clock or `Math.random`.
 * The ground's dent in the step (the deform grid's change under the trigger) adds to a puff count.
 */

import type { FrameInput } from './frame-input.ts';
import type { Effect } from './layer.ts';
import { seed } from './gap-particles.ts';
import { groundHeight, triggersBetween, type ContactGroup } from './triggers.ts';

export const POOL = 4096;
export { POOL as DUST_POOL };
/** [assumption] Dust per material row (0 rock, 1 sand, 2 mud, 3 snow): sand and snow are loose, mud clings. */
export const WEIGHTS: readonly number[] = [0, 1, 0.35, 0.9];
/** [assumption] A wheel or skid puffs every this many steps from each dust trigger, `PUFFS` balls times the weight. */
export const PUFF_EVERY = 3;
export const PUFFS = 3;
/** [assumption] Ground dented this much (m) in one step adds one puff, at most `DENT_MAX` more. */
export const DENT_PER_PUFF = 0.001;
export const DENT_MAX = 3;
/** [assumption] A landing's ring: balls per m/s of impact speed (times the weight), within bounds; speed out and up as fractions of the impact speed. */
export const RING_PER_SPEED = 1.5;
export const RING_MIN = 8;
export const RING_MAX = 48;
export const RING_OUT = 0.25;
export const RING_UP = 0.08;
/** [assumption] The plume: an engine node within this height over soft ground and moving at `PLUME_SPEED` blows dust out every `PLUME_EVERY` steps. */
export const PLUME_REACH = 4;
export const PLUME_SPEED = 0.5;
export const PLUME_EVERY = 4;
export const PLUME_PUFFS = 6;
export const PLUME_OUT = 5;
/** [assumption] Drag rate (per s), life (s), first size and growth (m, m/s). */
export const DRAG = 1.5;
export const LIFE = 1.4;
export const SIZE0 = 0.15;
export const GROW = 0.5;
export const MAX_PER_FRAME = 256;

export interface Dust {
  p0: ArrayLike<number>;
  v0: ArrayLike<number>;
  /** Seconds after birth the puff is gone. */
  end: number;
}

/** Where a puff is `age` seconds after its birth, and its size in slot 3 (the CPU twin); false outside its life. */
export function dustAt(d: Dust, age: number, out: Float64Array, o = 0): boolean {
  if (!(age >= 0 && age < d.end)) return false;
  const s = (1 - Math.exp(-DRAG * age)) / DRAG;
  out[o] = d.p0[0]! + d.v0[0]! * s;
  out[o + 1] = d.p0[1]! + d.v0[1]! * s;
  out[o + 2] = d.p0[2]! + d.v0[2]! * s;
  out[o + 3] = SIZE0 + GROW * age;
  return true;
}

/** The same in 32-bit, one rounding per operation in the order the TSL version computes them. */
export function dustAtF32(d: Dust, age: number, out: Float64Array, o = 0): boolean {
  const f = Math.fround;
  const a = f(age);
  if (!(a >= 0 && a < f(d.end))) return false;
  const s = f(f(1 - f(Math.exp(f(-DRAG * a)))) / f(DRAG));
  out[o] = f(f(d.p0[0]!) + f(f(d.v0[0]!) * s));
  out[o + 1] = f(f(d.p0[1]!) + f(f(d.v0[1]!) * s));
  out[o + 2] = f(f(d.p0[2]!) + f(f(d.v0[2]!) * s));
  out[o + 3] = f(f(SIZE0) + f(f(GROW) * a));
  return true;
}

export interface DustDebug {
  live: number;
  /** Per source kind: 1 wheel or skid, 2 landing ring, 3 plume. */
  byKind: [number, number, number];
  /** Segments from each live puff to its birth point (six numbers each). */
  lines: Float32Array;
}

export interface DustOptions {
  pool?: number;
  /** Wheels and skids that raise dust (nodes). */
  groups?: readonly ContactGroup[];
  /** Engines whose nodes blow dust near soft ground. */
  engines?: readonly ContactGroup[];
}

export class DustBalls implements Effect {
  readonly name = 'dust';
  readonly pool: number;
  readonly p0: Float64Array;
  readonly v0: Float64Array;
  readonly born: Float64Array;
  readonly end: Float64Array;
  /** 0 empty, 1 wheel or skid, 2 landing ring, 3 plume. */
  readonly kind: Uint8Array;
  spawned = 0;
  lastStep = -1;
  readonly #kinds = [0, 0, 0, 0];
  readonly #groups: readonly ContactGroup[];
  readonly #engines: readonly ContactGroup[];
  #prev: FrameInput | null = null;
  #head = 0;

  constructor(options: DustOptions = {}) {
    this.pool = options.pool ?? POOL;
    this.#groups = options.groups ?? [];
    this.#engines = options.engines ?? [];
    this.p0 = new Float64Array(this.pool * 3);
    this.v0 = new Float64Array(this.pool * 3);
    this.born = new Float64Array(this.pool).fill(-1);
    this.end = new Float64Array(this.pool);
    this.kind = new Uint8Array(this.pool);
  }

  spawnedKind(kind: number): number {
    return this.#kinds[kind]!;
  }

  #weight(f: FrameInput, x: number, z: number): number {
    return f.material ? (WEIGHTS[f.material(x, z)] ?? 0) : f.soft?.(x, z) ? 1 : 0;
  }

  update(f: FrameInput): void {
    if (f.step <= this.lastStep) return;
    this.lastStep = f.step;
    const prev = this.#prev;
    this.#prev = f;
    if (!prev) return;
    let budget = MAX_PER_FRAME;
    for (const t of triggersBetween(prev, f, { groups: this.#groups })) {
      if (budget <= 0) break;
      const w = this.#weight(f, t.x, t.z);
      if (!(w > 0)) continue;
      if (t.kind === 'dust' && f.step % PUFF_EVERY === 0) {
        // The deform grid's change under the trigger: ground that sank in this step adds puffs.
        const dent = Math.max(0, groundHeight(prev, t.x, t.z) - groundHeight(f, t.x, t.z));
        const extra = Number.isFinite(dent) ? Math.min(DENT_MAX, Math.floor(dent / DENT_PER_PUFF)) : 0;
        const n = Math.min(budget, Math.max(1, Math.round(PUFFS * w)) + extra);
        for (let c = 0; c < n; c++) {
          const ang = 2 * Math.PI * seed(f.step, t.node, 3 * c);
          const out = 0.5 * (1 + seed(f.step, t.node, 3 * c + 1));
          this.#emit(f, 1, t.x, t.y, t.z, Math.cos(ang) * out, 0.6 + 0.4 * seed(f.step, t.node, 3 * c + 2), Math.sin(ang) * out);
        }
        budget -= n;
      } else if (t.kind === 'ground-impact') {
        const n = Math.min(budget, Math.max(RING_MIN, Math.min(RING_MAX, Math.round(t.speed * RING_PER_SPEED * w))));
        const phase = seed(f.step, t.node, 0);
        for (let c = 0; c < n; c++) {
          const ang = (2 * Math.PI * (c + phase)) / n;
          const out = RING_OUT * t.speed * w;
          this.#emit(f, 2, t.x, t.y, t.z, Math.cos(ang) * out, RING_UP * t.speed, Math.sin(ang) * out);
        }
        budget -= n;
      }
    }
    if (f.step % PLUME_EVERY === 0) {
      for (const g of this.#engines) {
        for (const k of g.nodes) {
          if (budget <= 0 || 3 * k + 2 >= f.positions.length || 3 * k + 2 >= prev.positions.length) continue;
          const x = f.positions[3 * k]!;
          const y = f.positions[3 * k + 1]!;
          const z = f.positions[3 * k + 2]!;
          const gh = groundHeight(f, x, z);
          const w = this.#weight(f, x, z);
          if (!Number.isFinite(gh) || !(w > 0) || !f.soft?.(x, z)) continue;
          const h = y - gh;
          const speed = Math.hypot(x - prev.positions[3 * k]!, y - prev.positions[3 * k + 1]!, z - prev.positions[3 * k + 2]!) / ((f.step - prev.step) / 60);
          if (!(h >= 0 && h <= PLUME_REACH) || !(speed >= PLUME_SPEED)) continue;
          const n = Math.min(budget, Math.max(1, Math.round(PLUME_PUFFS * w * (1 - h / PLUME_REACH))));
          for (let c = 0; c < n; c++) {
            const ang = 2 * Math.PI * seed(f.step, k, 2 * c);
            const out = PLUME_OUT * (0.5 + 0.5 * seed(f.step, k, 2 * c + 1));
            this.#emit(f, 3, x, gh, z, Math.cos(ang) * out, 0.5, Math.sin(ang) * out);
          }
          budget -= n;
        }
      }
    }
  }

  #emit(f: FrameInput, kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    const i = this.#head;
    this.#head = (this.#head + 1) % this.pool;
    this.p0.set([x, y, z], i * 3);
    this.v0.set([vx, vy, vz], i * 3);
    this.born[i] = f.step;
    this.kind[i] = kind;
    this.end[i] = LIFE;
    this.spawned++;
    this.#kinds[kind]!++;
  }

  dust(i: number): Dust {
    return { p0: this.p0.subarray(i * 3, i * 3 + 3), v0: this.v0.subarray(i * 3, i * 3 + 3), end: this.end[i]! };
  }

  liveCount(step: number, kind = 0): number {
    let n = 0;
    for (let i = 0; i < this.pool; i++) {
      if (this.kind[i] === 0 || (kind !== 0 && this.kind[i] !== kind)) continue;
      const a = (step - this.born[i]!) / 60;
      if (a >= 0 && a < this.end[i]!) n++;
    }
    return n;
  }

  debug(step: number): DustDebug {
    const tmp = new Float64Array(4);
    const lines: number[] = [];
    const byKind: [number, number, number] = [0, 0, 0];
    let live = 0;
    for (let i = 0; i < this.pool; i++) {
      if (this.kind[i] === 0 || !dustAt(this.dust(i), (step - this.born[i]!) / 60, tmp)) continue;
      live++;
      byKind[this.kind[i]! - 1]!++;
      lines.push(tmp[0]!, tmp[1]!, tmp[2]!, this.p0[i * 3]!, this.p0[i * 3 + 1]!, this.p0[i * 3 + 2]!);
    }
    return { live, byKind, lines: Float32Array.from(lines) };
  }

  snapshot(): { p0: Float64Array; v0: Float64Array; born: Float64Array; kind: Uint8Array; spawned: number } {
    return { p0: Float64Array.from(this.p0), v0: Float64Array.from(this.v0), born: Float64Array.from(this.born), kind: Uint8Array.from(this.kind), spawned: this.spawned };
  }
}
