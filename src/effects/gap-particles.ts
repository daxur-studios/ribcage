/**
 * Purpose: particles over the gap of a torn seam (plan 009, phase 9.3). When the `SeamTracker` says a
 * seam opened (all its beams broken, learned from break events alone), a bounded pool is fed along the
 * seam's line for 90 steps: the seam's beams run from a node of the parent side to a node of the child
 * side, so each beam is a piece of the gap line, and the fed-in craft pairs add particles where two craft
 * were pressed against it. Every spawn is seeded from the step and the seam id, never the clock.
 * Value: the gap is never seen bare. At the open step each beam's two end nodes are spawn points, so the
 * particles' bounding box covers the gap line exactly. A particle stores only where, how fast and when it
 * was born; its place at any step is a closed form (`particleAt`), so the TSL version needs one uniform
 * (the step) and pause, single step and slow motion cannot drift: the effect is a function of the core's
 * step number. `particleAtF32` is the shader's maths in 32-bit, the CPU copy the shader is checked against.
 * Read-only: nothing here touches a world or the core (the wall scan checks it).
 */

import type { FrameInput } from './frame-input.ts';
import type { Effect } from './layer.ts';
import { seamColour, type SeamTracker } from './seams.ts';

/** Steps a seam keeps spawning after it opens (assumption of plan 009, checked by eye in the demo). */
export const SPAWN_STEPS = 90;
/** Steps a particle lives. */
export const PARTICLE_LIFE = 60;
/** Particles per open seam per step, on top of the anchors at the open step. */
export const PER_STEP = 16;
/** Particles added per pressed craft pair near the seam, per step. */
export const PER_PAIR = 4;
/** A craft pair adds particles when its gap is at most this (metres) and its point is this close to the seam's line. */
export const PRESS_GAP = 0.05;
export const PRESS_RADIUS = 1.5;
/** The pool size. Oldest particles are recycled first. */
export const POOL = 4096;
/** Steps per second of the core. */
const HZ = 60;
/** Half the pull on a flake: `p = p0 + a (v0 + a h)` with `a` in seconds and `h = (0, -1.5, 0)`. */
export const HALF_G = -1.5;

/** A small deterministic generator from step, seam and a draw number: no clock, no `Math.random`. */
export function seed(step: number, seam: number, draw: number): number {
  let x = (Math.imul(step + 1, 0x9e3779b1) ^ Math.imul(seam + 1, 0x85ebca6b) ^ Math.imul(draw + 1, 0xc2b2ae35)) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d) >>> 0;
  x ^= x >>> 12;
  x = Math.imul(x, 0x297a2d39) >>> 0;
  x ^= x >>> 15;
  return (x >>> 0) / 0x100000000;
}

/** Where a particle born at `p0` with `v0` is `age` seconds later (plain numbers, the CPU twin). */
export function particleAt(p0: ArrayLike<number>, v0: ArrayLike<number>, age: number, out: Float64Array, o = 0): void {
  for (let k = 0; k < 3; k++) out[o + k] = p0[k]! + age * (v0[k]! + age * (k === 1 ? HALF_G : 0));
}

/** The same in 32-bit, one rounding per operation in the order the TSL version computes them (the shader's copy). */
export function particleAtF32(p0: ArrayLike<number>, v0: ArrayLike<number>, age: number, out: Float64Array, o = 0): void {
  const f = Math.fround;
  const a = f(age);
  for (let k = 0; k < 3; k++) {
    const h = k === 1 ? f(HALF_G) : 0;
    out[o + k] = f(f(p0[k]!) + f(a * f(f(v0[k]!) + f(a * h))));
  }
}

/** The particles' own seconds since birth at `step` (negative before birth). */
export const ageSeconds = (born: number, step: number): number => (step - born) / HZ;

/** One row of the debug view: a spawn line and the live count of one seam. */
export interface GapDebugRow {
  readonly seam: number;
  readonly spawning: boolean;
  readonly live: number;
}

export interface GapDebug {
  readonly rows: readonly GapDebugRow[];
  /** All live particles. */
  readonly total: number;
  /** Line data for a `LineSegments`: one segment per beam of each seam that is spawning, between its end nodes now. */
  readonly lines: { positions: Float32Array; colours: Float32Array };
}

export interface GapOptions {
  /** Pool size; the default is `POOL`. */
  readonly pool?: number;
}

export class GapParticles implements Effect {
  readonly name = 'gap-particles';
  readonly tracker: SeamTracker;
  readonly pool: number;
  /** Where each particle was born (three per slot) and its launch velocity. */
  readonly p0: Float64Array;
  readonly v0: Float64Array;
  /** The step it was born at, and the seam; seam is -1 for an empty slot. */
  readonly born: Float64Array;
  readonly seam: Int32Array;
  /** Particles spawned over the effect's life (more than the pool once slots are recycled). */
  spawned = 0;
  /** The last step the effect ran for; a frame at or below it (a paused frame) changes nothing. */
  lastStep = -1;

