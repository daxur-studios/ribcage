/**
 * Purpose: the scripted scenes of the Characters page (plan 028, phase 28.10): shove, drop, crash,
 * rover, crowd and blast (phase 28.9). A scene builds its world in one batch and then adds commands by step number and
 * by the events of the step before, so the page and Node run the same bytes and end on one hash.
 * Value: what a person watches on the page is what the tests measure.
 */

import { CommandBatch, SEG_NEVER_LIVE } from './commands.ts';
import { EVENT_EJECTED, type CoreEvent } from './core.ts';
import { crowdScene, type CrowdKind } from './crowd-scenes.ts';
import { addCat, type Cat } from './parts/cat.ts';
import { addDamage, HUMAN_DAMAGE, ROBOT_DAMAGE } from './parts/damage.ts';
import { addHuman } from './parts/human.ts';
import { addRobot } from './parts/robot.ts';
import { driveRover, type Rover } from './parts/rover.ts';
import type { Walker } from './parts/walker.ts';
import { ROVER_CAP } from './ground-scenes.ts';
import { seatWallField, seatWallScene } from './seat-scenes.ts';
import { flatTerrain, type Terrain } from './terrain.ts';

export const CHARACTER_SCENE_IDS = ['shove', 'drop', 'crash', 'rover', 'crowd', 'blast'] as const;
export type CharacterSceneId = (typeof CHARACTER_SCENE_IDS)[number];

export interface SceneCharacter {
  kind: CrowdKind;
  walker: Walker | Cat;
}

export interface CharacterScene {
  /** The step the scene ends on, where the page shows its hash. */
  steps: number;
  /** In character order, so an event's index picks one. */
  characters: SceneCharacter[];
  /** The ground to draw. */
  terrain: Terrain;
  /** Thrown blocks, each by its eight corner nodes (bit 0 x, bit 1 y, bit 2 z). */
  blocks: number[][];
  rover: Rover | null;
  /** Appends the commands for `step` (counted from 0) to `batch`; `events` are those of the step before. */
  script(step: number, batch: CommandBatch, events: readonly CoreEvent[]): void;
}

/** A nudge pushes the whole torso sideways; a knock turns it over (top one way, bottom the other). */
export function shoveTorso(batch: CommandBatch, torso: readonly number[], weight: number, knock: boolean): void {
  for (let k = 0; k < 8; k++) batch.addForce(torso[k]!, knock ? (k & 2 ? 1 : -1) * 1500 * weight : 35 * weight, 0, 0);
}

/** Force scale of each kind, as a share of the human's torso mass. */
export const KIND_WEIGHT: Record<CrowdKind, number> = { human: 1, robot: 90 / 46, cat: 0.2 };

/** A block's speed when it has been pushed up to it, m/s, and the steps that takes. */
const BLOCK_SPEED = 15;
const BLOCK_PUSH_STEPS = 10;
const BLOCK_THROWN_AT = 120;

/**
 * The blast scene (phase 28.9): a 300 kg charge buried 1 m under the middle of a triangle, the human
 * 3 m one way, the robot 3 m the other and the cat 3 m to the side. Buried, so its push has an upward
 * part that throws the cat high enough to turn and land on its paws; all three stand in the law's
 * near field (scaled distance under 0.96), where a body's share is its area alone.
 */
export const BLAST_SCENE = { yieldKg: 300, depth: 1, distance: 3, step: 60 } as const;

const flatGround = (batch: CommandBatch): Terrain => {
  batch.setTerrain(2, 2, -200, -200, 400, 0.8);
  return flatTerrain(101, 101, -50, -50, 1);
};

/** The human, the robot and the cat in a row, at the given heights. */
function trio(batch: CommandBatch, heights: readonly [number, number, number]) {
  const human = addHuman(batch, { node: 0, segment: 0, joint: 0, character: 0 }, { x: -1.2, y: heights[0], z: 0 });
  const robot = addRobot(batch, { node: human.nodeCount, segment: human.segmentCount, joint: human.jointCount, character: 1 }, { x: 1.2, y: heights[1], z: 0 });
  const next = { node: human.nodeCount + robot.nodeCount, segment: human.segmentCount + robot.segmentCount, joint: human.jointCount + robot.jointCount, character: 2 };
  const cat = addCat(batch, next, { x: -2.4, y: heights[2], z: 0 });
  const characters: SceneCharacter[] = [{ kind: 'human', walker: human }, { kind: 'robot', walker: robot }, { kind: 'cat', walker: cat }];
  return { human, robot, cat, characters };
}

