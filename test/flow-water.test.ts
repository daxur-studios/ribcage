// The packaged river: it runs downhill into a held sea, keeps its volume, and gives the same bits twice.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { FLOW_CELLS as N, FLOW_HZ, FlowWater, RUNNY_LAVA, THICK_LAVA } from '../src/flow-water.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../pkg/flow_water.wasm', import.meta.url)));

/** A straight channel falling along +x, from 6 m above the sea to 2 m below it. */
function channel(): Float32Array {
  const bed = new Float32Array(N * N);
  for (let i = 0; i < bed.length; i++) {
    const off = Math.abs(Math.floor(i / N) - N / 2 + 0.5);
    bed[i] = 6 - (8 * (i % N)) / (N - 1) + (off > 5 ? 3 : 0);
  }
  return bed;
}

function river(seconds: number, rate: number): FlowWater {
  const w = new FlowWater(module, channel(), { seaLevel: 0 });
  w.fill(0);
  w.addSource([-2, -1, 0, 1].map((k) => 2 + (N / 2 + k) * N), rate);
  for (let i = 0; i < seconds * FLOW_HZ; i++) w.tick();
  return w;
}

test('a still sea stays still', () => {
  const before = river(0, 0).volume();
  assert.ok(Math.abs(river(10, 0).volume() - before) < 0.01);
});

test('a river runs down its channel into the sea, with every cubic metre accounted for', () => {
  const start = river(0, 0).volume();
  const w = river(200, 20);
  assert.ok(Math.abs(w.volume() - start - w.supplied - w.fromSea) < 0.5);
  assert.ok(w.fromSea < -500, `the river reaches the sea: ${w.fromSea}`);
  const mid = w.sample(60.5, N / 2 + 0.5);
  assert.ok(mid.depth > 0.1 && mid.vx > 0.3, `flows at ${mid.vx} m/s, ${mid.depth} m deep`);
  assert.equal(w.sample(60.5, 10.5).depth, 0, 'the bank stays dry');
  assert.equal(w.sample(-1, 5).depth, 0);
});

test('lava runs slower than water, stops when its vent shuts, and keeps every cubic metre', () => {
  const pour = (lava?: typeof RUNNY_LAVA) => {
    const w = new FlowWater(module, channel(), lava ? { lava } : {});
    const vent = w.addSource([-2, -1, 0, 1].map((k) => 2 + (N / 2 + k) * N), 20);
    for (let i = 0; i < 20 * FLOW_HZ; i++) w.tick();
    return { w, vent };
  };
  /** The farthest column with 5 cm in it. */
  const front = (w: FlowWater) => Math.max(...Array.from(w.depth, (h, i) => (h > 0.05 ? i % N : 0)));
  const [water, runny, thick] = [pour(), pour(RUNNY_LAVA), pour(THICK_LAVA)];
  assert.ok(front(water.w) > front(runny.w) && front(runny.w) > front(thick.w), `${[water, runny, thick].map((p) => front(p.w))}`);
  assert.ok(Math.abs(runny.w.volume() - 400) < 0.5);
  runny.w.setSource(runny.vent, 0);
  for (let i = 0; i < 120 * FLOW_HZ; i++) runny.w.tick();
  assert.ok(Math.abs(runny.w.volume() - 400) < 0.5, `${runny.w.volume()}`);
  assert.ok(runny.w.depth.every((h) => h >= 0));
});

test('the same river gives the same bits', () => {
  assert.deepEqual(river(20, 12).depth, river(20, 12).depth);
});

test('the package entry exports the river and the craft composer', async () => {
  const entry = await import('../src/index.ts');
  assert.equal(entry.FlowWater, FlowWater);
  const [records, n] = [[] as Uint8Array[], entry.craftCounts()];
  const block = new entry.CommandBatch();
  block.addNode(0, 0, 0, 1, 0.1);
  block.addNode(1, 0, 0, 1, 0.1);
  entry.appendCraft(records, block.bytes, n, 'a');
  assert.deepEqual(entry.appendCraft(records, block.bytes, n, 'b'), { name: 'b', node0: 2, nodes: 2, beam0: 0, beams: 0 });
});

test('a craft added after another feels the same wind', async () => {
  const { appendCraft, assemble, CommandBatch, compileCraft, Core, craftCounts, truss, World } = await import('../src/index.ts');
  const core = await Core.load(readFileSync(new URL('../pkg/beam_core.wasm', import.meta.url)));
  const part = truss({ section: 'square', length: 3, width: 1, bays: 2, material: 'aluminium', memberArea: 1e-4, mass: 40 });
  const records: Uint8Array[] = [];
  const n = craftCounts();
  const spans = [0, 40].map((z) => {
    const b = new CommandBatch();
    compileCraft(b, assemble({ root: 'a', parts: [{ id: 'a', part }], joins: [], place: { x: 0, y: 100, z, yaw: 0 } }), { aero: 'world' });
    return appendCraft(records, b.bytes, n, `at ${z}`);
  });
  const world = new World(core);
  const air = new CommandBatch();
  air.setWeather({ east: 20, north: 0 });
  assert.equal(world.apply(air).rejected, 0);
  for (const r of records) assert.equal(world.apply(CommandBatch.fromBytes(r)).rejected, 0);
  const start = world.positions();
  for (let i = 0; i < 60; i++) world.step();
  const drift = spans.map(({ node0 }) => world.positions()[node0 * 3]! - start[node0 * 3]!);
  world.free();
  assert.ok(drift[0]! > 0.1, `the wind carries it ${drift[0]} m`);
  assert.ok(Math.abs(drift[0]! - drift[1]!) < 1e-6, `${drift}`);
});
