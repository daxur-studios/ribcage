/**
 * Plan 009, phase 9.6: splash and dust triggers as pure functions of the frame input. The hopper's pod
 * enters the sea at about 68 m/s, the rover drives over sand and mud with only half the field soft, rock
 * fires no dust, a resting raft fires no splash. Triggers are a function of the frame inputs alone, so
 * they are equal on a second run, and the frames themselves are equal on 1 and 8 threads (the core's
 * thread proofs, plan 008) because the positions are.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { STEP_SECONDS as CORE_STEP_SECONDS } from '../src/design.ts';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { readFrameInput } from '../src/effect-feed.ts';
import { frameInput, groundHeight, SPLASH_SPEED, surfaceHeight, TriggerTracker, triggersBetween, wakeLine, type FrameInput, type Trigger } from '../src/effects/index.ts';
import { GROUNDS, placeGround, roverField, ROVER_CAP, ROVER_PARAMS, ROVER_ROTOR, ROVER_SETTLE_STEPS, type Ground } from '../src/ground-scenes.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { loadCraft } from '../src/parts/craft-file.ts';
import { compileRover, driveRover, rover } from '../src/parts/rover.ts';
import { addSea, atSurface, podCraft, SEA, seaWater, SPLASH_HEIGHT } from '../src/water-scenes.ts';
import { STEP_SECONDS } from '../src/effects/triggers.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const RAFT = readFileSync(new URL('./fixtures/raft.craft.json', import.meta.url), 'utf8');
const core = async (): Promise<Core> => Core.load(new Uint8Array(readFileSync(WASM_PATH)));

/** Frames of a craft in the sea: the feed's own read after every step. */
function seaRun(c: Core, craftText: string, steps: number, tracker?: TriggerTracker): { frames: FrameInput[]; hash: bigint } {
  const craft = loadCraft(atSurface(c, craftText, SEA)).craft;
  const setup = new CommandBatch();
  compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: true });
  setup.setSleeping(true);
  addSea(setup, SEA);
  const world = new World(c);
  try {
    assert.equal(world.apply(setup).rejected, 0);
    const water = seaWater(SEA);
    const frames: FrameInput[] = [readFrameInput(world, { water })];
    for (let s = 0; s < steps; s++) {
      world.step();
      const f = readFrameInput(world, { water });
      frames.push(f);
      tracker?.update(f);
    }
    return { frames, hash: world.stateHash };
  } finally {
    world.free();
  }
}

const key = (t: readonly Trigger[]): string => JSON.stringify(t);

test('the pod entering the sea at 68 m/s splashes at the entry point within a step of the crossing', async () => {
  const c = await core();
  const run = (): { tr: TriggerTracker; frames: FrameInput[]; hash: bigint } => {
    const tr = new TriggerTracker();
    return { tr, ...seaRun(c, podCraft(HOPPER, SPLASH_HEIGHT), 900, tr) };
  };
  const a = run();
  const b = run();
  assert.equal(key(a.tr.log), key(b.tr.log), 'the same twice');
  assert.equal(a.hash, b.hash);
  const ins = a.tr.log.filter((t) => t.kind === 'splash-in');
  assert.ok(ins.length > 0, 'a splash fired');
  // Independent scan: the first step any node is at or under the surface of its own step, from the frames alone.
  let crossing = -1;
  const n = a.frames[0]!.positions.length / 3;
  scan: for (let s = 1; s < a.frames.length; s++) {
    const f = a.frames[s]!;
    for (let i = 0; i < n; i++) {
      if (f.positions[3 * i + 1]! <= surfaceHeight(f, f.positions[3 * i]!, f.positions[3 * i + 2]!)) {
        crossing = f.step;
        break scan;
      }
    }
  }
  assert.ok(crossing > 0, 'the pod reaches the water');
  const first = ins[0]!;
  assert.ok(Math.abs(first.step - crossing) <= 1, `splash at step ${first.step}, crossing at ${crossing}`);
  assert.ok(first.speed > 55 && first.speed < 80, `at ${first.speed.toFixed(1)} m/s`);
  console.log(`# pod splash: step ${first.step}, ${first.speed.toFixed(1)} m/s, at (${first.x.toFixed(2)}, ${first.y.toFixed(2)}, ${first.z.toFixed(2)})`);
  // The entry point lies on the surface, under the node that crossed.
  const f = a.frames[first.step]!;
  assert.ok(Math.abs(first.y - surfaceHeight(f, first.x, first.z)) < 0.5);
  assert.ok(Math.abs(first.x - f.positions[3 * first.node]!) < 2 && Math.abs(first.z - f.positions[3 * first.node + 2]!) < 2);
  assert.equal(a.tr.debug().wakeLines.length % 6, 0);
});

