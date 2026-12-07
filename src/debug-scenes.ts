/**
 * Purpose: plan 026, phase 26.4. The scenes of the "Debug view" page, with no page code in them: the hopper landing, two craft
 * colliding head-on, the rover on soft ground, a raft, the parked Tiny planet craft and (when its recording is here) the
 * 16-craft scene of the timing study. Each is an existing recording or scene builder, stepped one step at a time.
 * Value: the page and its Node test run this same code, so the hash the page ends on is the one Node gets for the same scene,
 * whatever the debug view drew in between. Nothing here adds physics; the debug view only reads.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { GROUNDS, placeGround, roverField, ROVER_CAP, ROVER_PARAMS, ROVER_ROTOR, ROVER_SETTLE_STEPS } from './ground-scenes.ts';
import { compileRover, driveRover, rover } from './parts/rover.ts';
import { PARKED_SETTLE, readTape, Tour, type TapeInfo } from './planet-tour.ts';
import { decodeRecording, Player } from './recording.ts';
import type { Terrain } from './terrain.ts';
import { World } from './world.ts';

export interface DebugSceneInfo {
  id: string;
  label: string;
  caption: string;
  /** The files the scene reads (names as `read` is asked for them). */
  files: string[];
  /** Steps the scene runs for (a recording's own length, or the page's choice for a built scene). */
  steps: number;
  /** True for a scene whose input is not committed (it is offered only when the file is here). */
  local?: boolean;
}

/** Steps of the rover scene after the settle: a short drive, enough to cut a rut. */
export const ROVER_DEBUG_DRIVE = 600;

export const DEBUG_SCENES: readonly DebugSceneInfo[] = [
  { id: 'hopper', label: 'Hopper landing', caption: 'A hopper comes down hard on its legs.', files: ['hard-landing-rigid.rcrd'], steps: 0 },
  { id: 'headon', label: 'Two craft colliding', caption: 'Two craft meet head-on and crush each other.', files: ['collide-head-on.rcrd'], steps: 0 },
  { id: 'rover', label: 'Rover on soft ground', caption: 'A rover drives on sand and cuts ruts.', files: [], steps: ROVER_SETTLE_STEPS + ROVER_DEBUG_DRIVE },
  { id: 'raft', label: 'Raft', caption: 'A raft floats on a wavy sea.', files: ['raft-breach.rcrd'], steps: 0 },
  { id: 'planet', label: 'Parked planet craft', caption: 'Six craft rest on a tiny planet and park.', files: ['planet-parked.rcrd'], steps: 0 },
  { id: 'b3', label: 'Sixteen craft (local)', caption: 'Sixteen craft in one world, the busiest scene.', files: ['debug-b3.rcrd'], steps: 0, local: true },
];

export type DebugFiles = Readonly<Record<string, Uint8Array>>;

export interface DebugRun {
  readonly id: string;
  readonly world: World;
  /** Steps the scene has in all. */
  readonly steps: number;
  /** Steps taken. */
  readonly step: number;
  readonly done: boolean;
  /** The rover scene's field, for drawing. */
  readonly field?: Terrain;
  /** The planet scene's facts, for drawing. */
  readonly planet?: TapeInfo;
  advance(): void;
  free(): void;
}

function player(core: Core, id: string, bytes: Uint8Array): DebugRun {
  const rec = decodeRecording(bytes);
  const world = new World(core);
  const p = new Player(world, rec);
  p.start();
  return {
    id,
    world,
    steps: rec.steps,
    get step() {
      return p.step;
    },
    get done() {
      return p.done;
    },
    advance: () => {
      p.advance();
    },
    free: () => world.free(),
  };
}

/** Opens scene `id` on a fresh world of `core`. `files` holds the bytes of each file the scene lists (planet tapes already un-gzipped). */
export function openDebugScene(core: Core, id: string, files: DebugFiles): DebugRun {
  const need = (name: string): Uint8Array => {
    const b = files[name];
    if (b === undefined) throw new Error(`the scene "${id}" needs ${name}`);
    return b;
  };
  switch (id) {
    case 'hopper':
      return player(core, id, need('hard-landing-rigid.rcrd'));
    case 'headon':
      return player(core, id, need('collide-head-on.rcrd'));
    case 'raft':
      return player(core, id, need('raft-breach.rcrd'));
    case 'b3':
      return player(core, id, need('debug-b3.rcrd'));
    case 'planet': {
      const tape = readTape(need('planet-parked.rcrd'));
      const tour = new Tour(core, tape, 'parked');
      return {
        id,
        world: tour.world,
        steps: PARKED_SETTLE,
        get step() {
          return tour.step;
        },
        get done() {
          return !tour.busy;
        },
        planet: tape.info,
        advance: () => {
          tour.advance();
        },
        free: () => tour.free(),
      };
    }
    case 'rover': {
      const field = roverField();
      const r = rover(ROVER_PARAMS);
      const world = new World(core);
      const setup = new CommandBatch();
      placeGround(setup, field, GROUNDS[1]!);
      compileRover(setup, r);
      if (world.apply(setup).rejected !== 0) throw new Error('the rover setup was rejected');
      const total = ROVER_SETTLE_STEPS + ROVER_DEBUG_DRIVE;
      let at = 0;
      return {
        id,
        world,
        steps: total,
        field,
        get step() {
          return at;
        },
        get done() {
          return at >= total;
        },
        advance: () => {
          if (at >= total) return;
          const cmds = new CommandBatch();
          if (at === ROVER_SETTLE_STEPS) driveRover(cmds, r, ROVER_ROTOR, ROVER_CAP);
          world.apply(cmds);
          world.step();
          at++;
        },
        free: () => world.free(),
      };
    }
    default:
      throw new Error(`unknown debug scene "${id}"`);
  }
}
