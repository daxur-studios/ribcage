import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, Core, World, type FrameMotion, NO_SEGMENT } from '../src/index.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const motion = (speed: number, bearing = 0): FrameMotion => ({
  pivot: [0, 50, 0], omega: [-0.4, 0, 0], residual: [0, 0, 0], alpha: [0, 0, 0],
  cylinder: { radius: 50, bearing, axis: 'x', current: { east: speed, axial: 0, halfWidth: 5 } },
});

test('current follows the wall and fades at banks, with a signed immersion on either axis', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setWater(1, 1000);
    assert.equal(w.apply(b).rejected, 0);
    const f = motion(2, Math.PI * 2);
    const s = w.cylinderWaterAt(0, 50, -50, f);
    assert.equal(s.depth, 1);
    assert.equal(s.normal[2], 1);
    assert.equal(s.velocity[1], 2);
    assert.equal(w.cylinderWaterAt(5, 50, -50, f).velocity[1], 0);
    assert.equal(w.cylinderWaterAt(0, 97, 0, f).depth, -2);
    assert.equal(w.cylinderWaterAt(0, 99, 0, f).velocity[2], 2);
    assert.equal(w.cylinderWaterAt(0, 1, 0, f).velocity[2], -2);
    assert.throws(() => w.stepInFrame({ ...f, omega: [0, 0, 1] }), /steady/);
    f.cylinder!.axis = 'z';
    f.omega = [0, 0, 0.4];
    assert.equal(w.cylinderWaterAt(50, 50, 0, f).velocity[1], 2);
    b.clear();
    b.addWave(1, 0, 20, 0.1, 0);
    assert.equal(w.apply(b).rejected, 0);
    assert.throws(() => w.stepInFrame(f), /waves/);
  } finally { w.free(); }
});

test('a virtual pipe accelerates to steady discharge, coasts down and reverses', () => {
  let v = 0;
  for (let i = 0; i < 1000; i++) v = core.riverSpeed(v, 5 / 64, 2);
  assert.ok(Math.abs(v - 9.81 * (5 / 64) / (30 * 0.015)) < 1e-5);
  assert.ok(core.riverSpeed(v, 0, 2) < v);
  assert.ok(core.riverSpeed(0, -0.1, 2) < 0);
  assert.throws(() => core.riverSpeed(1, 1, 0));
});

// A 200 kg sealed 1 m cube. Start on the opposite wall, where a flat
// water test would report 100 m of clearance and miss the hull entirely.
function float(speed: number) {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setWater(0, 1000);
    b.addSegment(NO_SEGMENT, 0, 0.01, 1e-5);
    b.addCompartment(1);
    for (let i = 0; i < 8; i++) {
      b.addNode(i & 1 ? .5 : -.5, i & 2 ? 100.2 : 99.2, i & 4 ? .5 : -.5, 1 / 25, .05);
      b.setNodeSegment(i, 0);
    }
    for (const [i,j,k,l] of [[0,4,6,2],[1,3,7,5],[0,1,5,4],[2,6,7,3],[0,2,3,1],[4,5,7,6]]) {
      b.addHullTri(i,j,k,0);
      b.addHullTri(i,k,l,0);
    }
    for (const [e,i] of [2,3,6,7].entries()) {
      b.addAeroElement(1, [.08,1,0,.25,0]);
      b.addAeroNode(e, i, 1);
      b.setAeroFrame(e, [i & 3, i | 4]);
    }
    b.makeRigid(0);
    assert.equal(w.apply(b).rejected, 0);
    const f = motion(speed);
    for (let i = 0; i < 360; i++) w.stepInFrame(f);
    const saved = w.saveInFrame();
    w.stepInFrame(f);
    const hash = w.stateHash;
    w.loadInFrame(saved);
    w.stepInFrame(f);
    assert.equal(w.stateHash, hash);
    const p = w.positions();
    const y = (p[1] + p[22]) / 2, z = (p[2] + p[23]) / 2;
    const depth = w.cylinderWaterAt(0, y, z, f).depth;
    assert.ok(Math.abs(depth + .3) < .07, 'floating centre at ' + depth);
    return z;
  } finally { w.free(); }
}

test('real pressure supports a sealed hull and wetted drag alone carries it on the far wall', () => {
  assert.ok(Math.abs(float(0)) < .02);
  assert.ok(float(1.5) > 4);
  assert.ok(float(-1.5) < -4);
});
