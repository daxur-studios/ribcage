import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_UNPARK, NODE_PARKED, WAKE_WIND } from '../src/core.ts';
import { prepareFlight } from '../src/flight.ts';
import { giantWind, type Storm, stormRegions, stormStop, stormTimeline } from '../src/giant-wind.ts';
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

test('the cloud frame follows the same revision and seam as the active site', () => {
  const tick = 2 ** 52 + 11;
  const origin = [13, -8, 4] as const;
  const centre = [13, -8 - giant.radiusM, 4] as const;
  const track = { ...storm, longitude: Math.PI - .01 };
  const base = { column: giant, sites: [{ centre, radiusM: 100 }], jetMS: 0 };
  const field = stormTimeline(origin, [
    { ...base, tick: 0, storms: [] },
    { ...base, tick, storms: [track] },
    { ...base, tick: tick + 120, sites: [], storms: [], jetMS: 10 },
  ]);
  track.longitude = 0; // the caller can reuse its input
  assert.deepEqual(field.frameAtTick(tick - 1).eyes, []);
  assert.ok(field.frameAtTick(tick).eyes[0].x > 0);
  const frame = field.frameAtTick(tick + 60);
  const [eye] = frame.eyes;
  assert.ok(Math.abs(eye.x) < 1e-12 && eye.z === -1);
  assert.equal(eye.chord, 2 * Math.sin(storm.radius / 2));
  assert.equal(frame.wind(eye, 0, 0).z, -storm.riseMS);
  const sample = frame.sample([0, -giant.radiusM, 0]);
  assert.deepEqual(sample, field.atTick(tick + 60)[0].sample);
  assert.equal(sample.wind[1], -storm.riseMS);
  assert.ok(field.frameAtTick(tick + 61).eyes[0].x < 0);
  const clear = field.frameAtTick(tick + 120);
  assert.deepEqual(clear.eyes, []);
  assert.equal(clear.sample([0, giant.radiusM, 0]).wind[0], 10);
  assert.throws(() => field.frameAtTick(-1), RangeError);
  assert.throws(() => field.frameAtTick(.5), RangeError);
});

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

