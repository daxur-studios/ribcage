import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, COMMAND_BYTES, NO_SEGMENT, planetPhysicsOrigin, REJECTED, type PlanetMesh } from '../src/commands.ts';
import { Core, NODE_PARKED } from '../src/core.ts';
import { World } from '../src/world.ts';
import { decodeRecording, encodeRecording, Recorder, replayRecording } from '../src/recording.ts';

const core = await Core.load(
  new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))),
);
const R = 6_371_000;

function pad(id = 2, revision = 1, h = 2): PlanetMesh {
  return {
    id,
    revision,
    material: 3,
    anchorM: [0, R, 0],
    positions: new Float32Array([-20, h, -20, 20, h, -20, 20, h, 20, -20, h, 20]),
    indices: new Uint32Array([0, 1, 2, 0, 3, 2]),
  };
}

function setup(): CommandBatch {
  const b = new CommandBatch();
  b.setPlanet({ centre: [0, -R, 0], radius: R, g0: 9.81 });
  b.setPlanetGround(0.8);
  b.setPlanetMesh(pad());
  for (let i = 0; i < 2; i++) {
    b.addNode(5 * i, 2.6, 0, 1, 0.1);
    b.addSegment(NO_SEGMENT, 0, 0, 0);
    b.setNodeSegment(i, i);
  }
  return b;
}

test('exact footprint, triangle normal, revision order, eviction and fallback', () => {
  const w = new World(core);
  try {
    assert.equal(w.apply(setup()).rejected, 0);
    const sample = (x = 0, z = 0) => core.groundSample(w.host, x, 2, z);
    assert.equal(sample().height, 2);
    assert.equal(sample(50).height, 0);
    for (const x of [-20, -10, 0, 10, 20]) {
      assert.equal(sample(x, x).offset, 2);
      assert.equal(sample(x, x).material, 3);
      assert.equal(sample(x, -x).normal[1], 1);
    }
    const b = new CommandBatch();
    b.setPlanetMesh(pad(1, 1, 3));
    assert.equal(w.apply(b).rejected, 0);
    assert.equal(sample().height, 3);
    b.clear();
    b.setPlanetMesh({ ...pad(2, 2), positions: [-20, 2, -20, 20, 6, -20, 20, 6, 20, -20, 2, 20] });
    assert.equal(w.apply(b).rejected, 0);
    assert.ok(Math.abs(sample().height - 4) < 1e-8);
    assert.ok(Math.abs(sample().normal[0] + 1 / Math.sqrt(101)) < 1e-12);
    const saved = w.save();
    w.load(saved);
    assert.deepEqual(w.save(), saved);
    assert.ok(Math.abs(sample().height - 4) < 1e-8);
    b.clear();
    b.removePlanetMesh(2, 1);
    assert.equal(w.apply(b).rejected, 1);
    assert.deepEqual(w.save(), saved);
    b.clear();
    b.removePlanetMesh(2, 2);
    assert.equal(w.apply(b).rejected, 0);
    assert.equal(sample().height, 3);
  } finally {
    w.free();
  }
});

test('invalid replacements and incomplete commands cannot partially change a world', () => {
  const w = new World(core);
  try {
    assert.equal(w.apply(setup()).rejected, 0);
    const saved = w.save();
    const valid = pad(2, 2);
    for (const mesh of [
      pad(),
      { ...valid, indices: [0, 1, 8] },
      { ...valid, indices: [0, 1, 1] },
      { ...valid, material: 8 },
      { ...valid, positions: [NaN, 0, 0, 1, 1, 1, 2, 3, 1] },
    ]) {
      const b = new CommandBatch();
      b.setPlanetMesh(mesh);
      assert.equal(w.apply(b).results[0], REJECTED);
      assert.deepEqual(w.save(), saved);
    }
    const b = new CommandBatch();
    b.setPlanetMesh(valid);
    assert.equal(w.apply(CommandBatch.fromBytes(b.bytes.slice(0, -COMMAND_BYTES))).results[0], REJECTED);
    assert.deepEqual(w.save(), saved);
    assert.throws(() => b.sendRebase([0, 0, 0], [2 ** 32]));
    assert.throws(() => b.setPlanetMesh({ ...valid, indices: [0, 1] }));
  } finally {
    w.free();
  }
});

