/**
 * Purpose: reads one frame input from a world (plan 009, 9.0): positions, events, vessels and craft
 * pairs, all copies. This file sits outside `src/effects/` on purpose: it is the page's side of the
 * wall, and the only place that touches the world on the layer's behalf, through read calls only.
 * Value: tests and pages feed the layer the same way, so what is tested headlessly is what the page does.
 */

import { frameInput, type FrameInput } from './effects/frame-input.ts';
import type { World } from './world.ts';

/** The frame input after the world's last step. Read calls only. */
export function readFrameInput(world: World): FrameInput {
  return frameInput(Number(world.stepCount), world.positions(), world.events(), world.vessels(), world.craftPairs());
}
