import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, STEP_SECONDS } from '../src/index.ts';
import { centre, duration, feedDuration, fuel, inlet, launches, liquidDensity, n, type Flight } from '../web/max-q-trial.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

function record(wet: boolean | 'feed') {
  const progress = new Checkpoints(wet ? 3 : 5, 'flight');
  const trial = launches(core, wet);
  let result = trial.next(), label = '';
  while (!result.done) {
    const { name, seconds } = result.value;
    if (label !== name) progress.next(label = name);
    heartbeat(seconds);
    result = trial.next();
  }
  return result.value;
}

test('low inlet pressure reduces real draw and exhaust, then cuts thrust with fuel remaining', () => {
  const { flights } = record('feed');
  const [regulated, bypass, limited] = flights;
  const a = limited.frames;
  const reduced = a.findIndex(f => f.throttle < f.requested);
  const trip = a.findIndex(f => f.tripped);
  assert.ok(reduced > 0 && reduced < trip && trip < bypass.yieldAt && bypass.yieldAt < bypass.breakAt);
  assert.deepEqual(a[reduced - 1], bypass.frames[reduced - 1]);
  assert.ok(a[reduced].inside > a[reduced].outside); // inlet limit, not the sign of wall load
  assert.ok(a[trip].fuelKg > 0.8 * fuel && a[trip].fuelKg > bypass.frames[trip].fuelKg);
  const cutoff = inlet.zeroFlowPa + inlet.tripBelow ** 2 * (inlet.fullFlowPa - inlet.zeroFlowPa);
  assert.ok(a[trip - 1].inside * 1000 >= cutoff && a[trip].inside * 1000 < cutoff);
  for (const { frames } of flights) {
    let remaining = fuel;
    for (const f of frames) {
      assert.ok(Math.abs(f.fuelKg - remaining) < 1e-7);
      assert.ok(Math.abs(f.delivered - f.throttle) < 1e-10);
      assert.ok(Math.abs(f.burnKg - 160 * STEP_SECONDS * f.delivered) < 1e-10);
      remaining -= f.burnKg;
    }
  }
  for (const f of a.slice(trip)) {
    assert.ok(f.tripped && f.requested === 1 && f.delivered === 0 && f.burnKg === 0);
    assert.equal(f.fuelKg, a[trip].fuelKg);
  }
  assert.equal(a.length * STEP_SECONDS, feedDuration);
  assert.ok(a.at(-1)!.altitude < regulated.frames.at(-1)!.altitude / 2);
  assert.ok(regulated.frames.every(f => !f.tripped && f.throttle === f.requested));
  assert.equal(limited.yieldAt, -1);
  assert.equal(regulated.yieldAt, -1);
});

test('fuel burn expands the gas space and a limited supply changes the structural outcome', () => {
  const { flights } = record(true);
  const [normal, sealed, small] = flights;
  const initial = normal.frames[0];
  assert.equal(initial.fuelKg, fuel);
  for (const { frames } of flights) {
    let total = initial.gasKg + frames[0].reserveKg;
    for (const [i, f] of frames.entries()) {
      total -= f.ventedKg;
      assert.ok(Math.abs(total - f.gasKg - f.reserveKg) < 1e-8);
      assert.ok(f.reserveKg >= 0 && f.gasM3 > 0);
      assert.ok(Math.abs(f.gasM3 + f.fuelKg / liquidDensity - f.tankM3) < 1e-9);
      assert.ok(Math.abs(f.inside * 1000 * f.gasM3 - f.gasKg * 287 * 293) < 1e-7);
      if (!f.yielded) assert.equal(f.fuelKg, normal.frames[i].fuelKg);
    }
  }
  const atYield = sealed.frames[sealed.yieldAt];
  assert.ok(sealed.yieldAt > 0 && sealed.yieldAt < sealed.breakAt && sealed.breakAt < normal.peak);
  assert.equal(atYield.gasKg, initial.gasKg);
  assert.ok(atYield.inside < atYield.outside && atYield.gasM3 > initial.gasM3);
  assert.ok(sealed.frames[sealed.breakAt].q < normal.frames[normal.peak].q / 2);
  const empty = small.frames.findIndex(f => f.reserveKg === 0);
  assert.ok(empty > 0 && empty < sealed.yieldAt);
  assert.ok(small.frames.some(f => f.inside < f.outside));
  assert.ok(small.frames[normal.peak].inside > small.frames[normal.peak].outside);
  assert.ok(normal.frames.at(-1)!.reserveKg > 0);
  for (const f of [small, normal]) {
    assert.equal(f.frames.length * STEP_SECONDS, duration);
    assert.equal(f.yieldAt, -1);
    assert.equal(f.breakAt, -1);
  }
});

test('Max Q, a stuck valve, shear and a reduced-thrust control on the same hollow rocket', () => {
  const { craft, flights } = record(false);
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
