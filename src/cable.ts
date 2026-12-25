/**
 * Purpose: a cable between any two things in a world, made while it runs: hook on, pull, reel in or
 * out, let go. It is one or more core rope beams (`CommandBatch.setBeamRope`), so it goes slack,
 * pulls tight and snaps by the ordinary beam laws, and needs nothing new from the core.
 * Value: towing, a winch, a crane or a grapple is this class plus a game's own controls and look.
 *
 * The rope is straight: it passes through whatever is between its ends. It has no weight of its own.
 * `BendingCable` (`bending-cable.ts`) bends and lies on things, and costs more.
 */

import { CommandBatch, REJECTED } from './commands.ts';
import { BEAM_BROKEN } from './core.ts';
import type { World } from './world.ts';

export interface CableOptions {
  /** Pull that snaps it, newtons. */
  strengthN: number;
  /** How far it stretches before it snaps, as a share of its length. Nylon is about 0.2, steel 0.01. Default 0.05. */
  stretch?: number;
  /** Loose length on hooking up, metres. Default 0. */
  slackM?: number;
}

export interface CableState {
  /** Length when just taut, and the distance between the ends now, metres (means over the strands). */
  lengthM: number;
  spanM: number;
  /** Pull of all the strands added up, newtons; 0 when slack. */
  tensionN: number;
  /** Share of the breaking pull in the worst strand, 0 to 1. */
  load: number;
}

/** The shortest a strand can be reeled, metres. */
const SHORTEST_M = 0.5;
/** Damping, as seconds of its own stiffness: enough to stop a taut rope ringing. */
const DAMPING_S = 0.02;

interface Strand {
  readonly node: number;
  beam: number;
  rest: number;
}

export class Cable {
  readonly from: number;
  readonly #world: World;
  readonly #strands: Strand[];
  /** Pull at a strain of 1, newtons, for one strand. */
  readonly #stiffness: number;
  readonly #stretch: number;

  /**
   * Hooks node `from` to every node in `to`, at their present distances. Several nodes spread the pull
   * like a sling, each strand carrying an equal share of the strength. The two things become one vessel.
   */
  constructor(world: World, from: number, to: readonly number[], options: CableOptions) {
    const { strengthN, stretch = 0.05, slackM = 0 } = options;
    if (!(strengthN > 0) || !(stretch > 0) || !(slackM >= 0)) throw new RangeError('invalid cable');
    if (!to.length || to.includes(from) || new Set(to).size !== to.length) throw new RangeError('a cable needs separate ends');
    this.#world = world;
    this.from = from;
    this.#stretch = stretch;
    this.#stiffness = strengthN / to.length / stretch;
    const p = world.positions();
    this.#strands = to.map((node) => ({ node, beam: -1, rest: Math.max(SHORTEST_M, span(p, from, node) + slackM) }));
    this.#string();
  }

  /** The nodes it still holds. */
  get to(): number[] {
    this.#dropSnapped();
    return this.#strands.map((s) => s.node);
  }

  /** Reels in (positive) or out by `metres`. Call it between steps; a winch calls it once a step. */
  reel(metres: number): void {
    if (!Number.isFinite(metres)) throw new RangeError('invalid reel');
    this.#dropSnapped();
    if (!metres || !this.#strands.length) return;
    for (const s of this.#strands) s.rest = Math.max(SHORTEST_M, s.rest - metres);
    this.#string();
  }

  /** Lets go. */
  release(): void {
    this.#dropSnapped();
    const batch = new CommandBatch();
    for (const s of this.#strands) batch.deleteBeam(s.beam);
    this.#strands.length = 0;
    if (batch.count) this.#world.apply(batch);
  }

  /** What it carries now, or null once it is let go or every strand has snapped. */
  state(): CableState | null {
    this.#dropSnapped();
    const n = this.#strands.length;
    if (!n) return null;
    const p = this.#world.positions();
    const sum: CableState = { lengthM: 0, spanM: 0, tensionN: 0, load: 0 };
    for (const { node, rest } of this.#strands) {
      const distance = span(p, this.from, node);
      const strain = Math.max(0, distance / rest - 1);
      sum.lengthM += rest / n;
      sum.spanM += distance / n;
      sum.tensionN += strain * this.#stiffness;
      sum.load = Math.max(sum.load, strain / this.#stretch);
    }
    return sum;
  }

  /** Makes the strands at their present lengths. A beam's length is fixed, so reeling replaces it. */
  #string(): void {
    const batch = new CommandBatch();
    for (const s of this.#strands) if (s.beam >= 0) batch.deleteBeam(s.beam);
    const first = batch.count;
    for (const { node, rest } of this.#strands) {
      batch.addBeam(this.from, node, {
        rest, compliance: rest / this.#stiffness, damping: (this.#stiffness / rest) * DAMPING_S, yieldStrain: 10, breakStrain: this.#stretch,
      });
    }
    const { results } = this.#world.apply(batch);
    const ropes = new CommandBatch();
    this.#strands.forEach((s, i) => {
      s.beam = results[first + i]!;
      if (s.beam === REJECTED) throw new Error('the core refused the cable: is one of its ends gone?');
      ropes.setBeamRope(s.beam, true);
    });
    this.#world.apply(ropes);
  }

  #dropSnapped(): void {
    if (!this.#strands.length) return;
    const { flags } = this.#world.snapshot().beams;
    for (let i = this.#strands.length - 1; i >= 0; i--) {
      if (flags[this.#strands[i]!.beam]! & BEAM_BROKEN) this.#strands.splice(i, 1);
    }
  }
}

function span(p: ArrayLike<number>, a: number, b: number): number {
  return Math.hypot(p[a * 3]! - p[b * 3]!, p[a * 3 + 1]! - p[b * 3 + 1]!, p[a * 3 + 2]! - p[b * 3 + 2]!);
}
