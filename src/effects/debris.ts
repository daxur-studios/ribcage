/**
 * Purpose: plan 009, phase 9.5, small wreckage becomes GPU debris. The pieces `DebrisSelect` (9.4) chose
 * are handed over, one way: from then on the page stops reading the piece's nodes (`drawnNodeCount`,
 * `isHanded`) and draws instanced debris from a pool of 4096 instead. A debris chunk is a spawn record
 * (where, how fast, which step, when it lands); its place at any step is a closed form (`debrisAt`), so
 * the TSL version needs one uniform (the core's step number) and pause or slow motion cannot drift it.
 * Value: wreckage stops costing a drawn mesh, and starts exactly where the piece was, at its velocity.
 * The motion is ballistic and ends on the ground read at the hand-off (no craft contact, a plain rule of
 * the page, never physics). The core keeps the vessel as it is: nothing here writes to it. Seeds come from
 * the step and the vessel id, never the clock or `Math.random`.
 */

import type { DebrisSelect } from './debris-select.ts';
import type { FrameInput } from './frame-input.ts';
import type { Effect } from './layer.ts';
import { seed } from './gap-particles.ts';
import { groundHeight } from './triggers.ts';

/** The pool size; the oldest chunk is recycled first. */
export const POOL = 4096;
/** Chunks one piece becomes, at most (one per node below that). */
export const CHUNKS_PER_PIECE = 4;
/** Chunks start within this many metres of the piece's centre (a node's size). */
export const NODE_RADIUS = 0.25;
/** A chunk rests with its centre this high above the ground. */
export const REST_HEIGHT = 0.1;
/** Half the pull: `p = p0 + a (v0 + a h)`, `h = (0, GRAVITY_HALF, 0)`. */
export const GRAVITY_HALF = -4.905;
/** Landing age used when there is no ground to land on. */
export const NEVER = 1e9;

/** Where a chunk is `age` seconds after the hand-off (plain numbers, the CPU twin); the age is held at `land`. */
export function debrisAt(p0: ArrayLike<number>, v0: ArrayLike<number>, age: number, land: number, out: Float64Array, o = 0): void {
  const a = Math.max(0, Math.min(age, land));
  for (let k = 0; k < 3; k++) out[o + k] = p0[k]! + a * (v0[k]! + a * (k === 1 ? GRAVITY_HALF : 0));
}

/** The same in 32-bit, one rounding per operation in the order the TSL version computes them. */
export function debrisAtF32(p0: ArrayLike<number>, v0: ArrayLike<number>, age: number, land: number, out: Float64Array, o = 0): void {
  const f = Math.fround;
  const a = f(Math.max(0, Math.min(f(age), f(land))));
  for (let k = 0; k < 3; k++) {
    const h = k === 1 ? f(GRAVITY_HALF) : 0;
    out[o + k] = f(f(p0[k]!) + f(a * f(f(v0[k]!) + f(a * h))));
  }
}

/** The age (s) at which a chunk launched from height `y0` with vertical speed `vy` reaches `target`, 0 when already below. */
export function landingAge(y0: number, vy: number, target: number): number {
  if (!Number.isFinite(target)) return NEVER;
  if (y0 <= target) return 0;
  return (vy + Math.sqrt(vy * vy - 4 * GRAVITY_HALF * (y0 - target))) / (-2 * GRAVITY_HALF);
}

/** Nodes of this frame the page still reads as simulation: all but those of handed-over pieces. */
export function drawnNodeCount(input: FrameInput, fx: DebrisEffect): number {
  const nv = input.vessels.nodeVessel;
  let n = 0;
  for (let i = 0; i < nv.length; i++) if (!fx.isHanded(nv[i]!)) n++;
  return n;
}

export interface DebrisPieceRow {
  readonly vessel: number;
  readonly nodes: number;
  readonly chunks: number;
  readonly handedAt: number;
}

export interface DebrisViewDebug {
  readonly pieces: readonly DebrisPieceRow[];
  /** Live chunks. */
  readonly total: number;
  /** Nodes no longer drawn as simulation. */
  readonly handedNodes: number;
  /** A segment per chunk, from where it is to where it rests (six numbers each) and colours for a `LineSegments`. */
  readonly lines: { positions: Float32Array; colours: Float32Array };
}

export class DebrisEffect implements Effect {
  readonly name = 'debris';
  readonly pool: number;
  readonly select: DebrisSelect;
  readonly p0: Float64Array;
  readonly v0: Float64Array;
  /** The step each chunk was handed over at. */
  readonly born: Float64Array;
  /** The vessel the chunk came from; -1 for an empty slot. */
  readonly vessel: Int32Array;
  /** Seconds after birth at which the chunk rests (`NEVER` with no ground). */
  readonly landAge: Float64Array;
  /** Chunks spawned over the effect's life (more than the pool once slots are recycled). */
  spawned = 0;
  lastStep = -1;
  readonly #handed = new Map<number, { nodes: number; at: number }>();
  #head = 0;

