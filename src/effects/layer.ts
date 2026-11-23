/**
 * Purpose: the effect interface and the layer that runs effects over frame inputs (plan 009, 9.0).
 * Value: every effect of milestone 9 is one `Effect` in one `EffectLayer`, so "layer off" and
 * "layer on" are a single switch, and the wall test and the frame-cost harness work on any effect.
 */

import type { FrameInput } from './frame-input.ts';

/** One visual effect: state of its own, updated from the frame input and nothing else. */
export interface Effect {
  readonly name: string;
  /** Called once per frame with that frame's input. Must not keep or change the input's arrays. */
  update(input: FrameInput): void;
}

/** Runs its effects in order on every frame it is fed; `enabled = false` is "layer off" (no work at all). */
export class EffectLayer {
  enabled = true;
  readonly #effects: Effect[];
  #frames = 0;

  constructor(effects: Effect[] = []) {
    this.#effects = effects;
  }

  get effects(): readonly Effect[] {
    return this.#effects;
  }

  /** Frames the layer has run (off frames are not counted). */
  get frames(): number {
    return this.#frames;
  }

  frame(input: FrameInput): void {
    if (!this.enabled) return;
    for (const e of this.#effects) e.update(input);
    this.#frames++;
  }
}
