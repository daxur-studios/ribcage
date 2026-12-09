// Plan 024, phase 24.7: world save through the WebAssembly build. core/tests/world_save.rs proves
// the save natively on ten scenes; this checks the same holds through `World.save`/`World.load`
// and the page's simulation calls: a wreck saved partway through and loaded into a fresh world
// steps on to the unbroken run's hash at every step, and a save from another ABI or made mid-step
// is refused, leaving the world as it was.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { ABI_VERSION, Core } from '../src/core.ts';
import { decodeRecording, ListPlayer } from '../src/recording.ts';
import { SimHost } from '../src/sim-host.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

function scene(name: string): ListPlayer {
  return new ListPlayer(decodeRecording(new Uint8Array(readFileSync(new URL(`./fixtures/${name}.rcrd`, import.meta.url)))));
}

function apply(w: World, bytes: Uint8Array): void {
  if (bytes.byteLength > 0) w.apply(CommandBatch.fromBytes(bytes));
}

for (const name of ['weak-bridge', 'catch-ram-crush']) {
  test(`${name}: a world loaded partway through steps on to the unbroken hashes`, () => {
    const p = scene(name);
    const total = p.next(1e9);
    const at = Math.floor(total.length / 2);
    const a = new World(core);
    const b = new World(core);
    try {
      apply(a, p.setup);
      for (const l of total.slice(0, at)) {
        apply(a, l);
        a.step();
      }
      const saved = a.save();
      assert.equal(new TextDecoder().decode(saved.subarray(0, 4)), 'RCWS');
      b.load(saved);
      assert.equal(b.stateHash, a.stateHash);
      assert.equal(b.stepCount, a.stepCount);
      for (const [k, l] of total.slice(at).entries()) {
        apply(a, l);
        apply(b, l);
        a.step();
        b.step();
        assert.equal(b.stateHash, a.stateHash, `hash differs ${k + 1} steps after the load`);
      }
      assert.deepEqual(b.save(), a.save());
    } finally {
      a.free();
      b.free();
    }
  });
}

test('a save from another ABI is refused by name and leaves the world as it was', () => {
  const p = scene('weak-bridge');
  const w = new World(core);
  try {
    apply(w, p.setup);
    for (const l of p.next(20)) {
      apply(w, l);
      w.step();
    }
    const saved = w.save();
    const before = w.stateHash;
    const old = saved.slice();
    new DataView(old.buffer).setUint32(8, ABI_VERSION - 1, true);
    assert.throws(() => w.load(old), new RegExp(`ABI ${ABI_VERSION - 1}.*ABI ${ABI_VERSION}`));
    assert.throws(() => w.load(saved.subarray(0, saved.byteLength - 3)), /world save refused/);
    assert.equal(w.stateHash, before);
  } finally {
    w.free();
  }
});

test('no save between stepBegin and stepFinish', () => {
  const w = new World(core);
  try {
    core.stepBegin(w.host);
    assert.throws(() => w.save(), /middle of a step/);
    assert.throws(() => w.load(new Uint8Array(32)), /world save refused/);
    core.stepAbandon(w.host);
    assert.ok(w.save().byteLength > 20);
  } finally {
    w.free();
  }
});

test("the page's simulation saves and loads through its calls", async () => {
  const p = scene('catch-ram-crush');
  const lists = p.next(1e9);
  const one = new SimHost(core);
  const two = new SimHost(core);
  await one.call('apply', [p.setup]);
  await one.call('steps', [lists.slice(0, 60)]);
  const saved = (await one.call('saveWorld', [])) as Uint8Array;
  await two.call('loadWorld', [saved]);
  await one.call('steps', [lists.slice(60, 120)]);
  await two.call('steps', [lists.slice(60, 120)]);
  assert.equal(await two.call('read', ['stateHash']), await one.call('read', ['stateHash']));
});
