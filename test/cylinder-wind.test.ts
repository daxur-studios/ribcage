import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, Core, World, type FrameMotion } from '../src/index.ts';
import { EVENT_UNPARK, NODE_PARKED, WAKE_WIND } from '../src/core.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const frame = (bearing = 0, axis: 'z' | 'x' = 'z'): FrameMotion => ({
  pivot: [0, 500, 0], residual: [0, 0, 0], alpha: [0, 0, 0],
  omega: axis === 'z' ? [0, 0, -0.14] : [-0.14, 0, 0],
  cylinder: { axis, radius: 500, bearing },
});

test('a diagonal track reaches one parked load after two laps, including after restore', () => {
  for (const sign of [-1, 1]) {
    const w = new World(core), copy = new World(core), f = frame(Math.PI);
    f.omega = [0, 0, 0];
    f.residual = [0, -9.81, 0];
    f.pivot = [0, 50, 0];
    f.cylinder!.radius = 50;
    try {
      const b = new CommandBatch();
      b.setTerrain(2, 2, -20, -20, 80, .8);
      b.setSleeping('park');
      for (const i of [0, 1]) {
        b.addNode(0, 1, 12*i, 1, 1);
        b.addNode(0, 0, 12*i, 0, 0);
        b.addAeroElement(1, [1, 1, 0, 1, 0]);
        b.addAeroNode(i, 2*i, 1);
        b.setAeroFrame(i, [2*i+1, 2*i]);
      }
      assert.equal(w.apply(b).rejected, 0);
      for (let t = 0; t < 120; t++) w.stepInFrame(f);
      const asleep = (i: number) => Boolean(w.snapshot().nodeFlags[i] & NODE_PARKED);
      assert.ok(asleep(0) && asleep(2));
      // At tick 120 the centre reaches z=0 on the opposite bearing.
      // z=12 is between two passes. The radius is smaller than one step.
      b.clear();
      b.setVortex({base: [-50*Math.PI, 0, 40], radius: 1, speed: 70, east: sign*100*Math.PI, north: 20});
      assert.equal(w.apply(b).rejected, 0);
      for (let t = 0; t < 120; t++) {
        if (t === 90) copy.loadInFrame(w.saveInFrame());
        w.stepInFrame(f);
        if (t >= 90) {
          copy.stepInFrame(f);
          assert.equal(w.stateHash, copy.stateHash);
        }
        assert.ok(asleep(2));
        assert.equal(asleep(0), t < 119);
      }
      assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.value), [WAKE_WIND]);
      // A command before the first resumed step must also use the saved bearing.
      copy.loadInFrame(w.saveInFrame());
      b.clear();
      b.setThermal({base: [50*Math.PI, 0, 12], radius: 3, rise: 100});
      assert.equal(copy.apply(b).rejected, 0);
      copy.stepInFrame(f);
      assert.ok(copy.events().some(e => e.kind === EVENT_UNPARK && e.index === 2 && e.value === WAKE_WIND));
    } finally { w.free(); copy.free(); }
  }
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
    assert.deepEqual(w.windAt(0, 10, 0, f), probe);
    w.stepInFrame(f);
  } finally { w.free(); }
});

test('two circuits including the seam, both signs, both axes and a mid-lap save', () => {
  for (const axis of ['x', 'z'] as const) for (const direction of [1, -1]) {
    const w = new World(core), copy = new World(core);
    try {
      const b = new CommandBatch(), f = frame(0, axis);
      f.cylinder!.radius = 50;
      b.setVortex({base: [0, 0, 0], radius: 8, speed: 30, east: direction * 100 * Math.PI, north: 3});
      assert.equal(w.apply(b).rejected, 0);
      for (let t = 0; t <= 120; t++) {
        const a = direction * t * Math.PI / 30;
        const s = Math.sin(a), c = Math.cos(a), z = -3 * t / 60;
        const [x, y, axial] = axis === 'z' ? w.windAt(40*s, 500-40*c, z, f) :
          w.windAt(z, 500-40*c, -40*s, f).reverse();
        assert.ok(Math.hypot((axis === 'z' ? x : -x) + 21*s, y - 21*c, axial) < 1e-9);
        assert.deepEqual(w.windAt(0, 500, 0, f), [0, 0, 0]);
        if (t === 27) copy.loadInFrame(w.saveInFrame());
        w.stepInFrame(f);
        if (t >= 27) {
          copy.stepInFrame(f);
          assert.equal(copy.stateHash, w.stateHash);
          assert.deepEqual(copy.windAt(0, 460, 0, f), w.windAt(0, 460, 0, f));
        }
      }
    } finally { w.free(); copy.free(); }
  }
});

test('density and actual force depend on height, with opposite lift on the outer wall', () => {
  for (const outside of [false, true]) {
    const w = new World(core), f = frame();
    try {
      const b = new CommandBatch(), sign = outside ? -1 : 1;
      if (outside) f.cylinder!.side = 'outside';
      b.setAir(1.2, 50, [0, 0, 0], 340);
      b.setWeather({east: 10, north: 0});
      for (const [i,y] of [0, sign*50, 1000-sign*50].entries()) {
        b.addNode(0, y, 0, 0, 0);
        b.addNode(0, y-1, 0, 0, 0);
        b.addAeroElement(1, [1, 1, 0, 1, 0]);
        b.addAeroNode(i, 2*i, 1);
        b.setAeroFrame(i, [2*i+1, 2*i]);
      }
      assert.equal(w.apply(b).rejected, 0);
      w.stepInFrame(f);
      const {force} = w.aero();
      assert.ok(force[0] > 0 && Math.abs(force[3]/force[0] - 1/Math.E) < 1e-12);
      assert.equal(force[3], -force[6]);
      assert.ok(Math.abs(w.airDensityAt(0, 1000-sign*50, 0, f) - 1.2/Math.E) < 1e-12);
      b.clear();
      b.setThermal({base: [0, 0, 0], radius: 50, rise: 7});
      b.setVortex({base: [0, 0, 0], radius: 28, speed: 30});
      assert.equal(w.apply(b).rejected, 0);
      assert.deepEqual(w.windAt(0, sign*50, 0, f), [10, sign*28, 0]);
      w.stepInFrame(f);
      assert.equal(w.aero().flow[4], sign*28);
      if (outside) {
        b.clear();
        b.setWater(0, 1000);
        assert.equal(w.apply(b).rejected, 0);
        assert.throws(() => w.stepInFrame(f), /water/);
      }
    } finally { w.free(); }
  }
});