test('moving overlap blends wind and density before adding local weather, including after restore', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    const r = giant.radiusM;
    const p = [0, 50, 0] as const;
    b.setPlanet({ centre: [0, -r, 0], radius: r, g0: 25 });
    b.setAir(2, 100, [3, 0, 0], 340);
    b.setWeather({ east: 4, north: 0, shear: .5 });
    b.setThermal({ base: [0, 0, 0], radius: 20, rise: 7 });
    b.addNode(...p, 0, 0);
    b.addNode(-1, 50, 0, 0, 0);
    b.addAeroElement(1, [1, 1, 0, 0, 0]);
    b.addAeroNode(0, 0, 1);
    b.setAeroFrame(0, [1, 0]);
    assert.equal(w.apply(b).rejected, 0);
    const fallback = w.airDensityAt(...p);
    const driver = new RegionalAir(w);
    const sample = (east: number, densityKgM3: number) => ({
      ...planetAir(giant)([0, r + 50, 0], giantWind(0, [], east)), densityKgM3, wind: [east, 0, 0] as const,
    });
    const outer = { centre: p, radiusM: 500, sample: sample(10, 1) };
    const inner = { radiusM: 200, blendM: 100, sample: sample(30, 2) };
    const at = (x: number) => ({ ...inner, centre: [x, 50, 0] as const });
    const cross = (x: number) => {
      driver.step(() => [at(x), outer]);
      const t = Math.min(1, Math.max(0, (200 - x) / 100));
      const weight = t * t * (3 - 2 * t);
      const u = 15 + 20 * weight;
      const { flow, force } = w.aero();
      assert.ok(Math.abs(flow[0]! - u) < 1e-10);
      assert.equal(flow[1], 7);
      assert.deepEqual([...flow], w.windAt(...p));
      assert.ok(Math.abs(w.airDensityAt(...p) - (1 + weight)) < 1e-10);
      assert.ok(Math.abs(force[0]! - .5 * (1 + weight) * u * u) < 1e-8);
      return force[0]!;
    };
    let last = cross(99);
    for (let x = 100; x <= 150; x++) {
      const next = cross(x);
      assert.ok(last >= next && last - next < 24);
      last = next;
    }
    const saved = driver.save();
    const finish = () => Array.from({ length: 51 }, (_, i) => cross(151 + i));
    const forces = finish();
    driver.load(saved);
    assert.deepEqual(w.windAt(...p), [25, 7, 0]);
    assert.equal(w.airDensityAt(...p), 1.5);
    for (const blendM of [-1, 201, NaN]) {
      assert.throws(() => driver.step(() => [{ ...at(150), blendM }]), RangeError);
    }
    assert.throws(() => driver.step(() => [], driver.tick + 10), RangeError);
    assert.equal(driver.tick, saved.tick);
    assert.deepEqual(w.windAt(...p), [25, 7, 0]);
    assert.deepEqual(finish(), forces);
    driver.step(() => [at(150)]);
    assert.equal(w.airDensityAt(...p), (2 + fallback) / 2);
    assert.deepEqual(w.windAt(...p), [21.5, 7, 0]);
    driver.step(() => []);
    assert.deepEqual(w.windAt(...p), [8, 7, 0]);
    assert.equal(w.airDensityAt(...p), fallback);
    driver.load({ world: saved.world, tick: saved.tick, previous: saved.previous.slice(0, 9) });
    assert.deepEqual(w.windAt(...p), [35, 7, 0], 'old saves retain a hard edge');
    w.step();
    assert.deepEqual(w.windAt(...p), [8, 7, 0], 'ordinary steps leave regional air');
    assert.deepEqual([...w.aero().flow], w.windAt(...p));
  } finally { w.free(); }
});

test('a regional jet, gust, thermal, vortex and rotor all reach the same station in a vacuum world', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setAir(0, 0, [50, 0, 0], 340);
    b.setWeather({ east: 4, north: 0, gust: .5, seed: 91 });
    b.setThermal({ base: [0, 0, 0], radius: 20, rise: 7 });
    b.setVortex({ base: [-8, 0, 0], radius: 28, speed: 30, east: 10 });
    for (const y of [11, 12, 10, 9]) b.addNode(0, y, 0, 0, 0);
    b.addThruster(0, 1, 2000);
    b.setThrottle(0, 1);
    b.setStream(0, { radius: 1, reach: 10, craft: { first: 0, count: 2 } });
    b.addAeroElement(1, [1, 1, 0, 1, 0]);
    b.addAeroNode(0, 2, 1);
    b.setAeroFrame(0, [3, 2]);
    assert.equal(w.apply(b).rejected, 0);
    const driver = new RegionalAir(w);
    const centre = [0, 10, 0] as const;
    const sample = planetAir(giant)([0, giant.radiusM, 0], giantWind(0, [], 100));
    const at = () => [{ centre, radiusM: 20, sample }];
    driver.step(at);
    const saved = driver.save();
    const run = () => Array.from({ length: 20 }, () => {
      const wind = w.windAt(...centre);
      driver.step(at);
      assert.deepEqual([...w.aero().flow], wind);
      assert.ok(wind[0] > 90 && wind[1] < -20 && wind[2] > 0);
      return wind;
    });
    const track = run();
    assert.notDeepEqual(track[0], track.at(-1));
    driver.load(saved);
    assert.deepEqual(run(), track);
  } finally { w.free(); }
});

