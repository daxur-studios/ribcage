// Plan 028, phase 28.2: the robot walker. Heavier, wider and stiffer than the human, with stronger
// leg servos; it walks slower and slower still uphill.

import type { CommandBatch } from '../commands.ts';
import { addWalker, type Walker, type WalkerAt, type WalkerStyle } from './walker.ts';

export const ROBOT_WALKER: WalkerStyle = {
  torsoKg: 90,
  thighKg: 14,
  shinKg: 8,
  halfWidth: 0.25,
  legX: 0.16,
  cap: 6000,
  rate: 8,
  hipAmp: 0.7,
  kneeAmp: 1.5,
  stride: 1.95,
};

/** Appends a robot walker (about 134 kg, 1.5 m tall) to `batch`. */
export function addRobot(
  batch: CommandBatch,
  first: { node: number; segment: number; joint: number; character: number },
  at: WalkerAt,
  style: Partial<WalkerStyle> = {},
): Walker {
  return addWalker(batch, first, at, { ...ROBOT_WALKER, ...style });
}
