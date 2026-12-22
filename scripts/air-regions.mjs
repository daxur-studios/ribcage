// Plan 034. Whole fixed steps including the host climate sample and transfer.
// Pin the same 1,000 stations on a giant to exclude motion and contact cost.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CommandBatch, Core, World } from '../src/index.ts';
import { planetAir, RegionalAir } from '../src/planet-air.ts';
import { giantWind } from '../src/giant-wind.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const r = 70_000_000;
const sample = planetAir({ radiusM: r, gravityMS2: 25, gasConstant: 3600, gamma: 1.4,
  pressurePa: 100000, layers: [[-50000, 300], [0, 160], [300000, 120]] });
const storms = Array.from({ length: 24 }, (_, i) => ({
  latitude: .04 * Math.sin(i), longitude: i * Math.PI / 12, drift: (i % 2 ? 1 : -1) * .000002,
  radius: i ? .05 : .16, swirlMS: i % 2 ? -80 : 120, riseMS: 30,
}));
const points = Array.from({ length: 32 }, (_, i) => {
  const a = i * Math.PI / 16;
  return [r * Math.sin(a), r * Math.cos(a), 0];
});
const b = new CommandBatch();
b.setPlanet({ centre: [0, 0, 0], radius: r, g0: 25 });
b.setAir(.17, 0, [100, 0, 0], 900);
for (let i = 0; i < 1000; i++) {
  const [x,y,z] = points[i % points.length];
  b.addNode(x, y, z, 0, 0);
  b.addNode(x - 1, y, z, 0, 0);
  b.addAeroElement(1, [1, 1, 0, 1, 0]);
  b.addAeroNode(i, i * 2, 1);
  b.setAeroFrame(i, [i * 2 + 1, i * 2]);
}

const cases = [0, 1, 8, 32].map(n => ({ n, times: [], forces: null }));
let done = 0;
for (let pass = 0; pass < 4; pass++) for (const row of pass % 2 ? [...cases].reverse() : cases) {
  console.log(JSON.stringify({ type: 'progress', done: done++, total: 16, unit: 'runs',
    message: row.n + ' regions, pass ' + pass }));
  const w = new World(core);
  try {
    assert.equal(w.apply(b).rejected, 0);
    const driver = new RegionalAir(w);
    const centres = points.slice(0, row.n);
    const at = seconds => {
      const wind = giantWind(seconds, storms);
      return centres.map(centre => ({ centre, radiusM: 1000, sample: sample(centre, wind) }));
    };
    for (let i = 0; i < 240; i++) {
      const start = performance.now();
      if (row.n) driver.step(at);
      else w.step();
      const elapsed = performance.now() - start;
      if (pass) row.times.push(elapsed);
    }
    const { force, flow } = w.aero();
    const regions = at(239 / 60);
    for (let i = 0; i < 1000; i++) {
      const expected = regions[i % 32]?.sample.wind ?? [100, 0, 0];
      for (let k = 0; k < 3; k++) assert.ok(flow[3*i+k] === expected[k]);
    }
    row.forces ??= force.slice();
    assert.deepEqual(force, row.forces);
  } finally { w.free(); }
}
for (const { n, times } of cases) {
  times.sort((a,b) => a-b);
  const ms = q => times[Math.floor(times.length*q)].toFixed(3);
  console.log(n, 'regions, median / p95 ms', ms(.5), ms(.95));
}