test('a free probe crosses the reference pressure and drifts with the jet in 20 seconds', t => {
  function drop(jetMS: number, blendM?: number) {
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
      const pocket = { centre: [0, 0, 0] as const, radiusM: 350, blendM: blendM ?? 0,
        sample: read([0, r, 0], giantWind(0, [], 60)) };
      let pressure = 0;
      const at = (seconds: number) => {
        const p = w.positions();
        const centre = [(p[0]+p[3])/2, (p[1]+p[4])/2, (p[2]+p[5])/2] as const;
        const sample = read([centre[0], centre[1] + r, centre[2]], giantWind(seconds, [], jetMS));
        assert.ok(sample.pressurePa >= pressure);
        pressure = sample.pressurePa;
        const nearby = { centre, radiusM: 5, sample };
        return blendM !== undefined ? [pocket, nearby] : [nearby];
      };
      let previous = 0, maxChange = 0, peak = 0;
      for (let i = 0; i < 1200; i++) {
        driver.step(at);
        if (blendM === undefined) continue;
        const force = w.aero().force[0]!;
        maxChange = Math.max(maxChange, Math.abs(force - previous));
        peak = Math.max(peak, force);
        previous = force;
      }
      if (blendM !== undefined) {
        t.diagnostic(`${blendM} m edge, peak ${peak.toFixed(1)} N, largest step ${maxChange.toFixed(1)} N`);
        assert.ok(peak > 100);
      }
      assert.ok(pressure > giant.pressurePa);
      const p = w.positions();
      return { drift: (p[0] + p[3]) / 2, maxChange };
    } finally { w.free(); }
  }
  assert.ok(Math.abs(drop(0).drift) < .01);
  assert.ok(drop(100).drift > 300);
  const abrupt = drop(0, 0), blended = drop(0, 150);
  assert.ok(blended.drift > 10 && blended.maxChange < abrupt.maxChange / 10);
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

test('local warp keeps gust phase, vortex arrival, edits and reload on the same tick as normal steps', t => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setTerrain(2, 2, -20, -20, 150, .8);
    b.setAir(1, 0, [0, 0, 0], 340);
    b.setSleeping('park');
    for (const i of [0, 1]) {
      b.addNode(0, 1, i * 100, 1, 1);
      b.addNode(0, 1, i * 100 - 1, 0, 0);
      b.addAeroElement(1, [1, 1, 0, 1, 0]);
      b.addAeroNode(i, 2 * i, 1);
      b.setAeroFrame(i, [2 * i + 1, 2 * i]);
    }
    assert.equal(w.apply(b).rejected, 0);
    const air = new RegionalAir(w);
    for (let i = 0; i < 110; i++) air.step(() => []);
    const parked = () => w.snapshot().nodeFlags.every((f, i) => i % 2 || (f & NODE_PARKED));
    assert.ok(parked());
    b.clear();
    b.setWeather({ east: .1, north: 0, gust: .5, seed: 77 });
    b.setThermal({ base: [80, 0, 0], radius: 20, rise: 10 });
    b.setVortex({ base: [-1213, 0, 0], radius: 30, speed: 25, east: 60 });
    assert.equal(w.apply(b).rejected, 0);
    const start = air.save();
    const wind = () => [w.windAt(0, 1, 0), w.windAt(80, 40, 0)];
    const run = (warp: boolean) => {
      const before = w.stepCount;
      while (parked() && air.tick < 2000) {
        if (warp) air.warpLocal(2000);
        else air.step(() => []);
      }
      const tick = air.tick - 1;
      assert.equal(tick, start.tick + 1183);
      assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => [e.index, e.value]), [[0, WAKE_WIND]]);
      const steps = Number(w.stepCount - before);
      for (let i = 0; i < 20; i++) warp ? air.warpLocal(2000) : air.step(() => []);
      assert.equal(air.tick, tick + 21);
      assert.ok(w.snapshot().nodeFlags[2]! & NODE_PARKED);
      return { steps, hash: w.stateHash, state: { tick, wind: wind(), pose: w.positions().slice() } };
    };
    const normal = run(false);
    air.load(start);
    const warped = run(true);
    assert.deepEqual(warped.state, normal.state);
    assert.equal(warped.steps, 1);
    t.diagnostic(`Native vortex tick ${warped.state.tick}, ${normal.steps} steps normally, ${warped.steps} with warp`);
    air.load(start);
    air.warpLocal(713);
    assert.equal(air.tick, 713);
    const cut = air.save();
    const gust = wind();
    assert.equal(gust[1]![1], 10);
    const resumed = run(true);
    assert.deepEqual(resumed.state, normal.state);
    air.load(cut);
    assert.deepEqual(wind(), gust);
    assert.deepEqual(run(true), resumed);

    air.load(cut);
    assert.throws(() => air.load({ ...cut, weatherSkip: 714 }), RangeError);
    assert.throws(() => air.step(() => [], 900), RangeError);
    assert.throws(() => air.warpLocal(900, {
      at: s => s === 713 / 60 ? [] : [{ centre: [0, 0, 0], radiusM: -1, sample: planetAir(giant)([0, giant.radiusM, 0], giantWind(0, [])) }],
      stop: (_, through) => ({ tick: through, swept: 0 }),
    }), RangeError);
    assert.equal(air.tick, 713);
    assert.deepEqual(wind(), gust);
    // A replacement starts now, even after a jump. The whole footprint
    // passes station 1 between adjacent samples with no impulse.
    b.clear();
    b.setWeather(null);
    b.setVortex({ base: [-802, 0, 100], radius: .2, speed: 20, east: 240 });
    assert.equal(w.apply(b).rejected, 0);
    air.warpLocal(2000);
    assert.equal(air.tick, 914);
    assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.index), [2]);
    assert.ok(w.aero().force.every(f => f === 0));
    air.load(cut);
    b.clear();
    b.setWeather({ east: 20, north: 0, gust: 1 });
    assert.equal(w.apply(b).rejected, 0);
    air.warpLocal(2000);
    assert.equal(air.tick, 714);
    assert.ok(!parked());
  } finally { w.free(); }
});

