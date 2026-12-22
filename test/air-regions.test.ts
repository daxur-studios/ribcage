import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_UNPARK, NODE_PARKED, WAKE_WIND } from '../src/core.ts';
import { prepareFlight } from '../src/flight.ts';
import { giantWind, type Storm, stormStop } from '../src/giant-wind.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { type AirColumn, planetAir, RegionalAir } from '../src/planet-air.ts';
import { Merger } from '../src/scale-merge.ts';
import { World } from '../src/world.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const giant: AirColumn = {
  radiusM: 70_000_000, gravityMS2: 25, pressurePa: 100000, gasConstant: 3600, gamma: 1.4,
  layers: [[-50000, 300], [0, 160], [300000, 120]],
};
const storm: Storm = { latitude: 0, longitude: -1, drift: .01, radius: .1, swirlMS: 80, riseMS: 20 };

test('two simultaneous jet bands, a storm, vacuum and fallback in one giant world', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    const r = giant.radiusM;
    b.setPlanet({ centre: [0, 0, 0], radius: r, g0: 25 });
    b.setAir(1, 0, [3, 0, 0], 340);
    const other = r - 20000;
    const points = [[0, r, 0], [0, other * Math.sqrt(35) / 6, -other / 6],
      [0, r + 300000, 0], [0, -r, 0]] as const;
    points.forEach(([x, y, z], i) => {
      b.addNode(x, y, z, 0, 0);
      b.addNode(x - 1, y, z, 0, 0);
      b.addAeroElement(1, [1, 1, 0, 0, 0]);
      b.addAeroNode(i, 2 * i, 1);
      b.setAeroFrame(i, [2 * i + 1, 2 * i]);
    });
    assert.equal(w.apply(b).rejected, 0);
    const read = planetAir(giant);
    const field = giantWind(100, [storm]);
    const regions = points.slice(0, 3).map(centre => ({ centre, radiusM: 100, sample: read(centre, field) }));
    const driver = new RegionalAir(w);
    driver.step(() => regions, 6000);
    const { flow, force } = w.aero();
    assert.ok(flow[0] === 100 && flow[1] === 20 && flow[2] === 0);
    assert.ok(flow[3] < -50 && flow[3] > -90, 'westward shear below the reference radius');
    assert.ok(regions[1].sample.pressurePa > giant.pressurePa);
    for (const i of [0, 1]) {
      const u = flow[i * 3];
      assert.ok(Math.abs(force[3 * i] - .5 * regions[i].sample.densityKgM3 * u * Math.abs(u)) < 1e-8);
    }
    assert.deepEqual([...force.slice(6, 12)], [0, 0, 0, 4.5, 0, 0]);
    const before = w.stateHash;
    assert.throws(() => driver.step(() => [{ ...regions[0], radiusM: NaN }]), RangeError);
    assert.throws(() => driver.step(() => Array(33).fill(regions[0])), RangeError);
    assert.throws(() => driver.step(() => [], 6000), RangeError);
    assert.equal(w.stateHash, before);
    assert.equal(driver.tick, 6001);
    driver.step(() => []);
    assert.deepEqual([...w.aero().force], Array(4).fill([4.5, 0, 0]).flat());
  } finally { w.free(); }
});

test('a free probe crosses the reference pressure and drifts with the jet in 20 seconds', () => {
  function drop(jetMS: number) {
    const w = new World(core);
    try {
      const b = new CommandBatch();
      const r = giant.radiusM;
      b.setPlanet({ centre: [0, -r, 0], radius: r, g0: giant.gravityMS2 });
      for (const x of [-.5, .5]) b.addNode(x, 500, 0, 1 / 50, .1);
      b.addBeam(0, 1, { rest: 1, compliance: 1e-6, damping: 5, yieldStrain: 5, breakStrain: 10 });
      b.addAeroElement(1, [1, 1, 0, 1, 0]);
      b.addAeroNode(0, 0, 1);
      b.addAeroNode(0, 1, 1);
      b.setAeroFrame(0, [0, 1]);
      assert.equal(w.apply(b).rejected, 0);
      const driver = new RegionalAir(w);
      const read = planetAir(giant);
      let pressure = 0;
      const at = (seconds: number) => {
        const p = w.positions();
        const centre = [(p[0]+p[3])/2, (p[1]+p[4])/2, (p[2]+p[5])/2] as const;
        const sample = read([centre[0], centre[1] + r, centre[2]], giantWind(seconds, [], jetMS));
        assert.ok(sample.pressurePa >= pressure);
        pressure = sample.pressurePa;
        return [{ centre, radiusM: 5, sample }];
      };
      for (let i = 0; i < 1200; i++) driver.step(at);
      assert.ok(pressure > giant.pressurePa);
      const p = w.positions();
      return (p[0] + p[3]) / 2;
    } finally { w.free(); }
  }
  assert.ok(Math.abs(drop(0)) < .01);
  assert.ok(drop(100) > 300);
});

