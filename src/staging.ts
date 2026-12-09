/**
 * Purpose: staging (plan 021, phase 21.3): an ordered list of action sets, each fired by one Stage
 * press, and the two-stage rocket that splits on it. A set can fire decouplers (by part id) and
 * light thrusters. Firing a decoupler sends `CMD_FIRE_DECOUPLER` for its break group, pushing along
 * the line from its bottom ring's centre to its top ring's centre as they stand at that moment.
 * Value: a game's Stage button. The host keeps the list; the craft file carries it from 21.4.
 */

import { CommandBatch } from './commands.ts';
import { decoupler } from './parts/decoupler.ts';
import { engine } from './parts/engine.ts';
import { pod } from './parts/pod.ts';
import { tank } from './parts/tank.ts';
import { assemble, compileCraft, decouplerGroup, type Assembly, type Craft } from './parts/assemble.ts';
import { compileTerrain, landingField, type Terrain } from './terrain.ts';

/** One action of a stage: fire a decoupler part, or set a thruster's throttle. */
export type StageAction = { decouple: string } | { throttle: number; thruster: number };

/** The staging list: stage 0 first, each an action set fired together. */
export type StagingList = readonly (readonly StageAction[])[];

/**
 * Walks a staging list. `stage` appends the next set's commands to `batch` and returns its number,
 * or -1 once the list is spent. Positions are the world's current ones (`World.positions()`).
 */
export class Staging {
  readonly list: StagingList;
  readonly craft: Craft;
  /** Break groups in the world before this craft's (the core numbers groups world-wide). */
  readonly firstGroup: number;
  #next = 0;

  constructor(craft: Craft, list: StagingList, firstGroup = 0) {
    for (const set of list) {
      for (const a of set) {
        if ('decouple' in a && !(craft.decouplers ?? []).some((d) => d.part === a.decouple)) throw new Error(`the staging list names ${a.decouple}, which is not a decoupler of the craft`);
      }
    }
    this.list = list;
    this.craft = craft;
    this.firstGroup = firstGroup;
  }

  /** The next stage's number (the list's length once spent). */
  get next(): number {
    return this.#next;
  }

  stage(batch: CommandBatch, positions: Float64Array): number {
    if (this.#next >= this.list.length) return -1;
    const k = this.#next++;
    for (const a of this.list[k]!) {
      if ('decouple' in a) {
        const d = this.craft.decouplers!.find((x) => x.part === a.decouple)!;
        const dir = pushDirection(positions, d.bottom, d.top);
        batch.fireDecoupler(decouplerGroup(this.craft, d.group, this.firstGroup), d.impulse, dir[0], dir[1], dir[2]);
      } else {
        batch.setThrottle(a.thruster, a.throttle);
      }
    }
    return k;
  }
}

/** The line from the centre of `bottom` to the centre of `top`, as they stand (not normalised). */
export function pushDirection(positions: Float64Array, bottom: readonly number[], top: readonly number[]): [number, number, number] {
  const centre = (ring: readonly number[]): [number, number, number] => {
    const c: [number, number, number] = [0, 0, 0];
    for (const n of ring) for (let i = 0; i < 3; i++) c[i]! += positions[3 * n + i]!;
    return [c[0] / ring.length, c[1] / ring.length, c[2] / ring.length];
  };
  const a = centre(bottom);
  const b = centre(top);
  return [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
}

/** The two-stage rocket's decoupler push, newton-seconds each side. */
export const TWO_STAGE_IMPULSE = 1500;

/**
 * The two-stage rocket, built in code (the file carries decouplers from 21.4): an engine, a tank,
 * the decoupler, then the upper stage's tank and pod: 4150 kg, the upper stage about 2.3 t. The
 * upper stage has no engine yet: the engine generator has only a top ring (21.5 adds one).
 */
export function twoStageAssembly(impulse = TWO_STAGE_IMPULSE): Assembly {
  const ring = { ringNodes: 8, material: 'aluminium' as const };
  return {
    root: 'engine',
    place: { x: 0, y: 0.6, z: 0, yaw: 0 },
    parts: [
      { id: 'engine', part: engine({ ringNodes: 8, topRadius: 1.25, nozzleRadius: 1.25, height: 1, material: 'steel', memberArea: 0.0006, mass: 800, maxThrust: 160000 }) },
      { id: 'tank0', part: tank({ ...ring, radius: 1.25, length: 2.5, rings: 4, wallArea: 0.0008, mass: 1000 }) },
      { id: 'decoupler', part: decoupler({ ...ring, radius: 1.25, height: 0.3, memberArea: 0.0006, mass: 150, impulse }) },
      { id: 'tank1', part: tank({ ...ring, radius: 1.25, length: 2.5, rings: 4, wallArea: 0.0008, mass: 1000 }) },
      { id: 'pod', part: pod({ ...ring, bottomRadius: 1.25, topRadius: 0.75, height: 1.2, memberArea: 0.0006, mass: 1200 }) },
    ],
    joins: [
      { child: 'tank0', childPort: 'bottom', parent: 'engine', parentPort: 'top', clock: 0 },
      { child: 'decoupler', childPort: 'bottom', parent: 'tank0', parentPort: 'top', clock: 0 },
      { child: 'tank1', childPort: 'bottom', parent: 'decoupler', parentPort: 'top', clock: 0 },
      { child: 'pod', childPort: 'bottom', parent: 'tank1', parentPort: 'top', clock: 0 },
    ],
  };
}

/** The two-stage rocket's staging list: one stage, the decoupler. */
export const TWO_STAGE_LIST: StagingList = [[{ decouple: 'decoupler' }]];

export interface TwoStage {
  craft: Craft;
  field: Terrain;
  /** The landing field, then the craft (rigid engine and pod, sleeping on). */
  setup: CommandBatch;
  staging: Staging;
}

/** The two-stage rocket standing on the landing field, with its staging list. */
export function prepareTwoStage(impulse = TWO_STAGE_IMPULSE, list: StagingList = TWO_STAGE_LIST): TwoStage {
  const craft = assemble(twoStageAssembly(impulse));
  const field = landingField();
  const setup = new CommandBatch();
  compileTerrain(setup, field);
  compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: false, wheelContact: false });
  setup.setSleeping(true);
  return { craft, field, setup, staging: new Staging(craft, list) };
}