test('a solid without nodes blocks both air clocks until it rests', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setSleeping('park');
    b.addSolid([{ kind: 'box', half: [10, .5, 10], at: [0, -.5, 0] }], { fixed: true });
    const sphere = b.addSolid([{ kind: 'sphere', radius: 1, at: [0, 4, 0], mass: 10 }]);
    const made = w.apply(b);
    assert.equal(made.rejected, 0);
    const y = () => w.bodies().centre[3 * made.results[sphere]! + 1]!;
    assert.equal(w.nodeCount, 0);
    const air = new RegionalAir(w);
    air.step(() => []);
    const field = stormRegions(giant, [0, 0, 0], [], [], 0);
    air.warp(field, 1000);
    air.warpLocal(1000);
    assert.equal(air.tick, 3);
    assert.ok(y() < 4 && y() > 3);
    for (let i = 0; i < 300 && air.tick < 1000; i++) air.warpLocal(1000);
    assert.equal(air.tick, 1000);
    assert.ok(Math.abs(y() - 1) < .01);

    // No approaching storm. A quiet horizon can exceed the 32-bit tick
    // range and must still preserve the eight-second gust cycle.
    b.clear();
    b.setWeather({ east: .1, north: 0, gust: .5 });
    assert.equal(w.apply(b).rejected, 0);
    const wind = w.windAt(0, 1, 0);
    const end = 1000 + 480 * 10_000_000;
    air.warpLocal(end);
    assert.equal(air.tick, end);
    assert.deepEqual(w.windAt(0, 1, 0), wind);
    const saved = air.save();
    air.warpLocal(end + 120);
    assert.notDeepEqual(w.windAt(0, 1, 0), wind);
    air.load(saved);
    assert.deepEqual(w.windAt(0, 1, 0), wind);
  } finally { w.free(); }
});

