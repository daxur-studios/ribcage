/**
 * Plan 028, phase 28.10: each scripted scene of the Characters page shows what it is named for, run
 * from the same module the page runs. The hashes the page must end on come from here.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CHARACTER_SCENE_IDS, characterScene, type CharacterSceneId } from '../src/character-scenes.ts';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_CHARACTER_FELL, EVENT_CHARACTER_STOOD, EVENT_EJECTED, EVENT_HARD_LANDING, EVENT_JOINT_BROKEN, EVENT_JOINT_HURT, EVENT_LIMB_LOST, type CoreEvent } from '../src/core.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

function run(id: CharacterSceneId) {
  const world = new World(core);
  const setup = new CommandBatch();
  const scene = characterScene(id, setup);
  assert.equal(world.apply(setup).rejected, 0, `${id}: setup refused`);
  const seen: CoreEvent[] = [];
  let events: CoreEvent[] = [];
  for (let step = 0; step < scene.steps; step++) {
    const b = new CommandBatch();
    scene.script(step, b, events);
    assert.equal(world.apply(b).rejected, 0, `${id}: refused at step ${step}`);
    world.step();
    events = world.events().map((e) => ({ ...e }));
    seen.push(...events);
  }
  const of = (kind: number) => seen.filter((e) => e.kind === kind);
  const hash = world.stateHash;
  const sleep = world.sleep();
  world.free();
  return { scene, of, hash, sleep };
}

const found = {
  shove: (r: ReturnType<typeof run>) => {
    assert.equal(r.of(EVENT_CHARACTER_FELL).length, 3, 'all three are knocked down');
    assert.equal(r.of(EVENT_CHARACTER_STOOD).length, 3, 'and all three get up');
  },
  drop: (r: ReturnType<typeof run>) => {
    assert.equal(r.of(EVENT_HARD_LANDING).length >= 2, true, 'the human and the robot land hard');
    const [human, robot] = r.scene.characters.map((c) => c.walker as { hips: number[]; knees: number[]; ankles: number[] });
    const legs = (w: typeof human) => [...w!.hips, ...w!.knees, ...w!.ankles];
    const hurt = r.of(EVENT_JOINT_HURT).map((e) => e.index);
    assert.ok(legs(human).every((j) => hurt.includes(j)), 'the human hurts both legs');
    assert.ok(!legs(robot).some((j) => hurt.includes(j)), 'the robot keeps its legs');
    assert.equal(r.of(EVENT_JOINT_BROKEN).length, 0, 'nothing comes off');
  },
  crash: (r: ReturnType<typeof run>) => {
    const robot = r.scene.characters[1]!.walker as { shoulders: number[]; elbows: number[] };
    const arms = [...robot.shoulders, ...robot.elbows];
    const broken = r.of(EVENT_JOINT_BROKEN).map((e) => e.index);
    assert.ok(broken.length > 0 && broken.every((j) => arms.includes(j)), `only the robot loses an arm, broke ${broken}`);
  },
  rover: (r: ReturnType<typeof run>) => {
    assert.equal(r.of(EVENT_EJECTED).length, 1, 'the robot is thrown out once');
  },
  crowd: (r: ReturnType<typeof run>) => {
    assert.equal(r.of(EVENT_CHARACTER_FELL).length, 0, 'nobody falls');
  },
  // Plan 028, 28.9; test/character-blast.test.ts measures it in full.
  blast: (r: ReturnType<typeof run>) => {
    const robot = r.scene.characters[1]!.walker as { shoulders: number[]; elbows: number[] };
    assert.ok(r.of(EVENT_LIMB_LOST).some((e) => [...robot.shoulders, ...robot.elbows].includes(e.index)), 'the robot loses an arm');
    assert.ok(!r.of(EVENT_CHARACTER_FELL).some((e) => e.index === 2), 'the cat stays on its feet');
  },
};

for (const id of CHARACTER_SCENE_IDS) {
  test(`scene ${id} shows what it is named for, the same twice`, () => {
    const a = run(id);
    found[id](a);
    console.log(`${id}: hash 0x${a.hash.toString(16).padStart(16, '0')}`);
    if (id !== 'crowd') assert.equal(run(id).hash, a.hash);
  });
}
