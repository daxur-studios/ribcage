/** One continuous release-WASM comparison, including the demo's walker and
 * pose reads. Run after pnpm build:wasm with:
 * ae queue run --exclusive --label "ribcage station cargo" -- node scripts/station-stress.mjs
 * Optional arguments replace the cargo counts, e.g. 6 100 500.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { Core, EVENT_CHARACTER_FELL } from '../src/core.ts';
import { Station } from '../src/station-scene.ts';
import { heartbeat } from '../test/progress.ts';

const sizes = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [6, 100, 250, 500, 1000, 2000, 5000];
assert.ok(sizes.every(n => Number.isSafeInteger(n) && n > 0));
const dir = new URL('../artifacts/station/stress-' + Date.now() + '/', import.meta.url);
mkdirSync(dir, { recursive: true });
console.log(dir.pathname);
const wasm = readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url));
const core = await Core.load(wasm);
const budget = 1000 / 60;
const report = { node: process.version, wasm: createHash('sha256').update(wasm).digest('hex'),
  budget, units: 'ms', results: [] };

function cpu() {
  const times = cpus().map(c => c.times);
  return { idle: times.reduce((s, t) => s + t.idle, 0),
    total: times.flatMap(t => Object.values(t)).reduce((s, t) => s + t, 0) };
}

function stats(times) {
  const sorted = times.toSorted((a, b) => a - b);
  const at = p => sorted[Math.ceil(p * times.length) - 1];
  return { median: at(0.5), p95: at(0.95), worst: at(1), overBudget: times.filter(t => t > budget).length };
}

function measure(count, samples) {
  const start = performance.now();
  const s = new Station(core, count);
  const setup = performance.now() - start;
  try {
    // Time the call separately without changing the station's control loop.
    let physics;
    const step = s.world.stepInFrame.bind(s.world);
    s.world.stepInFrame = motion => {
      const t = performance.now();
      const result = step(motion);
      physics = performance.now() - t;
      return result;
    };
    function phase(name, ticks, expected) {
      const rows = samples[name] = [];
      for (let i = 0; i < ticks; i++) {
        const t = performance.now();
        s.step();
        const total = performance.now() - t;
        const asleep = s.asleep;
        rows.push({ total, physics, asleep });
        if (expected !== undefined) assert.equal(asleep, expected, name + ' tick ' + s.tick);
        assert.ok(!s.world.events().some(e => e.kind === EVENT_CHARACTER_FELL), 'walker fell');
        heartbeat(s.tick / 60);
      }
      return { ticks, total: stats(rows.map(r => r.total)), physics: stats(rows.map(r => r.physics)),
        first: rows[0].total, asleep: s.asleep };
    }

    const settle = phase('settle', 240);
    assert.equal(s.asleep, count, 'initial settling');
    const cargo = s.positions.slice(3 * s.cargo[0]);
    const parked = phase('parked', 240, count);
    assert.deepEqual(s.positions.subarray(3 * s.cargo[0]), cargo);

    const t = performance.now();
    const saved = s.save();
    const save = performance.now() - t;
    const hash = s.world.stateHash;
    s.toss();
    const one = phase('one', 48, count - 1);
    assert.ok(!s.parked[0]);
    assert.deepEqual(s.positions.subarray(3 * s.cargo[0] + 24), cargo.subarray(24));
    const afterToss = s.world.stateHash;

    const restoreStart = performance.now();
    s.load(saved);
    const restore = performance.now() - restoreStart;
    assert.equal(s.world.stateHash, hash);
    s.toss();
    for (let i = 0; i < one.ticks; i++) {
      s.step();
      assert.equal(s.asleep, count - 1);
      heartbeat(s.tick / 60);
    }
    assert.equal(s.world.stateHash, afterToss, 'replayed toss');
    s.load(saved);
    assert.equal(s.asleep, count);
    s.changeSpin(true);
    const all = phase('all', 240, 0);
    return { count, setup, settle, parked, one, all, save, restore, bytes: saved.frame.bytes.length,
      tossHash: afterToss.toString(16), finalHash: s.world.stateHash.toString(16) };
  } finally { s.dispose(); }
}

for (const [i, count] of sizes.entries()) {
  console.log(JSON.stringify({ type: 'progress', done: i, total: sizes.length, unit: 'steps',
    message: 'steps: ' + count + ' crates' }));
  const samples = {};
  const before = cpu();
  try {
    const row = measure(count, samples);
    const after = cpu();
    row.cpuPercent = 100 * (1 - (after.idle - before.idle) / (after.total - before.total));
    report.results.push(row);
    console.log(JSON.stringify(row, (_, v) => typeof v === 'number' ? +v.toFixed(3) : v));
  } catch (error) {
    report.results.push({ count, error: String(error) });
    console.error(error);
    process.exitCode = 1;
  } finally {
    writeFileSync(new URL(i + '-' + count + '.json', dir), JSON.stringify(samples));
    writeFileSync(new URL('summary.json', dir), JSON.stringify(report, null, 2));
  }
}