function stations(w: World) {
  const r = giant.radiusM;
  const b = new CommandBatch();
  b.setPlanet({ centre: [0, 0, 0], radius: r, g0: 9.81 });
  b.setPlanetGround(.8);
  b.setAir(1, 0, [0, 0, 0], 340);
  b.setSleeping('park');
  const sites = Array.from({ length: 128 }, (_, i) => {
    const angle = i * Math.PI / 64;
    const x = (r + 1) * Math.sin(angle), y = (r + 1) * Math.cos(angle);
    b.addNode(x, y, 0, 1, 1);
    b.addNode(x, y, -1, 0, 0);
    b.addAeroElement(1, [1, 1, 0, 1, 0]);
    b.addAeroNode(i, 2*i, 1);
    b.setAeroFrame(i, [2*i + 1, 2*i]);
    return [x, y, 0] as const;
  });
  assert.equal(w.apply(b).rejected, 0);
  return sites;
}

test('moving one density region checks both ends among parked sites after reload', () => {
  const w = new World(core);
  try {
    const sites = stations(w);
    const driver = new RegionalAir(w);
    const sample = { ...planetAir(giant)(sites[0]!, giantWind(0, [], 0)), densityKgM3: 2 };
    const at = (i: number) => ({ centre: sites[i]!, radiusM: 50, sample });
    const rows = (i: number) => [at(3), at(i), at(77)];
    for (let i = 0; i < 110; i++) driver.step(() => rows(65).map(row => ({ ...row, radiusM: 40 })));
    driver.step(() => rows(65)); // Build the index without changing any local gas.
    assert.ok(w.snapshot().nodeFlags.every((f, i) => i % 2 || (f & NODE_PARKED)));
    const saved = driver.save();
    const run = () => {
      driver.step(() => rows(1));
      const wakes = w.events().filter(e => e.kind === EVENT_UNPARK);
      assert.deepEqual(wakes.map(e => [e.index, e.value]), [[2, WAKE_WIND], [130, WAKE_WIND]]);
      return w.stateHash;
    };
    const first = run();
    driver.load(saved);
    assert.equal(run(), first);
    driver.load(saved);
    const edit = new CommandBatch();
    edit.setVortex({ base: sites[96]!, radius: 8, speed: 60 });
    assert.equal(w.apply(edit).rejected, 0);
    driver.step(() => rows(65));
    assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.index), [192]);
  } finally { w.free(); }
});

test('a drifting climate window crosses a parked station between calm endpoints', t => {
  const w = new World(core);
  try {
    stations(w);
    const air = new RegionalAir(w);
    const r = giant.radiusM + 1;
    const site = (a: number, drift: number) => ({
      centre: [r * Math.sin(a), r * Math.cos(a), 0] as const, drift, radiusM: 1050, blendM: 500,
    });
    const base = { column: giant, storms: [], jetMS: 0 };
    const timeline = () => stormTimeline([0, 0, 0], [
      { ...base, tick: 0, sites: [site(-.0005, .00001)] },
      // Cancel the approach to station 0. Cross station 64 going west.
      { ...base, tick: 1800, sites: [site(-Math.PI + .0005, -.00001)], jetMS: 12 },
    ]);
    const field = timeline();
    for (let i = 0; i < 110; i++) air.step(field.at);
    assert.ok(w.snapshot().nodeFlags.every((f, i) => i % 2 || (f & NODE_PARKED)));
    const saved = air.save();
    const until = 6500;
    const run = (warp: boolean) => {
      const start = w.stepCount;
      const forecast = timeline();
      while (air.tick < until) {
        air.warp(forecast, warp ? until : air.tick + 1);
        const wakes = w.events().filter(e => e.kind === EVENT_UNPARK);
        if (!wakes.length) continue;
        assert.deepEqual(wakes.map(e => [e.index, e.value]), [[128, WAKE_WIND]]);
        const wake = air.tick - 1;
        const steps = Number(w.stepCount - start);
        assert.equal(wake, 4711);
        for (let i = 0; i < 12; i++) air.warp(forecast, warp ? until : air.tick + 1);
        assert.equal(air.tick, wake + 13);
        return { steps, wake, pose: w.positions().slice(), hash: w.stateHash };
      }
      assert.fail('skipped a moving site');
    };
    const normal = run(false);
    air.load(saved);
    const jumped = run(true);
    t.diagnostic(`Moving site wake ${jumped.wake}, normal ${normal.steps} steps, warp ${jumped.steps}`);
    assert.ok(jumped.steps <= 4);
    assert.deepEqual(jumped.pose, normal.pose);
    air.load(saved);
    assert.deepEqual(run(true), jumped);
    air.load(saved);
    air.warp(field, until);
    assert.equal(air.tick, 1800);
    const cut = air.save();
    const after = run(true);
    air.load(cut);
    assert.deepEqual(run(true), after);
    assert.deepEqual(after.pose, jumped.pose);
  } finally { w.free(); }
});

