// Plan 031, phase 31.1: solids through the host API. A batch makes a crate, a rock and a static
// slab in WebAssembly, the crate falls, and a recorded run replays to the same hash.
// core/tests/solid.rs checks masses, momentum, parts with nodes, saves and every refusal natively.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, REJECTED, type SolidShape } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { Recorder, replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

test('31.1: solids are made, fall, replay and go', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const w = new World(core);
  const rec = new Recorder(w);
  const rock: SolidShape = { kind: 'hull', at: [5, 20, 0], mass: 50, points: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.6, 0.6, 0.6]] };
  const batch = new CommandBatch();
  const crate = batch.addSolid([{ kind: 'box', half: [0.5, 0.5, 0.5], at: [0, 20, 0], density: 200 }], { spin: [1, 2, 3] });
  const stone = batch.addSolid([rock, { kind: 'sphere', radius: 0.2, at: [5, 21, 0], density: 100 }]);
  const slab = batch.addSolid([{ kind: 'capsule', radius: 1, halfLength: 3, at: [0, 0, 0], rot: [1, 0, 0, 1] }], { fixed: true });
  const made = rec.setup(batch);
  assert.equal(made.rejected, 0);
  assert.deepEqual([crate, stone, slab].map((i) => made.results[i]), [0, 1, 2]);
  const before = w.stateHash;
  for (let i = 0; i < 60; i++) rec.step();
  assert.notEqual(w.stateHash, before);
  const cut = new CommandBatch();
  cut.addShapes(0, [{ kind: 'sphere', radius: 0.1, at: [0, 15, 0], mass: 1 }]);
  cut.removeShapes(1);
  assert.ok(w.bodies().centre[1]! < 20, 'the crate fell');
  rec.step(cut);
  for (let i = 0; i < 60; i++) rec.step();
  const result = replayRecording(() => new World(core), rec.finish());
  assert.equal(result.mismatch, null);
  const again = new CommandBatch();
  again.removeShapes(1);
  assert.deepEqual([...w.apply(again).results], [REJECTED], 'already gone');
  w.free();
});

test('31.1: a shape with no weight, two weights or too few points is refused by the host', () => {
  const b = new CommandBatch();
  assert.throws(() => b.addSolid([{ kind: 'sphere', radius: 1, at: [0, 0, 0] }]), /density or a mass/);
  assert.throws(() => b.addSolid([{ kind: 'sphere', radius: 1, at: [0, 0, 0], mass: 1, density: 1 }]), /density or a mass/);
  assert.throws(() => b.addSolid([{ kind: 'hull', points: [[0, 0, 0]], at: [0, 0, 0], mass: 1 }]), /4 to 64/);
  assert.equal(b.count, 0);
});
