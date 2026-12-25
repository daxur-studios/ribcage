// The tools a game adds while the world runs: a cable that tows, winches, goes slack and snaps, a charge
// that cuts what it touches and throws the rest, and solid things that hold a river back.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Cable } from '../src/cable.ts';
import { Charge } from '../src/charge.ts';
import { append, counts } from '../src/collision-scenes.ts';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN, Core } from '../src/core.ts';
import { FLOW_CELLS as N, FLOW_HZ, FlowObstacles, FlowWater } from '../src/flow-water.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const flowModule = new WebAssembly.Module(readFileSync(new URL('../pkg/flow_water.wasm', import.meta.url)));

/** Gravity on, no ground: node 0 is pinned 10 m up, and the rest are loose weights given as [x, y, kg]. */
function weights(...loose: (readonly [number, number, number])[]): World {
  const world = new World(core);
  const batch = new CommandBatch();
  batch.addNode(0, 10, 0, 0, 0.1);
  for (const [x, y, kg] of loose) batch.addNode(x, y, 0, 1 / kg, 0.1);
  batch.setAir(0, 0, [0, 0, 0], 340);
  assert.equal(world.apply(batch).rejected, 0);
  return world;
}
const run = (world: World, seconds: number): void => {
  for (let i = 0; i < seconds * 60; i++) world.step();
};
const height = (world: World, node: number): number => world.positions()[node * 3 + 1]!;

test('a cable holds a weight, and its pull is the weight', () => {
  const world = weights([0, 6, 100]);
  const cable = new Cable(world, 0, [1], { strengthN: 5000 });
  run(world, 5);
  const { tensionN, load, lengthM } = cable.state()!;
  assert.ok(Math.abs(tensionN - 981) < 20, `pull ${tensionN}`);
  assert.ok(Math.abs(load - 981 / 5000) < 0.01, `load ${load}`);
  assert.ok(Math.abs(lengthM - 4) < 1e-9);
  assert.ok(height(world, 1) > 5.9);
  world.free();
});

test('a slack cable pulls on nothing until it is taut', () => {
  const world = weights([0, 6, 100]);
  const cable = new Cable(world, 0, [1], { strengthN: 20000, slackM: 1 });
  run(world, 0.2);
  assert.equal(cable.state()!.tensionN, 0);
  run(world, 5);
  assert.ok(Math.abs(height(world, 1) - 5) < 0.1, `hangs a metre lower: ${height(world, 1)}`);
  world.free();
});

test('a winch lifts a weight, and pays out again', () => {
  const world = weights([0, 6, 100]);
  const cable = new Cable(world, 0, [1], { strengthN: 5000 });
  for (let i = 0; i < 120; i++) {
    cable.reel(1 / 60);
    world.step();
  }
  run(world, 2);
  assert.ok(Math.abs(height(world, 1) - 8) < 0.1, `up at ${height(world, 1)}`);
  for (let i = 0; i < 60; i++) {
    cable.reel(-1 / 60);
    world.step();
  }
  run(world, 2);
  assert.ok(Math.abs(height(world, 1) - 7) < 0.1, `down at ${height(world, 1)}`);
  assert.equal(world.beamCount, 1, 'reeling keeps using the one beam');
  world.free();
});

test('too heavy a weight snaps it, and letting go drops one', () => {
  const heavy = weights([0, 6, 100]);
  const snaps = new Cable(heavy, 0, [1], { strengthN: 500 });
  run(heavy, 1);
  assert.equal(snaps.state(), null);
  assert.ok(height(heavy, 1) < 5);
  snaps.reel(1); // A winch may not have noticed yet.
  snaps.release();
  heavy.free();

  const light = weights([0, 6, 10]);
  const cable = new Cable(light, 0, [1], { strengthN: 5000 });
  run(light, 1);
  cable.release();
  assert.equal(cable.state(), null);
  run(light, 1);
  assert.ok(height(light, 1) < 2);
  light.free();
});

test('strands share the pull, and one can snap before the other', () => {
  const world = weights([0, 6, 100], [0.5, 6, 100]);
  const cable = new Cable(world, 0, [1, 2], { strengthN: 5000 });
  run(world, 5);
  assert.ok(Math.abs(cable.state()!.tensionN - 1962) < 60, `pull ${cable.state()!.tensionN}`);
  const cut = new CommandBatch();
  cut.breakBeam(0);
  world.apply(cut);
  run(world, 0.1);
  assert.deepEqual(cable.to, [2]);
  world.free();
  const other = weights([0, 6, 1]);
  assert.throws(() => new Cable(other, 0, [0], { strengthN: 1 }), RangeError);
  assert.throws(() => new Cable(other, 0, [1], { strengthN: 0 }), RangeError);
  other.free();
});

