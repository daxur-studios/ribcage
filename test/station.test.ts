import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, EVENT_CHARACTER_FELL, EVENT_UNPARK } from '../src/core.ts';
import { NOMINAL_SPIN, Station } from '../src/station-scene.ts';
import { stationModel } from '../web/station-model.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

function walk(sim: Station, ticks: number) {
  for (let i=0; i<ticks; i++) {
    sim.step();
    assert.ok(!sim.world.events().some(e => e.kind === EVENT_CHARACTER_FELL), 'walker fell');
    assert.ok(sim.positions[sim.walker.head * 3 + 1] > 1.4);
  }
}

test('suit sleeves and legs match the full rigid rotations through a turn', () => {
  const s = new Station(core);
  try {
    const model = stationModel();
    const { torso, armHinges, hands } = s.walker;
    const pins = [0, 1].flatMap(i => {
      const h = torso[0] + 16 + 18*i;
      return [h+6, h+12]; // Distal pins on the thigh and shin.
    });
    for (const [i, arm] of armHinges.entries()) pins.push(arm.elbow, hands[i]);
    assert.equal(model.limbs.length, pins.length);
    for (let step=0; step<900; step++) {
      s.step();
      model.update(s);
      const { rot, nodeBody } = s.world.bodies();
      for (const [i, mesh] of model.limbs.entries()) {
        const k = 4*nodeBody[pins[i]];
        const q = mesh.quaternion;
        // The suit was built in the body's initial axes. q and -q are equivalent.
        const dot = q.w*rot[k] + q.x*rot[k+1] + q.y*rot[k+2] + q.z*rot[k+3];
        assert.ok(Math.abs(1-Math.abs(dot)) < 1e-8, `limb ${i} rotated off its body at step ${step}`);
      }
    }
    assert.equal(s.direction, -1);
  } finally { s.dispose(); }
});

test('six loads stay bit-still through three revolutions and the walker patrols both ways', () => {
  const s = new Station(core);
  try {
    walk(s, 240);
    assert.equal(s.asleep, 6);
    const cargo = s.positions.slice(3*s.cargo[0]);
    const z = 3*s.walker.head+2;
    const start = s.positions[z];
    let far = start, near = start;
    for (let i=0; i<1800; i++) {
      walk(s, 1);
      far = Math.max(far,s.positions[z]);
      near = Math.min(near,s.positions[z]);
      assert.ok(Math.abs(s.positions[z-2]) < 1, 'walker left the centre lane');
      assert.equal(s.asleep,6);
      assert.deepEqual(s.positions.subarray(3*s.cargo[0]),cargo);
    }
    assert.ok(far > 4 && near < -4);
  } finally { s.dispose(); }
});

test('a vertical toss wakes one load, drifts with Coriolis and parks again', () => {
  const s = new Station(core);
  try {
    walk(s, 240);
    const i = s.cargo[0]*3, before = s.positions;
    s.toss();
    walk(s, 1);
    assert.equal(s.asleep,5);
    assert.equal(s.world.events().filter(e => e.kind === EVENT_UNPARK).length,1);
    walk(s, 24);
    assert.ok(s.positions[i+1] > before[i+1]+0.5);
    assert.ok(s.positions[i] > before[i]+0.04);
    walk(s, 215);
    assert.equal(s.asleep,6);
    assert.deepEqual(s.positions.subarray(i+24),before.subarray(i+24));
  } finally { s.dispose(); }
});

test('changing spin wakes every load and the same inputs repeat through settling', () => {
  function run() {
    const s = new Station(core);
    try {
      walk(s,240);
      assert.equal(s.asleep,6);
      s.changeSpin(true);
      walk(s,1);
      assert.equal(s.asleep,0);
      walk(s,1859);
      assert.equal(s.asleep,6);
      assert.ok(Math.abs(s.gravity/9.81-0.64) < 1e-12);
      return s.world.stateHash;
    } finally { s.dispose(); }
  }
  assert.equal(run(),run());
});

test('resume half a revolution in, during a toss, a turn and a spin change', () => {
  const a = new Station(core), b = new Station(core);
  try {
    const half = Math.ceil(Math.PI * 60 / NOMINAL_SPIN);
    walk(a, half);
    assert.equal(a.asleep, 6);
    function restore() {
      const save = a.save();
      b.load(structuredClone(save));
      assert.equal(b.tick, a.tick);
      assert.equal(b.world.stateHash, a.world.stateHash);
      assert.deepEqual(b.positions, a.positions);
      assert.deepEqual(b.parked, a.parked);
      assert.deepEqual(b.save(), save);
    }
    function compare(count: number, asleep?: number) {
      for (let i = 0; i < count; i++) {
        a.step();
        b.step();
        assert.equal(b.world.stateHash, a.world.stateHash, 'tick ' + a.tick);
        assert.deepEqual(b.world.events(), a.world.events());
        assert.deepEqual(b.parked, a.parked);
        assert.equal(b.angle, a.angle);
        if (asleep !== undefined) assert.equal(b.asleep, asleep);
      }
    }
    restore();
    compare(60, 6);
    a.toss();
    b.toss();
    compare(20, 5);
    restore();
    compare(220);
    assert.equal(b.asleep, 6);
    // Catch the walker while its turn controller is partway through a reversal.
    while (a.tick < 900 && !a.save().turn) compare(10, 6);
    assert.ok(a.save().turn);
    restore();
    compare(165, 6);
    assert.equal(b.direction, -1);
    restore();
    a.changeSpin(true);
    b.changeSpin(true);
    compare(1, 0);
    assert.equal(b.world.events().filter(e => e.kind === EVENT_UNPARK).length, 6);
    compare(79);
    restore();
    compare(500);
    assert.equal(b.asleep, 6);
    assert.deepEqual(b.save(), a.save());
  } finally { a.dispose(); b.dispose(); }
});

test('extra cargo bays stay parked across a restore and wake independently', () => {
  const a = new Station(core, 27), b = new Station(core);
  try {
    walk(a, 240);
    assert.equal(a.asleep, 27);
    const save = a.save();
    const before = b.world.stateHash;
    assert.throws(() => b.load(save), /cargo count/);
    assert.equal(b.world.stateHash, before);
    a.toss(26);
    walk(a, 1);
    assert.equal(a.asleep, 26);
    assert.equal(a.parked[26], false);
    const after = a.world.stateHash;
    a.load(save);
    assert.equal(a.asleep, 27);
    a.toss(26);
    walk(a, 1);
    assert.equal(a.world.stateHash, after);
  } finally { a.dispose(); b.dispose(); }
});

test('saved motion is independent, refused loads are atomic and leaving the frame wakes cargo', () => {
  const s = new Station(core);
  try {
    const empty = s.world.saveInFrame();
    assert.equal(empty.field, null);
    walk(s, 240);
    const save = s.world.saveInFrame();
    const field = Array.from(save.field!);
    s.world.loadInFrame({ ...save, field });
    field.fill(0);
    assert.throws(() => s.world.loadInFrame({ ...empty, field: [NaN] }), /motion/);
    assert.throws(() => s.world.loadInFrame({ bytes: empty.bytes.slice(0, 32), field: null }), /refused/);
    assert.deepEqual(s.world.saveInFrame(), save);
    walk(s, 1);
    assert.equal(s.asleep, 6);
    s.world.loadInFrame(save);
    s.world.step();
    assert.equal(s.world.events().filter(e => e.kind === EVENT_UNPARK).length, 6);
    s.world.load(save.bytes);
    walk(s, 1);
    assert.equal(s.asleep, 0, 'ordinary bytes lack the previous field');
  } finally { s.dispose(); }
});
