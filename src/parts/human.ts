// Plan 028, phase 28.2: the human walker. Light, quick, springy legs.

import type { CommandBatch } from '../commands.ts';
import { addWalker, type Walker, type WalkerAt, type WalkerStyle } from './walker.ts';

export const HUMAN_WALKER: WalkerStyle = {
  torsoKg: 46,
  thighKg: 8,
  shinKg: 4,
  halfWidth: 0.2,
  legX: 0.12,
  cap: 1500,
  rate: 8,
  hipAmp: 0.72,
  kneeAmp: 1.5,
  stride: 1.55,
};

/** Appends a human walker (about 66 kg, 1.8 m tall) to `batch`. */
export function addHuman(
  batch: CommandBatch,
  first: { node: number; segment: number; joint: number; character: number },
  at: WalkerAt,
  style: Partial<WalkerStyle> = {},
): Walker {
  return addWalker(batch, first, at, { ...HUMAN_WALKER, ...style });
}