test('a charge waits for its fuse, cuts what it touches and throws what is near', () => {
  const world = weights([0, 9, 5], [30, 10, 5], [30, 9, 5]);
  const beams = new CommandBatch();
  const spec = { rest: 1, compliance: 1e-6, damping: 0, yieldStrain: 1, breakStrain: 2 };
  beams.addBeam(0, 1, spec);
  beams.addBeam(2, 3, spec);
  world.apply(beams);
  const charge = new Charge({ node: 0, offset: [0.2, -0.5, 0] }, { yieldKg: 1, fuseS: 0.5, reachM: 10 });
  let at: number[] | null = null;
  let steps = 0;
  while (!at) {
    const batch = new CommandBatch();
    at = charge.tick(batch, world);
    if (batch.count) assert.equal(world.apply(batch).rejected, 0);
    world.step();
    assert.ok(++steps < 100);
  }
  assert.equal(steps, 31, 'half a second, then the blast');
  assert.deepEqual(at.map((v) => +v.toFixed(3)), [0.2, 9.5, 0]);
  const { flags } = world.snapshot().beams;
  assert.ok(flags[0]! & BEAM_BROKEN, 'the near beam is cut');
  assert.ok(!(flags[1]! & BEAM_BROKEN), 'the far one is whole');
  run(world, 0.5);
  assert.ok(world.positions()[3]! < -0.2, 'the loose end is thrown clear');
  assert.equal(charge.tick(new CommandBatch(), world), null, 'it goes off once');
  world.free();
});

test('a charge can be told what not to cut, and set off by hand', () => {
  const world = weights([1, 10, 5]);
  const beam = new CommandBatch();
  beam.addBeam(0, 1, { rest: 1, compliance: 1e-6, damping: 0, yieldStrain: 1, breakStrain: 2 });
  world.apply(beam);
  const charge = new Charge({ at: [0.5, 10, 0] }, { yieldKg: 1, cuts: () => false });
  const batch = new CommandBatch();
  assert.equal(charge.tick(batch, world), null);
  assert.equal(charge.fuseS, Infinity);
  charge.detonate();
  assert.ok(charge.tick(batch, world));
  assert.equal(batch.count, 1, 'only the blast');
  world.free();
});

test('ropes, blast widths and wheels keep their own beams and nodes when crafts are put together', () => {
  const craft = (): Uint8Array => {
    const b = new CommandBatch();
    b.addNode(0, 5, 0, 1, 0.1);
    b.addNode(1, 5, 0, 1, 0.1);
    b.addBeam(0, 1, { rest: 1, compliance: 1e-6, damping: 0, yieldStrain: 1, breakStrain: 2 });
    b.setBeamRope(0, true);
    b.setBeamBlastWidth(0, 0.2);
    b.addWheel(0, 1, 0.5);
    return b.bytes;
  };
  const records: Uint8Array[] = [];
  const n = counts();
  append(records, craft(), n, 'first');
  append(records, craft(), n, 'second');
  const second = records.slice(records.length / 2).map((r) => new DataView(r.buffer, r.byteOffset, r.byteLength));
  const [rope, width, wheel] = second.slice(-3);
  assert.equal(rope!.getUint32(4, true), 1);
  assert.equal(width!.getUint32(4, true), 1);
  assert.deepEqual([wheel!.getUint32(4, true), wheel!.getUint32(8, true)], [2, 3]);
});

/** A channel 8 m wide falling along +x into a sea. */
function river(): FlowWater {
  const bed = Float32Array.from({ length: N * N }, (_, i) => 3 - 0.03 * (i % N) + (Math.abs(Math.floor(i / N) + 0.5 - N / 2) > 4 ? 3 : 0));
  const water = new FlowWater(flowModule, bed, { seaLevel: 0 });
  water.addSource([-2, -1, 0, 1].map((k) => 2 + (N / 2 + k) * N), 8);
  return water;
}

test('rocks across a river hold it back, and it runs again when they go', () => {
  const water = river();
  const dams = new FlowObstacles(water);
  const ground = water.bed.slice();
  const rocks = [-3, -1, 1, 3].map((dz) => ({ x: 50, z: N / 2 + dz, radius: 1.5, top: 3.5 }));
  const flow = (rows: typeof rocks, seconds: number): void => {
    for (let i = 0; i < seconds * FLOW_HZ; i++) {
      dams.update(rows);
      water.tick();
    }
  };
  const depth = (x: number): number => water.sample(x, N / 2 + 0.5).depth;
  flow([], 60);
  const open = depth(60);
  assert.ok(open > 0.1, `runs before: ${open}`);
  flow(rocks, 40);
  assert.ok(depth(60) < open / 2, `held back: ${depth(60)} of ${open}`);
  assert.ok(depth(44) > 1, `backs up: ${depth(44)}`);
  flow([], 40);
  assert.ok(depth(60) > open * 0.8, `runs again: ${depth(60)} of ${open}`);
  assert.deepEqual(water.bed, ground, 'the bed is as it was');
  assert.ok(Math.abs(water.volume() - water.supplied - water.fromSea) < 0.5, 'no water made or lost');
});

test('a thing in the water raises the bed gradually, and only as far as its top', () => {
  const water = river();
  const dams = new FlowObstacles(water, 1);
  const cell = 50 + (N / 2) * N;
  const before = water.bed[cell]!;
  const rock = [{ x: 50.5, z: N / 2 + 0.5, radius: 0.6, top: before + 0.5 }];
  dams.update(rock, 0.1);
  assert.ok(Math.abs(water.bed[cell]! - before - 0.1) < 1e-5);
  for (let i = 0; i < 20; i++) dams.update(rock, 0.1);
  assert.ok(Math.abs(water.bed[cell]! - before - 0.5) < 1e-5);
  dams.update([{ ...rock[0]!, x: -40 }, { ...rock[0]!, z: N + 40 }], 10);
  assert.equal(water.bed[cell], before);
});