test('revisions replace a track, resolve relative sweeps and keep exact late dates', () => {
  const origin = [3, -giant.radiusM, 8] as const;
  const site = { centre: [3, 0, 8] as const, radiusM: 300, drift: .01 };
  const fast = { ...storm, radius: .00001, drift: 0, longitude: .01 * (100.5 / 60) };
  const base = { column: giant, sites: [site], storms: [fast], jetMS: 0 };
  const moving = stormRegions(giant, origin, [site], [fast], 0);
  assert.deepEqual(moving.stop(100, 100), { tick: 100, swept: 1 });
  assert.deepEqual(moving.stop(0, 250, () => true), { tick: 250, swept: 0 });
  assert.deepEqual(moving.stop(0, 250, () => false), { tick: 0, swept: 0 });
  // A load just behind the starting point shouldn't limit forward travel.
  const behind = (x: number, y: number, z: number, radius: number) =>
    Math.hypot(x + 497, y, z - 8) > radius;
  assert.equal(moving.stop(0, 60, behind).tick, 60);
  const edit = stormTimeline(origin, [{ ...base, tick: 0 }, { ...base, tick: 60, sites: [] }]);
  assert.equal(edit.at(.999)[0].radiusM, 300);
  assert.equal(edit.at(1).length, 0);
  const tick = 2 ** 52 + 11;
  const field = stormTimeline(origin, [
    { ...base, tick: 0, storms: [] }, { ...base, tick }, { ...base, tick: tick + 101, sites: [] },
  ]);
  assert.equal(field.stop(0, 400).tick, 0, 'no clearance proof');
  assert.equal(field.stop(tick - 3, tick + 200, () => true).tick, tick - 1);
  assert.deepEqual(field.stop(tick, tick + 200, () => true), { tick: tick + 100, swept: 1 });
  assert.deepEqual(field.stop(tick + 101, tick + 200), { tick: tick + 200, swept: 0 });
  assert.deepEqual(field.atTick(tick)[0].centre, site.centre);
  const centre = field.atTick(tick + 60)[0].centre;
  assert.ok(Math.abs(centre[0] - 3 - giant.radiusM * Math.sin(.01)) < 1e-7);
  assert.equal(field.atTick(tick + 101).length, 0);
  assert.throws(() => stormTimeline(origin, []), RangeError);
  assert.throws(() => stormTimeline(origin, [0, 5, 5].map(tick => ({ ...base, tick }))), RangeError);
  assert.throws(() => stormRegions(giant, origin, [{ ...site, drift: NaN }], []), RangeError);
});

test('forecasts use shifted sample directions, ignore vacuum and cover simultaneous fast crossings', () => {
  const r = giant.radiusM;
  const sites = Array.from({ length: 32 }, (_, i) => ({
    centre: [3, i === 0 ? 300000 : i === 1 || i === 31 ? 0 : -2*r, 8] as const, radiusM: 5,
  }));
  const origin = [3, -r, 8] as const;
  const fast = { ...storm, radius: .00001, drift: -.01, longitude: .01 * (100.5 / 60) };
  const forecast = stormRegions(giant, origin, sites, [fast], 0);
  assert.deepEqual(forecast.at(100 / 60), forecast.at(101 / 60));
  assert.deepEqual(forecast.stop(0, 99), { tick: 99, swept: 0 });
  assert.deepEqual(forecast.stop(0, 5000), { tick: 100, swept: 0x80000002 });
  assert.deepEqual(forecast.stop(100, 100), { tick: 100, swept: 0x80000002 });
  assert.deepEqual(forecast.stop(101, 5000), { tick: 5000, swept: 0 });
});