test('constant-latitude warp bounds include wrapped, reverse and repeated tracks', () => {
  const site = { latitude: 0, longitude: 0 };
  for (const sign of [-1, 1]) {
    const track = { ...storm, drift: sign * .01, longitude: Math.PI - sign };
    const atSeam = { latitude: 0, longitude: -Math.PI };
    assert.equal(stormStop(track, atSeam, 0, 5300), null);
    assert.ok(stormStop(track, atSeam, 0, 5400) !== null);
    const first = stormStop(track, atSeam, 0, 60 * 1000000)!;
    assert.ok(first === 5399 || first === 5400);
    assert.equal(stormStop(track, atSeam, 6000, 6300), 6000);
  }
  assert.equal(stormStop({ ...storm, drift: 0 }, site, 0, 100000), null);
  assert.equal(stormStop(storm, { ...site, latitude: .11 }, 0, 100000), null);
  const pole = { latitude: Math.PI / 2, longitude: 0 };
  assert.equal(stormStop({ ...storm, ...pole }, pole, 50, 500), 50);
});

test('storm missed by both endpoints wakes only the exposed hopper, including after restore', () => {
  const w = new World(core);
  try {
    const r = 100000;
    const { loaded: { craft } } = prepareFlight(readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8'));
    const low = Math.min(...craft.nodes.map(n => n.y - n.radius));
    const fleet = new Merger();
    for (const sign of [1, -1]) {
      const b = new CommandBatch();
      const nodes = craft.nodes.map(n => ({ ...n, x: sign * n.x, y: sign * (r + n.y - low) }));
      compileCraft(b, { ...craft, nodes }, { segments: true, rigid: true, aero: 'world' });
      fleet.add(b.bytes);
    }
    const setup = new CommandBatch();
    setup.setPlanet({ centre: [0, 0, 0], radius: r, g0: 9.81 });
    setup.setPlanetGround(.8);
    setup.setSleeping('park');
    assert.equal(w.apply(CommandBatch.fromBytes(fleet.bytes())).rejected, 0);
    assert.equal(w.apply(setup).rejected, 0);
    const read = planetAir({ ...giant, radiusM: r, gravityMS2: 9.81, gasConstant: 287, layers: [[0, 285], [3000, 265]] });
    const at = (seconds: number) => {
      const wind = giantWind(seconds, [storm], 0);
      return [1, -1].map(sign => {
        const centre = [0, sign * r, 0] as const;
        return { centre, radiusM: 50, sample: read(centre, wind) };
      });
    };
    const driver = new RegionalAir(w);
    const flags = () => w.snapshot().nodeFlags;
    const parked = (f: number) => (f & NODE_PARKED) !== 0;
    for (let i = 0; i < 600 && !flags().every(parked); i++) driver.step(at);
    assert.ok(flags().every(parked));
    const saved = driver.save();
    const end = 120 * 60;
    assert.deepEqual(at(saved.tick / 60), at(end / 60));
    const run = () => {
      const stop = stormStop(storm, { latitude: 0, longitude: 0 }, driver.tick, end);
      assert.ok(stop !== null && stop > driver.tick && stop < end);
      driver.step(at, stop);
      for (let i = 0; i < 3 && flags().every(parked); i++) driver.step(at);
      assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.value), [WAKE_WIND]);
      assert.ok(flags().every((f, i) => parked(f) === (i >= w.nodeCount / 2)));
      for (let i = 0; i < 60; i++) driver.step(at);
      assert.ok(flags().slice(w.nodeCount / 2).every(parked));
      return [driver.tick, w.stepCount, w.stateHash];
    };
    const first = run();
    driver.load(saved);
    assert.equal(driver.tick, saved.tick);
    assert.deepEqual(run(), first);
  } finally { w.free(); }
});