test('atomic rebase rejects a bad shift or guard and includes unlisted pieces', () => {
  const w = new World(core);
  try {
    assert.equal(w.apply(setup()).rejected, 0);
    for (let i = 0; i < 55; i++) w.step();
    const saved = w.save();
    const before = Array.from(w.positions());
    assert.ok(Math.abs(before[1]! - 2.1) < 0.001);
    const shift = planetPhysicsOrigin([20001.25, 0, 0]);
    assert.deepEqual(shift, [20480, 0, 0]);
    for (const invalid of [true, false]) {
      const bad = new CommandBatch();
      bad.sendRebase(invalid ? [20001.25, 0, 0] : shift, invalid ? [0, 1] : [0, 99]);
      assert.equal(w.apply(bad).results[0], REJECTED);
      assert.deepEqual(w.save(), saved);
    }
    const b = new CommandBatch();
    b.sendRebase(shift, [0]);
    assert.equal(w.apply(b).rejected, 0);
    assert.equal(core.groundSample(w.host, shift[0], 0, 0).height, 2);
    for (let i = 0; i < 30; i++) w.step();
    w.positions().forEach((v, i) => assert.ok(Math.abs(v - before[i]! - shift[i % 3]!) < 1e-6));
    assert.equal(w.stateHash, 0x5e638977e2c3d3a9n, 'same hash as core/tests/planet_mesh.rs');
  } finally {
    w.free();
  }
});

test('a distant upload and frame shift leave parked craft alone, losing support wakes them', () => {
  const w = new World(core);
  try {
    const b = setup();
    b.setSleeping('park');
    assert.equal(w.apply(b).rejected, 0);
    for (let i = 0; i < 240; i++) w.step();
    const parked = () => w.snapshot().nodeFlags.every((f) => (f & NODE_PARKED) !== 0);
    assert.ok(parked());
    b.clear();
    b.setPlanetMesh({ ...pad(5), anchorM: [0, -R, 0] });
    b.sendRebase([1024, 0, 0]);
    assert.equal(w.apply(b).rejected, 0);
    w.step();
    assert.ok(parked());
    b.clear();
    b.removePlanetMesh(2, 1);
    assert.equal(w.apply(b).rejected, 0);
    w.step();
    assert.ok(!parked());
  } finally {
    w.free();
  }
});

test('packed centre moves once and unpacks at the translated location', () => {
  const w = new World(core);
  try {
    const b = setup();
    b.packVessel(0);
    assert.equal(w.apply(b).rejected, 0);
    const before = w.packed()[0]!.centre;
    b.clear();
    b.sendRebase([1024, 0, 0], [0, 0]);
    assert.equal(w.apply(b).rejected, 0);
    assert.deepEqual(w.packed()[0]!.centre, [before[0] + 1024, before[1], before[2]]);
    b.clear();
    b.unpackVessel(0, [0, 0, 0]);
    assert.equal(w.apply(b).results[0], 1);
    assert.equal(w.positions()[0], 1024);
  } finally {
    w.free();
  }
});

test('mesh replacement and a rebase in the same recorded step replay exactly', () => {
  const w = new World(core);
  try {
    const rec = new Recorder(w, 1);
    assert.equal(rec.setup(setup()).rejected, 0);
    const b = new CommandBatch();
    b.setPlanetMesh(pad(2, 2, 2.1));
    b.sendRebase([1024, -2048, 0]);
    rec.step(b);
    rec.step(new CommandBatch());
    const recording = decodeRecording(encodeRecording(rec.finish()));
    const result = replayRecording(() => new World(core), recording);
    assert.equal(result.ok, true);
    assert.equal(result.hash, w.stateHash);
  } finally {
    w.free();
  }
});
