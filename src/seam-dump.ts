/**
 * Purpose: the headless dump of `{seam, open_step}` for a scene (plan 009, 9.1). Replays a recording,
 * builds the seam table from the world's segment and beam reads after the setup, feeds the tracker
 * every step's events through the page's frame input, and returns the open seams.
 * Sits outside `src/effects/` on purpose, like `effect-feed.ts`: it is the page's side of the wall.
 */

import { readFrameInput } from './effect-feed.ts';
import { buildSeamTable, SeamTracker, type OpenSeam, type SeamTable } from './effects/seams.ts';
import { Player } from './recording.ts';
import type { Recording } from './recording.ts';
import type { World } from './world.ts';

/** The seam table of a world now (read calls only). */
export function seamTableOf(world: World): SeamTable {
  const s = world.segments();
  return buildSeamTable(s, world.snapshot().beams.ends);
}

export interface SeamDump {
  readonly table: SeamTable;
  readonly open: OpenSeam[];
  readonly tracker: SeamTracker;
  readonly steps: number;
}

/** Replays `rec` on `world` and reports which seams opened and when, learned from events alone. */
export function dumpSeams(world: World, rec: Recording): SeamDump {
  const player = new Player(world, rec);
  player.start();
  const table = seamTableOf(world);
  const tracker = new SeamTracker(table);
  while (!player.done) {
    player.advance();
    tracker.update(readFrameInput(world));
  }
  return { table, open: tracker.dump(), tracker, steps: player.step };
}
