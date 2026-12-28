/** Purpose: runs an example in Node on the real core, with no page or worker, for the scene tests. */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { CommandBatch, Core, STEP_SECONDS, World } from '@daxur-studios/ribcage';
import { readDamage, type Damage } from '../app/sim/damage';
import type { Drive, Scene } from '../app/sim/scene';

export interface Run extends Damage {
  /** Setup and drive commands the core refused. */
  rejected: number;
  /** Highest and lowest node at the end, metres. */
  top: number;
  bottom: number;
  hash: bigint;
}

/** Called after each step. */
export type Watch = (step: number, world: World) => void;

export async function loadCore(): Promise<Core> {
  return Core.load(await readFile(createRequire(import.meta.url).resolve('@daxur-studios/ribcage/beam_core.wasm')));
}

export function runScene(core: Core, scene: Scene, seconds: number, drive?: Drive, watch?: Watch): Run {
  const world = new World(core);
  try {
    let rejected = world.apply(scene.setup).rejected;
    let seen = { from: world.positions(), to: world.positions() };
    for (let step = 0; step < Math.round(seconds / STEP_SECONDS); step++) {
      const batch = new CommandBatch();
      drive?.(batch, step, seen);
      rejected += world.apply(batch).rejected;
      world.step();
      if (drive) seen = { from: seen.to, to: world.positions() };
      watch?.(step, world);
    }
    const heights = world.positions().filter((_, i) => i % 3 === 1);
    return { ...readDamage(world.snapshot().beams), rejected, top: Math.max(...heights), bottom: Math.min(...heights), hash: world.stateHash };
  } finally {
    world.free();
  }
}