  constructor(select: DebrisSelect, options: { pool?: number } = {}) {
    this.select = select;
    this.pool = options.pool ?? POOL;
    this.p0 = new Float64Array(this.pool * 3);
    this.v0 = new Float64Array(this.pool * 3);
    this.born = new Float64Array(this.pool).fill(-1);
    this.vessel = new Int32Array(this.pool).fill(-1);
    this.landAge = new Float64Array(this.pool).fill(NEVER);
  }

  /** Spawn attempts so far (every chunk is one). */
  get attempts(): number {
    return this.spawned;
  }

  /** Has this vessel been handed over (one way: never false again)? */
  isHanded(vessel: number): boolean {
    return this.#handed.has(vessel);
  }

  update(input: FrameInput): void {
    if (input.step <= this.lastStep) return;
    this.lastStep = input.step;
    this.select.update(input);
    const dbg = this.select.debug;
    if (dbg.step !== input.step || dbg.newlyChosen.length === 0) return;
    for (const v of dbg.newlyChosen) {
      const row = dbg.rows.find((r) => r.vessel === v);
      const p = input.props?.[v];
      if (!row || !p || this.#handed.has(v)) continue;
      this.#handed.set(v, { nodes: row.nodes, at: input.step });
      const vel: [number, number, number] = [p.momentum[0] / p.mass, p.momentum[1] / p.mass, p.momentum[2] / p.mass];
      const chunks = Math.min(CHUNKS_PER_PIECE, row.nodes);
      let draw = 0;
      for (let c = 0; c < chunks; c++) {
        const pos: [number, number, number] = [row.centre[0], row.centre[1], row.centre[2]];
        if (c > 0) {
          // A seeded point inside the node radius.
          const d = [seed(input.step, v, draw++) - 0.5, seed(input.step, v, draw++) - 0.5, seed(input.step, v, draw++) - 0.5];
          const len = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
          const r = (NODE_RADIUS * seed(input.step, v, draw++)) / len;
          for (let k = 0; k < 3; k++) pos[k]! += d[k]! * r;
        }
        this.#emit(pos, vel, input, v);
      }
    }
  }

  #emit(pos: readonly [number, number, number], vel: readonly [number, number, number], input: FrameInput, v: number): void {
    const i = this.#head;
    this.#head = (this.#head + 1) % this.pool;
    for (let k = 0; k < 3; k++) {
      this.p0[i * 3 + k] = pos[k]!;
      this.v0[i * 3 + k] = vel[k]!;
    }
    this.born[i] = input.step;
    this.vessel[i] = v;
    const g = groundHeight(input, pos[0], pos[2]);
    this.landAge[i] = Number.isNaN(g) ? NEVER : landingAge(pos[1], vel[1], g + REST_HEIGHT);
    this.spawned++;
  }

  /** Chunks in the pool (they never expire; only recycling removes them). */
  liveCount(): number {
    let n = 0;
    for (let i = 0; i < this.pool; i++) if (this.vessel[i]! >= 0) n++;
    return n;
  }

  /** The debug tool as plain data: a row per piece, the nodes handed over, and each chunk's flight to its rest point. */
  debug(step: number): DebrisViewDebug {
    const per = new Map<number, number>();
    for (let i = 0; i < this.pool; i++) if (this.vessel[i]! >= 0) per.set(this.vessel[i]!, (per.get(this.vessel[i]!) ?? 0) + 1);
    const pieces: DebrisPieceRow[] = [];
    let handedNodes = 0;
    for (const [vessel, h] of [...this.#handed].sort((a, b) => a[0] - b[0])) {
      handedNodes += h.nodes;
      pieces.push({ vessel, nodes: h.nodes, chunks: per.get(vessel) ?? 0, handedAt: h.at });
    }
    let total = 0;
    for (const n of per.values()) total += n;
    const positions = new Float32Array(total * 6);
    const colours = new Float32Array(total * 6);
    const tmp = new Float64Array(3);
    let o = 0;
    for (let i = 0; i < this.pool; i++) {
      if (this.vessel[i]! < 0) continue;
      const p = this.p0.subarray(i * 3, i * 3 + 3);
      const v = this.v0.subarray(i * 3, i * 3 + 3);
      debrisAt(p, v, (step - this.born[i]!) / 60, this.landAge[i]!, tmp);
      for (let k = 0; k < 3; k++) positions[o + k] = tmp[k]!;
      if (this.landAge[i]! < NEVER) debrisAt(p, v, this.landAge[i]!, this.landAge[i]!, tmp);
      for (let k = 0; k < 3; k++) positions[o + 3 + k] = tmp[k]!;
      colours.set([1, 0.6, 0.2, 0.3, 1, 0.4], o);
      o += 6;
    }
    return { pieces, total, handedNodes, lines: { positions, colours } };
  }

  /** A copy of the pool's state, for equality between runs. */
  snapshot(): { p0: Float64Array; v0: Float64Array; born: Float64Array; vessel: Int32Array; landAge: Float64Array; spawned: number } {
    return { p0: Float64Array.from(this.p0), v0: Float64Array.from(this.v0), born: Float64Array.from(this.born), vessel: Int32Array.from(this.vessel), landAge: Float64Array.from(this.landAge), spawned: this.spawned };
  }
}