export function characterScene(id: CharacterSceneId, batch: CommandBatch): CharacterScene {
  const none = { blocks: [] as number[][], rover: null };
  if (id === 'shove') {
    const terrain = flatGround(batch);
    const { characters } = trio(batch, [0, 0, 0]);
    return {
      ...none, steps: 720, characters, terrain,
      // A nudge they stand through, then a knock that puts them down; they get up by themselves.
      script(step, b) {
        const nudge = step >= 90 && step < 102;
        if (!nudge && !(step >= 270 && step < 310)) return;
        for (const c of characters) shoveTorso(b, c.walker.torso, KIND_WEIGHT[c.kind], !nudge);
      },
    };
  }
  if (id === 'drop') {
    const terrain = flatGround(batch);
    const { human, robot, characters } = trio(batch, [3, 3, 8]);
    addDamage(batch, human, HUMAN_DAMAGE);
    addDamage(batch, robot, ROBOT_DAMAGE);
    return { ...none, steps: 600, characters, terrain, script() {} };
  }
  if (id === 'crash') {
    const terrain = flatGround(batch);
    const human = addHuman(batch, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: 0, z: -2 });
    const robot = addRobot(batch, { node: human.nodeCount, segment: human.segmentCount, joint: human.jointCount, character: 1 }, { x: 0, y: 0, z: 2 });
    addDamage(batch, human, HUMAN_DAMAGE);
    addDamage(batch, robot, ROBOT_DAMAGE);
    // A 200 kg block, a 0.4 m cube, for each. Its box is what hits: between bare corner nodes an arm slips through.
    let node = human.nodeCount + robot.nodeCount;
    let segment = human.segmentCount + robot.segmentCount;
    const blocks = [-2, 2].map((z) => {
      batch.addSegment(0xffffffff, SEG_NEVER_LIVE, 0.01, 1e-5);
      const corners: number[] = [];
      for (let k = 0; k < 8; k++) {
        batch.addNode(-2.6 + (k & 1 ? 0.2 : -0.2), 1.2 + (k & 2 ? 0.2 : -0.2), z + (k & 4 ? 0.2 : -0.2), 8 / 200, 0.08);
        batch.setNodeSegment(node, segment);
        corners.push(node++);
      }
      batch.addShapes(segment++, [{ kind: 'box', half: [0.2, 0.2, 0.2], at: [-2.6, 1.2, z] }]);
      return corners;
    });
    batch.setContact(0.9, 2);
    batch.allCollide('nodes', Array.from({ length: node }, () => true));
    const push = (BLOCK_SPEED * 60 * 25) / BLOCK_PUSH_STEPS;
    return {
      steps: 480, characters: [{ kind: 'human', walker: human }, { kind: 'robot', walker: robot }], terrain, blocks, rover: null,
      // The blocks are held up against gravity until they are thrown, then pushed up to speed.
      script(step, b) {
        const thrown = step >= BLOCK_THROWN_AT;
        const pushed = thrown && step < BLOCK_THROWN_AT + BLOCK_PUSH_STEPS;
        if (thrown && !pushed) return;
        for (const corners of blocks) for (const n of corners) b.addForce(n, pushed ? push : 0, pushed ? 0 : 25 * 9.81, 0);
      },
    };
  }
  if (id === 'blast') {
    const terrain = flatGround(batch);
    const d = BLAST_SCENE.distance;
    const human = addHuman(batch, { node: 0, segment: 0, joint: 0, character: 0 }, { x: -d, y: 0, z: 0 });
    const robot = addRobot(batch, { node: human.nodeCount, segment: human.segmentCount, joint: human.jointCount, character: 1 }, { x: d, y: 0, z: 0 });
    const next = { node: human.nodeCount + robot.nodeCount, segment: human.segmentCount + robot.segmentCount, joint: human.jointCount + robot.jointCount, character: 2 };
    const cat = addCat(batch, next, { x: 0, y: 0, z: d }, { blastBodySize: true });
    addDamage(batch, human, HUMAN_DAMAGE);
    addDamage(batch, robot, ROBOT_DAMAGE);
    return {
      ...none, steps: 600, terrain,
      characters: [{ kind: 'human', walker: human }, { kind: 'robot', walker: robot }, { kind: 'cat', walker: cat }],
      script(step, b) {
        if (step === BLAST_SCENE.step) b.blast(0, -BLAST_SCENE.depth, 0, BLAST_SCENE.yieldKg, 30);
      },
    };
  }
  if (id === 'rover') {
    const { rover, robot } = seatWallScene(batch);
    return {
      steps: 600, characters: [{ kind: 'robot', walker: robot }], terrain: seatWallField(), blocks: [], rover,
      // The driver is gone, so the throttle is let go; otherwise the wheels drive the rover on.
      script(_step, b, events) {
        if (events.some((e) => e.kind === EVENT_EJECTED)) driveRover(b, rover, 0, ROVER_CAP);
      },
    };
  }
  const members = crowdScene(batch, 50);
  return {
    ...none, steps: 600, terrain: flatTerrain(101, 101, -36, -44, 1),
    characters: members.map((m) => ({ kind: m.kind, walker: m.body })),
    // Stand, walk on for three seconds, stop and park.
    script(step, b) {
      if (step !== 180 && step !== 360) return;
      for (const m of members) b.setCharacterMove(m.character, 0, 0, 1, step === 180 ? 1.2 : 0);
    },
  };
}
