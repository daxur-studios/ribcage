// ER 034. Run in one exclusive slot. All timings cover the same 32 live
// vents for their first quarter second, including slider and seat response.
import assert from 'node:assert/strict';
import {cpus} from 'node:os';
import {Cabin, Tank, HZ, SUBSTEPS} from '../web/pressure-sim.ts';

const setup = {hole: 'window', load: 'free', distance: 0.25, door: false, outside: 25_000};
const clocks = [1, 4, SUBSTEPS, 64];
const round = n => n === null ? '–' : Number(n.toFixed(4));

function cabin(changes, steps = SUBSTEPS) {
  const c = new Cabin({...setup, ...changes});
  const mass = c.front.kg + c.rear.kg;
  for (let i = 0; i < HZ * 20; i++) c.tick(steps);
  assert.ok(Math.abs(c.front.kg + c.rear.kg + c.lostKg - mass) < 1e-8);
  return c;
}

const outcomes = [];
for (const hole of ['sealed', 'pinhole', 'window', 'hatch']) {
  for (const load of ['free', 'case', 'seated']) {
    for (const distance of [0.25, 3]) {
      const c = cabin({hole, load, distance});
      outcomes.push({hole, load, distance, state: c.state, hit_s: round(c.hitAt), equal_s: round(c.equalAt),
        lost_kg: round(c.lostKg), jet_Ns: round(c.jetImpulse), seat_N: round(c.peakSeatForce)});
    }
  }
}
console.table(outcomes);
console.table(clocks.map(steps => {
  const time = (hole, door) => round(cabin({hole, door, load: 'seated'}, steps).equalAt);
  return {steps, window_s: time('window', false), both_window_s: time('window', true),
    hatch_s: time('hatch', false), both_hatch_s: time('hatch', true)};
}));

// One player choice. Close the bulkhead at this tick after the breach.
console.table([0, 6, 15, 30, 60, 120, 240].map(tick => {
  const c = new Cabin({...setup, door: true, load: 'seated'});
  for (let i = 0; i < 5 * HZ; i++) {
    if (i === tick) c.door.area = 0;
    c.tick();
  }
  return {shut_s: tick / HZ, rear_kPa: round(c.rear.pressure / 1000), front_kPa: round(c.front.pressure / 1000)};
}));

console.table([0, 0.03, 0.3].map(area => {
  const tank = new Tank(100_000, 0.2);
  for (let i = 0; i < 3 * HZ; i++) tank.tick(0);
  tank.valve.area = area;
  let peak = 0, failure = null;
  for (let i = 0; i < 4 * HZ; i++) {
    tank.tick(100_000 * Math.min(1, i / (3 * HZ)));
    peak = Math.max(peak, tank.ovality);
    if (tank.failed) { failure = i / HZ; break; }
  }
  return {inlet_m2: area, fail_s: failure, peak: round(peak), atEnd_kPa: round(tank.gas.pressure / 1000)};
}));

function cpu() {
  let total = 0, idle = 0;
  for (const {times} of cpus()) {
    idle += times.idle;
    total += Object.values(times).reduce((a, b) => a + b, 0);
  }
  return {total, idle};
}

const trials = clocks.map(steps => ({steps, times: [], end: null}));
function pass(trial, measure) {
  let batch;
  for (let tick = 0; tick < 30 * HZ; tick++) {
    if (tick % 15 === 0) {
      batch = Array.from({length: 32}, (_, i) => new Cabin({...setup,
        door: !!(i & 1), hole: i & 2 ? 'hatch' : 'window', load: i & 4 ? 'free' : 'seated',
        distance: i & 8 ? 3 : 0.25, outside: i & 16 ? 0 : 25_000}));
    }
    const start = performance.now();
    for (const c of batch) c.tick(trial.steps);
    const ms = performance.now() - start;
    if (measure) trial.times.push(ms);
    if (tick % 15 === 14) {
      const end = batch.map(c => [c.front.kg, c.rear.kg, c.jetImpulse, c.state, c.distance]);
      if (trial.end) assert.deepEqual(end, trial.end);
      trial.end = end;
    }
  }
}

let before;
for (let run = 0; run < 4; run++) {
  if (run === 1) before = cpu();
  for (let i = 0; i < trials.length; i++) {
    const t = trials[(i + run) % trials.length];
    console.log(JSON.stringify({type: 'progress', done: run * trials.length + i, total: 4 * trials.length,
      unit: 'steps', message: 'steps: ' + (run ? 'pass ' + run : 'warmup') + ', substeps ' + t.steps}));
    pass(t, run > 0);
  }
}
const after = cpu();
console.log(process.version, 'system CPU', Math.round(100 * (1 - (after.idle - before.idle) / (after.total - before.total))), '%');
console.table(trials.map(({steps, times}) => {
  times.sort((a, b) => a - b);
  const percentile = p => round(times[Math.ceil(times.length * p) - 1]);
  return {steps, ticks: times.length, mean_ms: round(times.reduce((a, b) => a + b, 0) / times.length),
    p95_ms: percentile(.95), p99_ms: percentile(.99), peak_ms: percentile(1)};
}));