test('a resting raft fires no splash', async () => {
  const c = await core();
  const tr = new TriggerTracker();
  const r = seaRun(c, RAFT, 900, tr);
  const late = r.frames.slice(300);
  for (let i = 1; i < late.length; i++) assert.deepEqual(triggersBetween(late[i - 1]!, late[i]!), []);
  assert.deepEqual(tr.log.filter((t) => t.step > 300), []);
  assert.ok(SPLASH_SPEED > 0);
  // The wake line is data for the debug view: every point is at the surface.
  for (const w of wakeLine(late[0]!, late[1]!)) assert.ok(Math.abs(w.y - surfaceHeight(late[1]!, w.x, w.z)) < 1e-9);
});

/** The rover on `ground` with the half of the field at x >= SOFT_X soft; returns the trigger log. */
const SOFT_X = -5;
async function roverRun(ground: Ground): Promise<Trigger[]> {
  const c = await core();
  const field = roverField();
  const r = rover(ROVER_PARAMS);
  const world = new World(c);
  try {
    const setup = new CommandBatch();
    placeGround(setup, field, ground);
    compileRover(setup, r);
    assert.equal(world.apply(setup).rejected, 0);
    const extras = ground.material ? { soft: (x: number): boolean => x >= SOFT_X } : {};
    const tr = new TriggerTracker({ groups: r.wheels.map((w) => ({ nodes: w.nodes })) });
    for (let s = 0; s < ROVER_SETTLE_STEPS + 700; s++) {
      const cmds = new CommandBatch();
      if (s === ROVER_SETTLE_STEPS) driveRover(cmds, r, ROVER_ROTOR, ROVER_CAP);
      world.apply(cmds);
      world.step();
      tr.update(readFrameInput(world, extras));
    }
    return tr.log;
  } finally {
    world.free();
  }
}

test('the rover fires dust only on soft ground, and rock fires none', async () => {
  const ground = (n: string): Ground => GROUNDS.find((g) => g.name === n)!;
  for (const name of ['sand', 'mud']) {
    const a = await roverRun(ground(name));
    const dust = a.filter((t) => t.kind === 'dust');
    assert.ok(dust.length > 50, `${name}: ${dust.length} dust triggers`);
    assert.ok(dust.every((t) => t.x >= SOFT_X), `${name}: every dust trigger is on soft ground`);
    assert.ok(dust.every((t) => t.y < 0.2), `${name}: at the ground`);
    assert.equal(key(a), key(await roverRun(ground(name))), `${name}: the same twice`);
  }
  const rock = await roverRun(ground('rock'));
  assert.equal(rock.length, 0, 'rock: no dust, no impact');
});

test('a hand-made frame pair: a fast arrival on soft ground fires, on rock does not', () => {
  const n = 128;
  const deform = { x0: 0, z0: 0, cell: 0.25, heights: new Float64Array(n * n) };
  const mk = (step: number, y: number, soft?: (x: number, z: number) => boolean): FrameInput =>
    frameInput(step, new Float64Array([10, y, 10]), [], {} as never, {} as never, undefined, { deform, ...(soft ? { soft } : {}) });
  const fall = (soft?: (x: number, z: number) => boolean): Trigger[] => triggersBetween(mk(1, 1.0, soft), mk(2, 0.1, soft));
  assert.equal(fall(() => true).filter((t) => t.kind === 'ground-impact').length, 1);
  assert.equal(fall().length, 0);
  assert.ok(Number.isNaN(groundHeight(mk(1, 1), -5, 5)));
});

test('the step length is the core step length', () => {
  assert.equal(STEP_SECONDS, CORE_STEP_SECONDS);
});
