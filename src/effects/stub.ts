/**
 * Purpose: a stand-in effect with real work and a checkable result (plan 009, 9.0). It reads every
 * part of the frame input, folds them into a hash and keeps a small seeded particle pool, so a
 * frame has a cost of the right kind to measure and a number to compare between runs.
 * Value: proves the wall (a run with the stub on ends on the recorded hashes), proves the effect
 * state is a function of the recording (the same fold twice), and gives the harness something to time.
 */

import type { Effect } from './layer.ts';
import type { FrameInput } from './frame-input.ts';

const POOL = 256;

/** A small deterministic generator seeded from step and index: no clock, no `Math.random`. */
function seeded(step: number, k: number): number {
  let x = (Math.imul(step + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b)) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d) >>> 0;
  x ^= x >>> 12;
  return (x >>> 0) / 0x100000000;
}

export class StubEffect implements Effect {
  readonly name = 'stub';
  /** A fold of everything read, in frame order. */
  digest = 0x811c9dc5;
  frames = 0;
  eventsSeen = 0;
  pairsSeen = 0;
  /** Heights of a fixed pool of particles, advanced from the step number. */
  readonly pool = new Float64Array(POOL);

  update(input: FrameInput): void {
    const p = input.positions;
    let acc = this.digest;
    for (let i = 0; i < p.length; i += 3) acc = Math.imul(acc ^ ((p[i]! * 1024) | 0), 0x01000193) >>> 0;
    for (const e of input.events) acc = Math.imul(acc ^ (e.kind * 31 + e.index), 0x01000193) >>> 0;
    this.eventsSeen += input.events.length;
    this.pairsSeen += input.pairs.kind.length;
    acc = Math.imul(acc ^ input.vessels.ids ^ input.step, 0x01000193) >>> 0;
    for (let k = 0; k < POOL; k++) this.pool[k] = this.pool[k]! * 0.98 + seeded(input.step, k);
    this.digest = acc;
    this.frames++;
  }
}
