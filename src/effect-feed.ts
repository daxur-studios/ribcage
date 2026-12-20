/**
 * Purpose: reads one frame input from a world (plan 009, 9.0): positions, events, vessels and craft
 * pairs, all copies. This file sits outside `src/effects/` on purpose: it is the page's side of the
 * wall, and the only place that touches the world on the layer's behalf, through read calls only.
 * Value: tests and pages feed the layer the same way, so what is tested headlessly is what the page does.
 */

import { frameInput, type FrameInput, type GroundReads } from './effects/frame-input.ts';
import type { VesselProps } from './core.ts';
import { DEFORM_GRID_CELL } from './commands.ts';
import { packSea } from './water-f32.ts';
import type { Water } from './water.ts';
import type { World } from './world.ts';

/** Mass, momentum and spin per vessel id (read calls only; 9.4). */
function readVesselProps(world: World): VesselProps[] {
  const out: VesselProps[] = [];
  for (let v = 0, n = world.vessels().ids; v < n; v++) out.push(world.vesselProps(v));
  return out;
}

/** What the page knows beyond the world: the sea's TypeScript mirror and which ground is soft (9.6). */
export interface FeedExtras {
  water?: Water;
  soft?: (x: number, z: number) => boolean;
  /** Surface material row at (x, z): 0 rock, 1 sand, 2 mud, 3 snow (9.8). */
  material?: (x: number, z: number) => number;
}

/** The frame input after the world's last step, with the step's blast rows when there are any (22.5). Read calls only. */
export function readFrameInput(world: World, extras?: FeedExtras, windAt?: FrameInput['windAt']): FrameInput {
  let ground = readGround(world, extras);
  if (windAt) ground = { ...ground, windAt };
  const blasts = world.core.blasts(world.host);
  return frameInput(Number(world.stepCount), world.positions(), world.events(), world.vessels(), world.craftPairs(), readVesselProps(world), blasts.length ? { ...ground, blasts } : ground);
}

/** The sea and the deform grid (copies) and the soft-ground read, for the 9.6 triggers. Read calls only. */
function readGround(world: World, extras?: FeedExtras): GroundReads | undefined {
  if (!extras) return undefined;
  const out: GroundReads = {};
  const step = Number(world.stepCount);
  if (extras.water?.ever) out.sea = packSea(extras.water, step);
  const grid = world.deformGrid();
  if (grid) out.deform = { x0: grid.x0, z0: grid.z0, cell: DEFORM_GRID_CELL, heights: grid.heights };
  if (extras.soft) out.soft = extras.soft;
  if (extras.material) out.material = extras.material;
  return out;
}