  readonly #ends: Uint32Array;
  readonly #nodes: Uint32Array;
  readonly #slotOfNode: Map<number, number>;
  #prev: Float64Array;
  #prevStep = -1;
  #head = 0;

  /** `beamEnds`: two node indices per beam, the page's copy (read once). */
  constructor(tracker: SeamTracker, beamEnds: Readonly<Uint32Array>, options: GapOptions = {}) {
    this.tracker = tracker;
    this.pool = options.pool ?? POOL;
    this.#ends = Uint32Array.from(beamEnds);
    this.p0 = new Float64Array(this.pool * 3);
    this.v0 = new Float64Array(this.pool * 3);
    this.born = new Float64Array(this.pool).fill(-1);
    this.seam = new Int32Array(this.pool).fill(-1);
    const nodes = new Set<number>();
    for (const s of tracker.table.seams) for (const b of s.beams) for (let e = 0; e < 2; e++) nodes.add(this.#ends[b * 2 + e]!);
    this.#nodes = Uint32Array.from([...nodes].sort((a, b) => a - b));
    this.#slotOfNode = new Map(Array.from(this.#nodes, (n, i): [number, number] => [n, i]));
    this.#prev = new Float64Array(this.#nodes.length * 3);
  }

  update(input: FrameInput): void {
    // The core's step number drives everything: a repeated frame (pause) or an earlier one does nothing.
    if (input.step <= this.lastStep) return;
    this.tracker.update(input);
    const step = input.step;
    const p = input.positions;
    const seams = this.tracker.table.seams;
    for (let k = 0; k < seams.length; k++) {
      const open = this.tracker.openStep[k]!;
      if (open < 0 || step < open || step >= open + SPAWN_STEPS) continue;
      this.#spawnSeam(input, k, step === open, p);
    }
    // Remember where the tracked nodes were, for the next step's velocities.
    for (let i = 0; i < this.#nodes.length; i++) for (let c = 0; c < 3; c++) this.#prev[i * 3 + c] = p[this.#nodes[i]! * 3 + c]!;
    this.#prevStep = step;
    this.lastStep = step;
  }

  /** The velocity of a tracked node (m/s) from its last two steps, zero when there is no earlier step. */
  #nodeVelocity(n: number, p: Readonly<Float64Array>, step: number, c: number): number {
    if (this.#prevStep < 0 || this.#prevStep >= step) return 0;
    const slot = this.#slotOfNode.get(n)!;
    return ((p[n * 3 + c]! - this.#prev[slot * 3 + c]!) * HZ) / (step - this.#prevStep);
  }

  #emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, step: number, seam: number): void {
    const i = this.#head;
    this.#head = (this.#head + 1) % this.pool;
    this.p0[i * 3] = x;
    this.p0[i * 3 + 1] = y;
    this.p0[i * 3 + 2] = z;
    this.v0[i * 3] = vx;
    this.v0[i * 3 + 1] = vy;
    this.v0[i * 3 + 2] = vz;
    this.born[i] = step;
    this.seam[i] = seam;
    this.spawned++;
  }

  #spawnSeam(input: FrameInput, k: number, atOpen: boolean, p: Readonly<Float64Array>): void {
    const step = input.step;
    const beams = this.tracker.table.seams[k]!.beams;
    if (beams.length === 0) return;
    const ends = this.#ends;
    let draw = 0;
    // The anchors: both end nodes of every beam at the open step, so the box covers the whole gap line.
    if (atOpen) {
      for (const b of beams) {
        for (let e = 0; e < 2; e++) {
          const n = ends[b * 2 + e]!;
          this.#emit(
            p[n * 3]!, p[n * 3 + 1]!, p[n * 3 + 2]!,
            this.#nodeVelocity(n, p, step, 0), this.#nodeVelocity(n, p, step, 1), this.#nodeVelocity(n, p, step, 2),
            step, k,
          );
        }
      }
    }
    // Seeded points along random beams of the seam, flung a little.
    for (let j = 0; j < PER_STEP; j++) {
      const b = beams[Math.min(beams.length - 1, Math.floor(seed(step, k, draw++) * beams.length))]!;
      const t = seed(step, k, draw++);
      const a = ends[b * 2]!;
      const c = ends[b * 2 + 1]!;
      const pos = [0, 0, 0];
      const vel = [0, 0, 0];
      for (let d = 0; d < 3; d++) {
        pos[d] = p[a * 3 + d]! + t * (p[c * 3 + d]! - p[a * 3 + d]!);
        const va = this.#nodeVelocity(a, p, step, d);
        const vc = this.#nodeVelocity(c, p, step, d);
        vel[d] = va + t * (vc - va) + (seed(step, k, draw++) - 0.5) * 4 + (d === 1 ? 1.5 : 0);
      }
      this.#emit(pos[0]!, pos[1]!, pos[2]!, vel[0]!, vel[1]!, vel[2]!, step, k);
    }
    // Where two craft were pressed against the seam's line: a few more there.
    const pairs = input.pairs;
    const [lo, hi] = this.#lineBox(k, p);
    for (let i = 0; i < pairs.kind.length; i++) {
      if (pairs.gap[i]! > PRESS_GAP) continue;
      let near = true;
      for (let d = 0; d < 3; d++) near &&= pairs.pa[i * 3 + d]! >= lo[d]! - PRESS_RADIUS && pairs.pa[i * 3 + d]! <= hi[d]! + PRESS_RADIUS;
      if (!near) continue;
      for (let j = 0; j < PER_PAIR; j++) {
        const v = [0, 0, 0];
        for (let d = 0; d < 3; d++) v[d] = (seed(step, k, draw++) - 0.5) * 6;
        this.#emit(pairs.pa[i * 3]!, pairs.pa[i * 3 + 1]!, pairs.pa[i * 3 + 2]!, v[0]!, v[1]! + 1.5, v[2]!, step, k);
      }
    }
  }

  /** The box around a seam's gap line (all its beams' end nodes) in the given positions. */
  #lineBox(k: number, p: Readonly<Float64Array>): [number[], number[]] {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const b of this.tracker.table.seams[k]!.beams) {
      for (let e = 0; e < 2; e++) {
        const n = this.#ends[b * 2 + e]!;
        for (let d = 0; d < 3; d++) {
          lo[d] = Math.min(lo[d]!, p[n * 3 + d]!);
          hi[d] = Math.max(hi[d]!, p[n * 3 + d]!);
        }
      }
    }
    return [lo, hi];
  }

  /** Whether slot `i` is a live particle at `step`. */
  isLive(i: number, step: number): boolean {
    if (this.seam[i]! < 0) return false;
    const age = step - this.born[i]!;
    return age >= 0 && age < PARTICLE_LIFE;
  }

  /** Live particles at `step`, all seams (or one). */
  liveCount(step: number, seam = -1): number {
    let n = 0;
    for (let i = 0; i < this.pool; i++) if (this.isLive(i, step) && (seam < 0 || this.seam[i] === seam)) n++;
    return n;
  }

  /** The live particles' positions at `step`, three per particle, in slot order, with their seam ids. */
  positionsAt(step: number): { positions: Float64Array; seams: Int32Array } {
    const slots: number[] = [];
    for (let i = 0; i < this.pool; i++) if (this.isLive(i, step)) slots.push(i);
    const positions = new Float64Array(slots.length * 3);
    const seams = new Int32Array(slots.length);
    slots.forEach((i, j) => {
      particleAt(this.p0.subarray(i * 3, i * 3 + 3), this.v0.subarray(i * 3, i * 3 + 3), ageSeconds(this.born[i]!, step), positions, j * 3);
      seams[j] = this.seam[i]!;
    });
    return { positions, seams };
  }

  /** Axis-aligned box `[minx, miny, minz, maxx, maxy, maxz]` of the particles born at `bornStep` for `seam`, or null. */
  boxOfBorn(seam: number, bornStep: number): number[] | null {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    let any = false;
    for (let i = 0; i < this.pool; i++) {
      if (this.seam[i] !== seam || this.born[i] !== bornStep) continue;
      any = true;
      for (let d = 0; d < 3; d++) {
        box[d] = Math.min(box[d]!, this.p0[i * 3 + d]!);
        box[3 + d] = Math.max(box[3 + d]!, this.p0[i * 3 + d]!);
      }
    }
    return any ? box : null;
  }

  /** The debug tool as plain data: spawn lines of seams that are spawning and live counts per seam. */
  debug(step: number, positions: Readonly<Float64Array>): GapDebug {
    const seams = this.tracker.table.seams;
    const live = new Uint32Array(seams.length);
    for (let i = 0; i < this.pool; i++) if (this.isLive(i, step)) live[this.seam[i]!]!++;
    const rows: GapDebugRow[] = [];
    let beams = 0;
    let total = 0;
    for (const s of seams) {
      const open = this.tracker.openStep[s.index]!;
      const spawning = open >= 0 && step >= open && step < open + SPAWN_STEPS;
      rows.push({ seam: s.index, spawning, live: live[s.index]! });
      total += live[s.index]!;
      if (spawning) beams += s.beams.length;
    }
    const pos = new Float32Array(beams * 6);
    const col = new Float32Array(beams * 6);
    let o = 0;
    const rgb = seamColour(1, true);
    for (const row of rows) {
      if (!row.spawning) continue;
      for (const b of seams[row.seam]!.beams) {
        for (let e = 0; e < 2; e++) {
          const n = this.#ends[b * 2 + e]!;
          for (let d = 0; d < 3; d++) {
            pos[o + d] = positions[n * 3 + d]!;
            col[o + d] = rgb[d]!;
          }
          o += 3;
        }
      }
    }
    return { rows, total, lines: { positions: pos, colours: col } };
  }

  /** A copy of the pool's state, for equality between runs. */
  snapshot(): { p0: Float64Array; v0: Float64Array; born: Float64Array; seam: Int32Array; spawned: number } {
    return { p0: Float64Array.from(this.p0), v0: Float64Array.from(this.v0), born: Float64Array.from(this.born), seam: Int32Array.from(this.seam), spawned: this.spawned };
  }
}
