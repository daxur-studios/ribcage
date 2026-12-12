/**
 * Purpose: the rover-into-a-wall scene of plan 028, phase 28.6: the rover of the ground scenes with a
 * robot seated on its roof corner, driven by its own wheels at a 2 m wall of terrain. The whole
 * scene is one batch of commands, so the native test (`core/tests/seat.rs`) can replay the same
 * bytes from `test/fixtures/seat-wall.cmds` (written by `scripts/seat-wall-fixture.mjs`).
 */

import { CommandBatch } from './commands.ts';
import { ROVER_CAP, ROVER_PARAMS } from './ground-scenes.ts';
import { compileRover, driveRover, rover, type Rover } from './parts/rover.ts';
import { addRobot } from './parts/robot.ts';
import type { Walker } from './parts/walker.ts';
import { compileTerrain, flatTerrain, type Terrain } from './terrain.ts';

/** Where the rover starts and where the wall's ramp ends (its foot is one cell nearer), m. */
export const SEAT_WALL_START_X = -20;
export const SEAT_WALL_X = 20;
const WALL_HEIGHT = 2;
/** The speed the wheels are set to, m/s, and the seat's ejection limit, m/s per step. */
export const SEAT_WALL_SPEED = 10;
export const SEAT_WALL_LIMIT = 3;

/** The ground with the wall in it, also for the page to draw. */
export function seatWallField(): Terrain {
  const field = flatTerrain(97, 17, SEAT_WALL_START_X - 4, -4, 0.5);
  for (let j = 0; j < field.nz; j++) {
    for (let i = 0; i < field.nx; i++) if (field.x0 + i * field.cell >= SEAT_WALL_X) field.heights[i + j * field.nx] = WALL_HEIGHT;
  }
  return field;
}

export function seatWallScene(batch: CommandBatch): { rover: Rover; robot: Walker } {
  compileTerrain(batch, seatWallField());
  const r = rover({ ...ROVER_PARAMS, x: SEAT_WALL_START_X, z: 0 });
  compileRover(batch, r);
  const first = { node: r.craft.nodes.length, segment: r.craft.segments.length, joint: r.wheels.length, character: 0 };
  const robot = addRobot(batch, first, { x: SEAT_WALL_START_X, y: 1.05, z: 0 });
  batch.seatCharacter(robot.character, r.seat.node, r.seat.ref0, r.seat.ref1, SEAT_WALL_LIMIT);
  driveRover(batch, r, SEAT_WALL_SPEED / r.rollingRadius, ROVER_CAP);
  return { rover: r, robot };
}
