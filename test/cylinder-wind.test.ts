import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, Core, World, type FrameMotion } from '../src/index.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const frame = (bearing = 0, axis: 'z' | 'x' = 'z'): FrameMotion => ({
  pivot: [0, 500, 0], residual: [0, 0, 0], alpha: [0, 0, 0],
  omega: axis === 'z' ? [0, 0, -0.14] : [-0.14, 0, 0],
  cylinder: { axis, radius: 500, bearing },
});

test('the gust and column turn with a new patch, wrap through zero and agree on either axis', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setWeather({ east: 5, north: 2, gust: 0.4, shear: 0.3 });
    b.setThermal({ base: [0, 0, 0], radius: 60, rise: 7 });
    assert.equal(w.apply(b).rejected, 0);
    const hash = w.stateHash;
    const [east, up, axial] = w.windAt(0, 50, 0, frame());
    assert.equal(up, 7);
    assert.deepEqual(w.windAt(0, 50, 0, frame(0, 'x')), [axial, up, -east]);
    for (const a of [Math.PI / 24, Math.PI, 2 * Math.PI, -2 * Math.PI]) {
      const s = Math.sin(a), c = Math.cos(a);
      const [x, y, z] = w.windAt(-450 * s, 500 - 450 * c, 0, frame(a));
      assert.ok(Math.hypot(c*x - s*y - east, s*x + c*y - up, z - axial) < 1e-9);
    }
    assert.equal(w.windAt(0, 950, 0, frame())[1], 0);
    assert.equal(w.windAt(0, 50, 0, frame(0.09))[1] < 0, true);
    assert.deepEqual(w.windAt(0, 500, 0, frame()), [0, 0, 0]);
    assert.equal(w.stateHash, hash);
  } finally { w.free(); }
});

test('two stations see different air in one rotating step and resume from a frame save', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    const f = frame(Math.PI / 2);
    for (const i of [0, 1]) {
      b.addNode(0, 10, i * 100, 1, 1);
      b.addNode(0, 9, i * 100, 0, 0);
      b.addAeroElement(1, [1, 1, 0, 1, 0]);
      b.addAeroNode(i, 2 * i, 1);
      b.setAeroFrame(i, [2 * i + 1, 2 * i]);
    }
    b.setAir(1.2, 0, [0, 0, 1], 340);
    b.setWeather({ east: 4, north: 0 });
    b.setThermal({ base: [250 * Math.PI, 0, 0], radius: 60, rise: 7 });
    assert.equal(w.apply(b).rejected, 0);
    const probe = w.windAt(0, 10, 0, f);
    w.stepInFrame(f);
    assert.deepEqual(Array.from(w.aero().flow), [...probe, 4, 0, 1]);
    assert.equal(probe[1], 7);
    const saved = w.saveInFrame();
    w.stepInFrame(f);
    const hash = w.stateHash;
    w.loadInFrame(saved);
    w.stepInFrame(f);
    assert.equal(w.stateHash, hash);
    assert.throws(() => w.stepInFrame(frame(NaN)), /cylinder/);
    const storm = new CommandBatch();
    storm.setVortex({ base: [0, 0, 0], radius: 28, speed: 30 });
    assert.equal(w.apply(storm).rejected, 0);
    assert.throws(() => w.stepInFrame(f), /vortex/);
    assert.throws(() => w.windAt(0, 10, 0, f), /vortex/);
  } finally { w.free(); }
});
