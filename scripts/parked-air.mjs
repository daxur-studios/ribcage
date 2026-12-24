// Plan 034. Run with release Wasm in an exclusive slot. Optionally pass
// a pre-change Wasm path to alternate the builds and check identical results,
// --storms for regional storms, --sites for a drifting region, --local
// for a native vortex following the equator.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CommandBatch, Core, World } from '../src/index.ts';
import { EVENT_UNPARK, NODE_PARKED, WAKE_WIND } from '../src/core.ts';
import { RegionalAir } from '../src/planet-air.ts';
import { stormRegions, stormTimeline } from '../src/giant-wind.ts';

const paths = [new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)];
const moving = process.argv[2] === '--sites';
const local = process.argv[2] === '--local';
const storms = local || moving || process.argv[2] === '--storms';
if (!storms && process.argv[2]) paths.unshift(process.argv[2]);
const builds = await Promise.all(paths.map(async path => Core.load(readFileSync(path))));
const radius = 70_000_000;
const counts = [1000, 4000];
const passes = 4;
let done = 0;
function progress(message) {
  console.log(JSON.stringify({ type: 'progress', done: done++, total: counts.length * (1 + builds.length * passes),
    unit: 'runs', message }));
}

function setup(count, points) {
  const b = new CommandBatch();
  b.setPlanet({ centre: [0, 0, 0], radius, g0: 9.81 });
  b.setPlanetGround(.8);
  b.setAir(1, 0, [0, 0, 0], 340);
  b.setSleeping('park');
  for (let i = 0; i < count; i++) {
    const [x, y, z] = points[i];
    b.addNode(x, y, z, 1, 1);
    b.addNode(x, y, z - 1, 0, 0);
    b.addAeroElement(1, [1, 1, 0, 1, 0]);
    b.addAeroNode(i, 2*i, 1);
    b.setAeroFrame(i, [2*i+1, 2*i]);
  }
  const w = new World(builds[0]);
  try {
    assert.equal(w.apply(b).rejected, 0);
    const air = new RegionalAir(w);
    for (let i = 0; i < 110; i++) air.step(() => []);
    checkRest(w);
    return air.save();
  } finally { w.free(); }
}

function checkRest(w) {
  assert.ok(w.snapshot().nodeFlags.every((f, i) => i % 2 || (f & NODE_PARKED)));
}

function measureStorms(count, points, saved) {
  const w = new World(builds[0]);
  try {
    const air = new RegionalAir(w);
    air.load(saved);
    const drift = 2 * Math.PI / 172800;
    // Short, low-energy passages. Each station should come to rest
    // before the next encounter so the parked index rebuilds each time.
    const tracks = Array.from({ length: 17 }, (_, i) => ({
      latitude: 0, longitude: i * 2 * Math.PI / 17, drift, radius: drift * .1, swirlMS: 1, riseMS: 0,
    }));
    const column = {
      radiusM: radius, gravityMS2: 9.81, pressurePa: 100000, gasConstant: 287,
      gamma: 1.4, layers: [[0, 285], [3000, 265]],
    };
    // One window moves through 24 stations per revision. Reverse the
    // breeze between passes while the window is in an empty gap.
    const spacing = 2 * Math.PI / count;
    const rate = 1000 / radius;
    const forecast = moving ? stormTimeline([0, 0, 0], Array.from({ length: passes }, (_, i) => {
      const tick = Math.round(i * 24 * spacing / rate * 60);
      const a = spacing / 2 + tick / 60 * rate;
      const centre = [(radius + 1) * Math.sin(a), (radius + 1) * Math.cos(a), 0];
      return { tick, sites: [{ centre, radiusM: 100, drift: rate }], column, storms: [], jetMS: i % 2 ? 1 : -1 };
    })) : stormRegions(column, [0, 0, 0], points.slice(0, 32).map(centre => ({ centre, radiusM: 100 })), tracks, 0);
    if (local) {
      const a = spacing / 2;
      const b = new CommandBatch();
      b.setVortex({ base: [radius * Math.sin(a), radius * Math.cos(a), 0], radius: 50, speed: 1, east: 500 });
      assert.equal(w.apply(b).rejected, 0);
    } else {
      for (let i = 0; i < 110; i++) air.step(forecast.at);
    }
    checkRest(w);
    const times = { jump: [], wake: [], live: [] };
    const start = air.tick;
    const deadline = start + 172800 * 60;
    let steps = 0;
    for (let pass = 0; pass < passes; pass++) {
      progress(count + ' parked, pass ' + pass);
      for (let j = 0; j < 24; j++) {
        for (let k = 0; k < 100; k++) {
          const before = air.tick;
          const t = performance.now();
          if (local) air.warpLocal(deadline);
          else air.warp(forecast, deadline);
          const ms = performance.now() - t;
          const wakes = w.events().filter(e => e.kind === EVENT_UNPARK);
          steps++;
          assert.ok(air.tick < deadline);
          if (pass) times[wakes.length ? 'wake' : air.tick > before + 1 ? 'jump' : 'live'].push(ms);
          if (!wakes.length) continue;
          assert.equal(wakes.length, 1);
          assert.equal(wakes[0].value, WAKE_WIND);
          if (local) assert.ok(air.tick > before + 1);
          if (moving || local) assert.equal((wakes[0].index / 2 * 337) % count, pass * 24 + j + 1);
          else assert.ok(wakes[0].index < 64);
          break;
        }
      }
    }
    assert.equal(times.wake.length, 72);
    if (moving) assert.ok(times.jump.length >= 72 && times.jump.length <= 144);
    else assert.equal(times.jump.length, local ? 0 : 72);
    console.log(count, 'parked, 96 crossings, climate ticks', air.tick - start, 'physics steps', steps);
    const total = Object.values(times).flat().reduce((sum, ms) => sum + ms, 0);
    console.log(count, 'mean ms per passage including return to rest', (total / times.wake.length).toFixed(3));
    for (const [name, samples] of Object.entries(times)) {
      if (!samples.length) continue;
      samples.sort((a,b) => a-b);
      const ms = q => samples[Math.floor(samples.length*q)].toFixed(4);
      console.log(count, name, samples.length, 'median / p95 ms', ms(.5), ms(.95));
    }
  } finally { w.free(); }
}

