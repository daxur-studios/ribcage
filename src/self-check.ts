/**
 * Purpose: plan 016, phase 16.7: the L3 stand ("seams at rest") as a library call. A craft stands 10 s on flat rock,
 * sleeping on, craft contact on, with self-collision off, on (activation, as the assembler sends it) or forced, and the run
 * reports the largest self impulse, pairs, active nodes, yields, breaks and the final hash.
 * Value: the developer check page (web/selfcheck.ts) and a Node test run the same code, so the page's hashes can be held
 * against Node's.
 */

import { CommandBatch, SELF_FORCED, SELF_ON } from './commands.ts';
import { EVENT_BREAK, EVENT_YIELD, type Core } from './core.ts';
import { prepareDrop } from './landing.ts';
import { compileCraft } from './parts/assemble.ts';
import { compileTerrain, flatTerrain } from './terrain.ts';
import { World } from './world.ts';

export { SELF_FORCED, SELF_ON };

/** The L3 stand: 10 s at 60 Hz. */
export const STAND_STEPS = 600;
/** ε as a share of the craft's weight impulse over one step (plan 016, L3). */
export const EPS_SHARE = 0.01;

export interface StandRun {
  nodes: number;
  mass: number;
  /** Largest self-contact impulse of one step, N s. */
  maxImpulse: number;
  maxPairs: number;
  maxActive: number;
  yields: number[];
  breaks: number[];
  hash: bigint;
}

/** Self-collision off (`null`), on (`SELF_ON`) or forced (`SELF_FORCED`). */
export type StandMode = number | null;

/** One stand of `craftText` on flat rock for `steps` steps. */
export function stand(core: Core, craftText: string, mode: StandMode, steps = STAND_STEPS): StandRun {
  const field = flatTerrain(2, 2, -100, -100, 200, 0.8);
  const flight = prepareDrop(craftText, { name: 'rock', x: 0, z: 0, yaw: 0 }, 0, field);
  const craft = flight.loaded.craft;
  const setup = new CommandBatch();
  compileTerrain(setup, field);
  compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: false, wheelContact: false, collide: true, partTags: true, selfCollide: false });
  setup.setSleeping(true);
  const world = new World(core);
  try {
    if (world.apply(setup).rejected !== 0) throw new Error('setup refused');
    if (mode !== null) {
      const b = new CommandBatch();
      b.setSelfCollide(mode);
      if (world.apply(b).rejected !== 0) throw new Error('mode switch refused');
    }
    const out: StandRun = { nodes: craft.nodes.length, mass: craft.nodes.reduce((m, n) => m + n.mass, 0), maxImpulse: 0, maxPairs: 0, maxActive: 0, yields: [], breaks: [], hash: 0n };
    const yields = new Set<number>();
    const breaks = new Set<number>();
    for (let s = 0; s < steps; s++) {
      world.step();
      for (const e of world.events()) {
        if (e.kind === EVENT_YIELD) yields.add(e.index);
        if (e.kind === EVENT_BREAK) breaks.add(e.index);
      }
      const st = world.selfStats();
      out.maxImpulse = Math.max(out.maxImpulse, st.impulse);
      out.maxPairs = Math.max(out.maxPairs, st.pairs);
      out.maxActive = Math.max(out.maxActive, st.active);
    }
    out.yields = [...yields].sort((a, b) => a - b);
    out.breaks = [...breaks].sort((a, b) => a - b);
    out.hash = world.stateHash;
    return out;
  } finally {
    world.free();
  }
}

/** ε for a craft of `mass` kg: 1% of its weight over one step, N s. */
export function epsilon(mass: number): number {
  return EPS_SHARE * mass * 9.81 * (1 / 60);
}

/** L3's per-craft verdict from an off run and an on run: no self impulse over ε, no new yield or break. (Energy drift is the Node test's.) */
export function readStand(off: StandRun, on: StandRun): { newYields: number; newBreaks: number; ok: boolean } {
  const newYields = on.yields.filter((k) => !off.yields.includes(k)).length;
  const newBreaks = on.breaks.filter((k) => !off.breaks.includes(k)).length;
  return { newYields, newBreaks, ok: on.maxImpulse <= epsilon(on.mass) && newYields === 0 && newBreaks === 0 };
}
