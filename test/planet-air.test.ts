import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { type AirColumn, type ClimateWind, planetAir, setPatchAir } from '../src/planet-air.ts';
import { Recorder, replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const column: AirColumn = {
  radiusM: 2000, gravityMS2: 10, pressurePa: 50000, gasConstant: 290, gamma: 1.4,
  layers: [[-200, 320], [0, 280], [100, 280], [500, 200]],
};
const calm: ClimateWind = () => ({ x: 0, y: 0, z: 0 });
function near(actual: number, expected: number, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);
}

test('same column on either side of the reference radius, including constant temperature', () => {
  const read = planetAir(column);
  const at = (h: number) => read([0, 2000 + h, 0], calm);
  assert.equal(at(0).pressurePa, 50000);
  assert.equal(at(-200).temperatureK, 320);
  assert.ok(at(-200).pressurePa > 50000);
  near(at(100).pressurePa, 50000 * Math.exp(-10 * 100 / (1.05 * 290 * 280)));
  for (const h of [-150, -1, 0, 1, 50, 100, 201, 499]) {
    const air = at(h);
    const g = 10 / (1 + h / 2000) ** 2;
    const gradient = (at(h - .001).pressurePa - at(h + .001).pressurePa) / .002;
    near(gradient, air.densityKgM3 * g, .00001);
    near(air.soundMS ** 2, column.gamma * air.pressurePa / air.densityKgM3);
    assert.ok(at(h - .001).pressurePa > air.pressurePa);
  }
});

test('vacuum bypasses weather, bad layers and bad wind are rejected', () => {
  const fail = () => assert.fail('no weather in vacuum');
  const top = planetAir(column)([2500, 0, 0], fail);
  assert.deepEqual(top, { altitudeM: 500, temperatureK: 0, soundMS: 0,
    pressurePa: 0, densityKgM3: 0, wind: [0, 0, 0] });
  assert.equal(planetAir({ ...column, pressurePa: 0 })([2000, 0, 0], fail).densityKgM3, 0);
  for (const layers of [[[0, 1], [0, 2]], [[1, 1], [2, 2]], [[0, 1], [2, 0]],
    [[0, 280], [-5, 230]], [[-1100, 300], [0, 280], [200, 100]]] as const) {
    assert.throws(() => planetAir({ ...column, layers }), RangeError);
  }
  const read = planetAir(column);
  assert.throws(() => read([1799, 0, 0], calm), RangeError);
  assert.throws(() => read([2000, 0, 0], () => ({ x: NaN, y: 0, z: 0 })), RangeError);
  assert.throws(() => planetAir({ ...column, gasConstant: 0 }), RangeError);
});

test('oblique boundaries on a large sphere and descent through the reference level', () => {
  const radiusM = 70_000_000;
  const giant = { ...column, radiusM, pressurePa: 100000, gravityMS2: 25, gasConstant: 3600 };
  const read = planetAir({ ...giant, layers: [[-50000, 300], [0, 160], [300000, 120]] });
  for (const h of [-50000, 300000]) {
    const a = (radiusM + h) / Math.sqrt(3);
    const air = read([a, -a, a], calm);
    assert.equal(air.altitudeM, h);
    if (h > 0) assert.equal(air.pressurePa, 0);
    else assert.ok(air.pressurePa > giant.pressurePa);
  }
  const start = read([radiusM, 0, 0], calm);
  assert.equal(start.pressurePa, giant.pressurePa);
  const below = read([radiusM - 1, 0, 0], calm);
  assert.ok(below.densityKgM3 > start.densityKgM3);
});

test('rotate both ways at the equator and pole, separate terrain clearance from altitude', () => {
  const read = planetAir(column);
  const background: ClimateWind = (p, h) => ({ x: p.z * h, y: p.y * 3 + 2, z: -p.x * h + 4 });
  const low = read([0, 2050, 0], background, 30);
  assert.deepEqual(low.wind, [20, 4, -2]);
  assert.deepEqual(read([2050, 0, 0], background).wind, [0, -46, -2]);
  assert.deepEqual(read([0, 0, -2050], background).wind, [0, 4, -5]);
  assert.equal(low.pressurePa, read([0, 0, -2050], background).pressurePa);
});

test('one climate wind plus local lift, gas change, vacuum and command-only replay in Wasm', () => {
  const w = new World(core);
  try {
    const recorder = new Recorder(w, 1);
    const setup = new CommandBatch();
    setup.setPlanet({ centre: [0, -2000, 0], radius: 2000, g0: 10 });
    setup.setThermal({ base: [0, 0, 0], radius: 40, rise: 7 });
    for (const i of [0, 1]) {
      setup.addNode(100 * i, 50, 0, 0, 0);
      setup.addNode(100 * i - 1, 50, 0, 0, 0);
      setup.addAeroElement(1, [1, 1, 0, 1, 0]);
      setup.addAeroNode(i, 2 * i, 1);
      setup.setAeroFrame(i, [2 * i + 1, 2 * i]);
    }
    assert.equal(recorder.setup(setup).rejected, 0);
    for (const pressurePa of [50000, 60000, 0, 50000]) {
      const sample = planetAir({ ...column, pressurePa })([0, 2050, 0], () => ({ x: 10, y: 2, z: 0 }));
      const b = new CommandBatch();
      setPatchAir(b, sample);
      recorder.step(b);
      const { flow, force } = w.aero();
      assert.equal(w.airDensityAt(0, 50, 0), sample.densityKgM3);
      if (pressurePa === 0) {
        assert.ok(force.every(f => f === 0));
        continue;
      }
      assert.deepEqual([...flow], [10, 7, -2, 10, 0, -2]);
      for (const i of [0, 3]) near(force[i], .5 * sample.densityKgM3 * 100);
    }
    assert.ok(replayRecording(() => new World(core), recorder.finish()).ok);
  } finally { w.free(); }
});
