/**
 * Purpose: an explosive charge with a fuse: stuck to a node or left at a point, set off by its timer
 * or by hand. It cuts the beams right beside it, as a charge laid against a wall or a rock does, and
 * sets off the core's own air blast (`CommandBatch.blast`), which throws loose things, breaks weak
 * beams and digs a crater where the ground can be dug.
 * Value: a bomb, a mine or a demolition charge is this class plus a game's own look and rules.
 *
 * The charge has no body: it weighs nothing and nothing bumps into it.
 */

import type { CommandBatch } from './commands.ts';
import { BEAM_ALIVE, BEAM_BROKEN } from './core.ts';
import { STEP_SECONDS } from './design.ts';
import type { World } from './world.ts';

type Point = readonly [number, number, number];

/** A fixed point, or a node to ride on with an offset from it in world axes. */
export type ChargePlace = { readonly at: Point } | { readonly node: number; readonly offset?: Point };

export interface ChargeOptions {
  /** Kilograms of TNT. */
  yieldKg: number;
  /** Seconds from placing to the blast; left out, it waits for `detonate`. */
  fuseS?: number;
  /** How far the blast is worked out, metres. Default: 15 m for each cube root of a kilogram. */
  reachM?: number;
  /**
   * Beams passing this close are cut, metres. The core's blast is an air blast, which hardly grows once
   * it is close, so this stands for the shock into what the charge touches. 0 for none. Default: 0.5 m
   * for each cube root of a kilogram, about what an untamped charge breaches in rock **[assumption]**.
   */
  breachM?: number;
  /** False for a beam the charge must leave whole. Default: it cuts them all. */
  cuts?: (beam: number) => boolean;
}

export class Charge {
  readonly yieldKg: number;
  readonly reachM: number;
  readonly breachM: number;
  readonly #place: ChargePlace;
  readonly #cuts: (beam: number) => boolean;
  /** Steps until it goes off. */
  #left: number;
  #spent = false;

  constructor(place: ChargePlace, options: ChargeOptions) {
    const { yieldKg, fuseS = Infinity, reachM = 15 * Math.cbrt(yieldKg), breachM = 0.5 * Math.cbrt(yieldKg), cuts = () => true } = options;
    if (!(yieldKg > 0) || !Number.isFinite(yieldKg) || !(fuseS >= 0) || !(reachM > 0) || !(breachM >= 0)) throw new RangeError('invalid charge');
    this.#place = place;
    this.yieldKg = yieldKg;
    this.reachM = reachM;
    this.breachM = breachM;
    this.#cuts = cuts;
    this.#left = Math.round(fuseS / STEP_SECONDS);
  }

  /** Seconds left on the fuse; infinite with no fuse. */
  get fuseS(): number {
    return this.#left * STEP_SECONDS;
  }

  get spent(): boolean {
    return this.#spent;
  }

  /** Where it is, given the world's node positions. */
  position(positions: ArrayLike<number>): [number, number, number] {
    if ('at' in this.#place) return [...this.#place.at];
    const { node, offset = [0, 0, 0] } = this.#place;
    return [positions[node * 3]! + offset[0], positions[node * 3 + 1]! + offset[1], positions[node * 3 + 2]! + offset[2]];
  }

  /** Goes off at the next `tick`. */
  detonate(): void {
    this.#left = 0;
  }

  /** Call once before every step. Returns where it blew up on the step it does, else null. */
  tick(batch: CommandBatch, world: World): [number, number, number] | null {
    if (this.#spent) return null;
    if (this.#left > 0) {
      this.#left--;
      return null;
    }
    this.#spent = true;
    const positions = world.positions();
    const at = this.position(positions);
    if (this.breachM) this.#breach(batch, world, positions, at);
    batch.blast(...at, this.yieldKg, this.reachM);
    return at;
  }

  #breach(batch: CommandBatch, world: World, positions: ArrayLike<number>, at: Point): void {
    const { ends, flags } = world.snapshot().beams;
    for (let beam = 0; beam < flags.length; beam++) {
      if (!(flags[beam]! & BEAM_ALIVE) || flags[beam]! & BEAM_BROKEN || !this.#cuts(beam)) continue;
      if (near(positions, ends[beam * 2]!, ends[beam * 2 + 1]!, at) <= this.breachM) batch.breakBeam(beam);
    }
  }
}

/** From a point to the nearest place on the line between two nodes. */
function near(p: ArrayLike<number>, a: number, b: number, at: Point): number {
  const from = [0, 1, 2].map((k) => at[k]! - p[a * 3 + k]!);
  const along = [0, 1, 2].map((k) => p[b * 3 + k]! - p[a * 3 + k]!);
  const dot = (u: number[], v: number[]): number => u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  const t = Math.max(0, Math.min(1, dot(from, along) / (dot(along, along) || 1)));
  return Math.hypot(...from.map((v, k) => v - along[k]! * t));
}
