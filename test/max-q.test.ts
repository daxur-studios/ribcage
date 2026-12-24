import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, STEP_SECONDS } from '../src/index.ts';
import { centre, duration, fuel, launches, n, type Flight } from '../web/max-q-trial.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

test('Max Q, a stuck valve, shear and a reduced-thrust control on the same hollow rocket', () => {
  const progress = new Checkpoints(5, 'flight');
  const trial = launches(core);
  let result = trial.next(), label = '';
  while (!result.done) {
    const { name, seconds } = result.value;
    if (label !== name) progress.next(label = name);
    heartbeat(seconds);
    result = trial.next();
  }
  const { craft, flights } = result.value;
  const [normal, leak, shear, reduced] = flights;
  // Track a material point every step, relative to its own ring. A final
  // orientation alone could miss whole revolutions. After the gust or
  // buckling starts there is no longer any reason to expect symmetry.
  for (const flight of flights) {
    let maxRoll = 0;
    for (const { points, wind, yielded } of flight.frames) {
      if (wind || yielded) break;
      const ring = 3, first = 3 * ring * n;
      const x = points[first] - centre(points, ring, 0);
      const z = points[first + 2] - centre(points, ring, 2);
      maxRoll = Math.max(maxRoll, Math.abs(Math.atan2(z, x)) * 180 / Math.PI);
    }
    console.log(flight.name, 'peak calm roll (degrees)', maxRoll,
      'peak Q, yield, break (steps)', flight.peak, flight.yieldAt, flight.breakAt);
    assert.ok(maxRoll < 0.1, flight.name + ' rolled under axial thrust');
  }
  const last = (flight: Flight) => flight.frames.at(-1)!;
  assert.equal(craft.compartments.length, 1);
  assert.equal(craft.thrusters.length, 12);
  for (const flight of flights) {
    const { frames, peak } = flight;
    assert.deepEqual(frames[28 * 60], normal.frames[28 * 60]);
    assert.ok(frames[0].q < 0.001 && frames[0].fuelKg < fuel);
    assert.ok(peak > 27 * 60 && peak < frames.length - 1);
    for (const f of frames) {
      assert.ok(f.points.every(Number.isFinite) && Number.isFinite(f.g));
      assert.ok(f.inside >= 0 && f.outside > 0 && f.fuelKg > 0 && f.gasKg > 0);
      assert.equal(f.q, 0.5 * f.density * f.speed ** 2 / 1000);
    }
  }
  for (const safe of [normal, reduced]) {
    assert.equal(safe.frames.length * STEP_SECONDS, duration);
    assert.equal(safe.yieldAt, -1);
    assert.equal(safe.breakAt, -1);
    assert.ok(last(safe).altitude > 14000);
  }
  const high = normal.frames[normal.peak];
  assert.ok(high.q > 66 && high.q < 67 && high.altitude > 8000 && high.altitude < 9500);
  assert.ok(high.q > last(normal).q && high.g < last(normal).g && high.speed < last(normal).speed);
  assert.ok(high.inside - high.outside > 45);
  const open = leak.frames.findIndex(f => f.venting);
  assert.deepEqual(leak.frames[open - 1], normal.frames[open - 1]);
  assert.ok(leak.frames[open].altitude > 7100);
  assert.ok(open < leak.yieldAt && leak.yieldAt < leak.peak && leak.peak < leak.breakAt);
  const weak = leak.frames[leak.peak];
  assert.ok(Math.abs(weak.q - high.q) < 0.1 && Math.abs(weak.g - high.g) < 0.05);
  assert.ok(weak.inside - weak.outside < 1 && weak.compression > 1 && high.compression < 0.8);
  assert.ok(last(leak).span < 10.5 && last(leak).broken > 0);
  assert.ok(last(reduced).venting && last(reduced).throttle === 0.8 && last(reduced).fuelKg > last(normal).fuelKg);
  const cut = reduced.frames.findIndex((f, i) => f.throttle !== normal.frames[i].throttle);
  assert.deepEqual(reduced.frames[cut - 1], normal.frames[cut - 1]);
  assert.ok(reduced.frames[cut].altitude > 6000 && cut < open);
  assert.ok(reduced.frames[normal.peak].inside - reduced.frames[normal.peak].outside < 1);
  assert.ok(reduced.frames[reduced.peak].q < weak.q);
  const gust = shear.frames.findIndex(f => f.wind > 0);
  assert.deepEqual(shear.frames[gust - 1], normal.frames[gust - 1]);
  assert.ok(shear.frames[shear.peak].wind > 75 && shear.peak < shear.yieldAt && shear.yieldAt < shear.breakAt);
  const bent = shear.frames[shear.yieldAt];
  assert.ok(!bent.venting && bent.inside - bent.outside > 45 && last(shear).broken > 0);
});