for (const count of counts) {
  progress('parking ' + count);
  // Scramble insertion order. Each site has exactly one surface station.
  const points = Array.from({ length: count }, (_, i) => {
    const a = (i * 337 % count) * 2 * Math.PI / count;
    return [(radius + 1) * Math.sin(a), (radius + 1) * Math.cos(a), 0];
  });
  const saved = setup(count, points);
  if (storms) {
    measureStorms(count, points, saved);
    continue;
  }
  const calm = { wind: [0, 0, 0], densityKgM3: 1, soundMS: 340 };
  const columns = points.slice(0, 32).map(centre => ({ centre, radiusM: 100, sample: calm }));
  const edits = points.slice(0, 160).map(base => {
    const b = new CommandBatch();
    b.setThermal({ base, radius: 40, rise: .1 });
    return b;
  });
  const rows = builds.map((core, i) => ({
    core, name: i === builds.length - 1 ? 'current' : 'previous', cold: [], edit: [], steady: [], moving: [],
  }));
  let reference;
  for (let pass = 0; pass < passes; pass++) for (const row of pass % 2 ? [...rows].reverse() : rows) {
    progress(count + ' ' + row.name + ' pass ' + pass);
    const w = new World(row.core);
    try {
      const air = new RegionalAir(w);
      air.load(saved);
      const timed = (times, fn) => {
        const start = performance.now();
        const result = fn();
        if (pass) times.push(performance.now() - start);
        return result;
      };
      // First query includes rebuilding the spatial index after a load.
      for (const [i, b] of edits.entries()) {
        assert.equal(timed(i ? row.edit : row.cold, () => w.apply(b)).rejected, 0);
      }
      const regions = columns.slice();
      for (let i = 0; i < 160; i++) {
        timed(row.steady, () => air.step(() => regions));
        regions[15] = { ...regions[15], centre: points[i + 32] };
        timed(row.moving, () => air.step(() => regions));
      }
      checkRest(w);
      const hash = w.stateHash;
      // Expose one site, then a second. Verify wake order across both builds.
      const wakes = [];
      for (const site of [54, 115]) {
        regions[15] = { ...regions[15], centre: points[site], sample: { ...calm, wind: [0, 0, 60] } };
        air.step(() => regions);
        wakes.push(w.events().filter(e => e.kind === EVENT_UNPARK).map(e => [e.index, e.value]));
      }
      assert.deepEqual(wakes, [[[108, WAKE_WIND]], [[230, WAKE_WIND]]]);
      const outcome = [hash, w.stateHash, wakes];
      reference ??= outcome;
      assert.deepEqual(outcome, reference);
    } finally { w.free(); }
  }
  console.log(count, 'parked, hashes and wakes', reference);
  for (const { name, cold, edit, steady, moving } of rows) {
    for (const [test, times] of Object.entries({ cold, edit, steady, moving })) {
      times.sort((a,b) => a-b);
      const ms = q => times[Math.floor(times.length*q)].toFixed(4);
      console.log(count, name, test, times.length, 'median / p95 ms', ms(.5), ms(.95));
    }
  }
}
progress('done');