test('storm missed by both endpoints wakes only the exposed hopper, including after restore', t => {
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
    setup.setAir(0, 0, [0, 0, 0], 340);
    setup.setSleeping('park');
    assert.equal(w.apply(CommandBatch.fromBytes(fleet.bytes())).rejected, 0);
    assert.equal(w.apply(setup).rejected, 0);
    const column: AirColumn = { ...giant, radiusM: r, gravityMS2: 9.81, gasConstant: 287, layers: [[0, 285], [3000, 265]] };
    const sites = [-1, 1].map(sign => ({ centre: [0, sign * r, 0] as const, radiusM: 50 }));
    const field = (tracks: Storm[], jet = 0) => stormRegions(column, [0, 0, 0], sites, tracks, jet);
    const later = { ...storm, longitude: Math.PI + 1.4, drift: -.01 };
    const forecast = field([later, storm]);
    const { at } = forecast;
    const driver = new RegionalAir(w);
    const flags = () => w.snapshot().nodeFlags;
    const parked = (f: number) => (f & NODE_PARKED) !== 0;
    for (let i = 0; i < 600 && !flags().every(parked); i++) driver.step(at);
    assert.ok(flags().every(parked));
    const saved = driver.save();
    const end = 120 * 60;
    assert.deepEqual(at(saved.tick / 60), at(end / 60));
    const run = (warp: boolean) => {
      const start = w.stepCount;
      while (driver.tick < end) {
        if (warp) driver.warp(forecast, end);
        else driver.step(at);
        if (w.events().some(e => e.kind === EVENT_UNPARK)) break;
      }
      const steps = Number(w.stepCount - start);
      const wake = driver.tick - 1;
      assert.ok(wake >= 5400 && wake <= 5401);
      if (warp) assert.ok(steps <= 3);
      assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.value), [WAKE_WIND]);
      assert.ok(flags().every((f, i) => parked(f) === (i >= w.nodeCount / 2)));
      for (let i = 0; i < 60; i++) {
        if (warp) driver.warp(forecast, end);
        else driver.step(at);
      }
      assert.equal(driver.tick, wake + 61);
      assert.ok(flags().slice(w.nodeCount / 2).every(parked));
      return { wake, steps, pose: w.positions().slice(), hash: w.stateHash };
    };
    const normal = run(false);
    driver.load(saved);
    const first = run(true);
    t.diagnostic(`Wake tick ${first.wake}, ${normal.steps} steps normally, ${first.steps} with warp`);
    assert.equal(first.wake, normal.wake);
    assert.deepEqual(first.pose, normal.pose);
    driver.load(saved);
    assert.equal(driver.tick, saved.tick);
    assert.deepEqual(run(true), first);

    // A forecast can change while every station is still calm. Replace
    // the approaching storm with a reverse track at the far hopper.
    const base = { column, sites, jetMS: 0, storms: [storm], tick: 0 };
    const change = 1901;
    const reverse = { ...later, longitude: Math.PI + .2 };
    const revised = stormTimeline([0, 0, 0], [base, { ...base, tick: change, storms: [reverse] }]);
    const revisedRun = (warp: boolean) => {
      driver.load(saved);
      while (driver.tick < end) {
        driver.warp(revised, warp ? end : driver.tick + 1);
        if (!w.events().some(e => e.kind === EVENT_UNPARK)) continue;
        assert.ok(flags().every((f, i) => parked(f) === (i < w.nodeCount / 2)));
        return driver.tick - 1;
      }
      assert.fail('missed revised track');
    };
    const revisedWake = revisedRun(false);
    assert.ok(revisedWake === change + 600 || revisedWake === change + 601);
    assert.equal(revisedRun(true), revisedWake);

    // A pressure change lasting just one tick must reach both vehicles.
    const pulse = stormTimeline([0, 0, 0], [base,
      { ...base, tick: change, column: { ...column, pressurePa: 80000 } },
      { ...base, tick: change + 1 },
    ]);
    driver.load(saved);
    driver.warp(pulse, end);
    assert.equal(driver.tick, change);
    driver.warp(pulse, end);
    assert.equal(driver.tick, change + 1);
    assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.value), [WAKE_WIND, WAKE_WIND]);

    // No moving storm can reach either site during this whole interval.
    driver.load(saved);
    driver.warp(field([{ ...storm, latitude: 1 }, { ...storm, drift: 0 }]), 60 * 86400);
    assert.equal(driver.tick, 60 * 86400);
    assert.ok(flags().every(parked));
    // A changed climate, a queued force and a live body must not be skipped.
    driver.load(saved);
    driver.warp(field([], 20), end);
    assert.equal(driver.tick, saved.tick + 1);
    assert.ok(!flags().every(parked));
    driver.load(saved);
    const push = new CommandBatch();
    push.addForce(0, 100, 0, 0);
    assert.equal(w.apply(push).rejected, 0);
    driver.warp(forecast, end);
    assert.equal(driver.tick, saved.tick + 1);
    assert.ok(!flags().every(parked));
    driver.warp(forecast, end);
    assert.equal(driver.tick, saved.tick + 2);

    // Cross only the far site between two adjacent samples at the seam.
    const fast = field([{ ...later, radius: .00001, longitude: -Math.PI + .01 * (900.5 / 60) }]);
    assert.deepEqual(fast.at(15), fast.at(901 / 60));
    for (const warp of [true, false]) {
      driver.load(saved);
      while (driver.tick <= 900) driver.warp(fast, warp ? end : driver.tick + 1);
      assert.equal(driver.tick, 901);
      assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.value), [WAKE_WIND]);
      assert.ok(flags().every((f, i) => parked(f) === (i < w.nodeCount / 2)));
      assert.ok(w.aero().force.every(f => f === 0));
    }
    // Restore the regional gas before editing local weather. Neither an
    // immediate edit nor a later crossing can rely on the vacuum fallback.
    for (const moving of [false, true]) {
      driver.load(saved);
      const b = new CommandBatch();
      b.setVortex({ base: [moving ? -100 : 0, r, 0], radius: 30, speed: 30, east: moving ? 60 : 0 });
      assert.equal(w.apply(b).rejected, 0);
      let steps = 0;
      while (flags().every(parked) && steps < 100) {
        const before: number = driver.tick;
        driver.warp(forecast, end);
        assert.equal(driver.tick, before + 1);
        steps++;
      }
      assert.ok(moving ? steps > 60 && steps < 90 : steps === 1);
      assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.value), [WAKE_WIND]);
      assert.ok(flags().every((f, i) => parked(f) === (i >= w.nodeCount / 2)));
      const pose = w.positions().slice();
      driver.load(saved);
      assert.equal(w.apply(b).rejected, 0);
      driver.warpLocal(end, forecast);
      assert.equal(driver.tick, saved.tick + steps);
      assert.deepEqual(w.positions(), pose);
      assert.deepEqual(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => e.value), [WAKE_WIND]);
    }
    // The regional seam sweep wins over a later local arrival.
    driver.load(saved);
    const local = new CommandBatch();
    local.setVortex({ base: [-2000, r, 0], radius: 30, speed: 30, east: 60 });
    assert.equal(w.apply(local).rejected, 0);
    while (driver.tick <= 900) driver.warpLocal(end, fast);
    assert.equal(driver.tick, 901);
    assert.ok(flags().every((f, i) => parked(f) === (i < w.nodeCount / 2)));
  } finally { w.free(); }
});
