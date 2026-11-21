/**
 * Plan 007, phase 7.9: the raft on waves, and the pod's splashdown (`src/water-scenes.ts`). The raft
 * (`test/fixtures/raft.craft.json`: four tanks welded side by side, the pod on one tank's end, 3 t) floats
 * at its stated draft, heaves with the reference waves for 120 s, lists toward a holed tank and stays
 * afloat on the other three, and sinks with three holed. The pod splashes down from 300 m with drag only
 * and floats. Nothing freezes, yields or breaks, and the recorded script re-records byte for byte what
 * `cargo test --test raft` replays natively. Measured numbers and the reason for each band are in ER 007,
 * phase 7.9.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { decodeRecording, encodeRecording, replayRecording } from '../src/recording.ts';
import {
  RAFT_STEPS,
  RAFT_TANKS,
  RECORDED_STEPS,
  recordRaft,
  runFloat,
  runSplash,
  SPLASH_HEIGHT,
  type FloatRun,
} from '../src/water-scenes.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const RAFT = readFileSync(new URL('./fixtures/raft.craft.json', import.meta.url), 'utf8');
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const FIXTURE = new Uint8Array(readFileSync(new URL('./fixtures/raft-breach.rcrd', import.meta.url)));

let corePromise: Promise<Core> | null = null;
const loadCore = (): Promise<Core> => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

const mean = (a: ArrayLike<number>, from = 0, to = a.length): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i]!;
  return s / (to - from);
};
const rms = (a: ArrayLike<number>, from = 0): number => {
  const m = mean(a, from);
  let s = 0;
  for (let i = from; i < a.length; i++) s += (a[i]! - m) ** 2;
  return Math.sqrt(s / (a.length - from));
};
const lo = (a: ArrayLike<number>, from = 0): number => Math.min(...Array.from(a).slice(from));
const hi = (a: ArrayLike<number>, from = 0): number => Math.max(...Array.from(a).slice(from));
/** Centre height over the surface under it, per step from `from`. */
const rel = (r: FloatRun, from: number): number[] => Array.from(r.heave, (h, i) => h - r.surface[i]!).slice(from);

const quiet = (r: FloatRun, limit = 10): void => {
  assert.deepEqual(r.trouble, { freezes: 0, breaks: 0, yields: 0 }, 'nothing froze, broke or yielded');
  assert.ok(r.fastest < limit, `no node near the 1000 m/s clamp: fastest ${r.fastest.toFixed(2)} m/s`);
};

test('the raft: four tanks and the pod, 3 t, inside the budgets', async () => {
  const r = runFloat(await loadCore(), RAFT, { sea: 0, steps: 1 });
  assert.equal(r.craft.nodes.length, 61);
  assert.equal(r.craft.beams.length, 302);
  assert.ok(Math.abs(r.craft.nodes.reduce((s, n) => s + n.mass, 0) - 3000) < 1e-6, 'about 3 t');
  assert.equal(r.craft.compartments.length, RAFT_TANKS + 1, 'a hull per tank and the pod');
});

test('still water: the raft floats at its stated draft, level, and is quiet', async () => {
  const r = runFloat(await loadCore(), RAFT, { sea: 0, steps: 1800 });
  // The analytic draft of four octagonal tubes (r 0.6, 1.8 m long) carrying 3 t in 1025 kg/m3 is 0.4545 m.
  assert.ok(r.keel > 0.44 && r.keel < 0.47, `draft ${r.keel.toFixed(4)} m, stated 0.4545 m within 3 %`);
  assert.ok(hi(r.tilt) < 0.05, `level: tilt ${hi(r.tilt).toFixed(3)} rad`);
  assert.ok(r.drift < 0.05, `does not wander: ${r.drift.toFixed(3)} m`);
  assert.ok(r.fastest < 1, `settles gently: ${r.fastest.toFixed(2)} m/s`);
  assert.deepEqual(r.flooded, [0, 0, 0, 0, 0]);
  quiet(r);
});

test('the reference waves, 120 s: the raft heaves with them and drifts only a little', async () => {
  const r = runFloat(await loadCore(), RAFT);
  assert.equal(r.heave.length, RAFT_STEPS);
  quiet(r);
  const settled = 600;
  const waveRms = rms(r.surface, settled);
  const ratio = rms(r.heave, settled) / waveRms;
  assert.ok(waveRms > 0.9, `the sea is rough enough to mean something: ${waveRms.toFixed(2)} m rms`);
  assert.ok(ratio > 0.95 && ratio < 1.1, `heave rms is the wave rms within 5 to 10 %: ratio ${ratio.toFixed(3)}`);
  const d = rel(r, settled);
  assert.ok(lo(d) > -0.05 && hi(d) < 0.3, `the centre rides ${lo(d).toFixed(3)} to ${hi(d).toFixed(3)} m over the surface under it`);
  assert.ok(hi(r.tilt) < 0.4, `stays nearly level: tilt ${hi(r.tilt).toFixed(3)} rad`);
  assert.ok(r.drift < 25, `drifts ${r.drift.toFixed(1)} m at most from where it was put`);
  assert.deepEqual(r.flooded, [0, 0, 0, 0, 0], 'nothing floods');
  assert.ok(Math.hypot(r.end[0] - r.start[0], r.end[2] - r.start[2]) < 15, 'and ends within 15 m of its start');
});

test('one tank holed in still water: it lists toward it and floats on the other three', async () => {
  const r = runFloat(await loadCore(), RAFT, { sea: 0, steps: 3600, breach: [3] });
  quiet(r);
  assert.deepEqual(r.breached, [3], 'tank 3 opened, once');
  assert.ok(r.flooded[3]! > 0.99, `tank 3 flooded: ${r.flooded[3]!.toFixed(3)}`);
  assert.deepEqual(r.flooded.slice(0, 3), [0, 0, 0], 'the others stayed dry');
  const end = r.roll[r.roll.length - 1]!;
  assert.ok(end < -0.25 && end > -0.5, `lists toward tank 3 and no further: ${end.toFixed(3)} rad`);
  assert.ok(hi(r.tilt, 3000) < 0.6, `and stays there: ${hi(r.tilt, 3000).toFixed(3)} rad`);
  assert.ok(r.end[1] > -0.5 && r.end[1] < 0.2, `afloat: centre at ${r.end[1].toFixed(3)} m`);
});

test('one tank holed in the waves: it lists toward it, rolls hard but stays afloat', async () => {
  const r = runFloat(await loadCore(), RAFT, { breach: [3], breachStep: 600 });
  quiet(r);
  assert.deepEqual(r.breached, [3]);
  assert.ok(r.flooded[3]! > 0.99);
  assert.deepEqual(r.flooded.slice(0, 3), [0, 0, 0]);
  const after = 3600;
  assert.ok(mean(r.roll, after) < -0.3, `mean roll toward the hole: ${mean(r.roll, after).toFixed(3)} rad`);
  assert.ok(hi(r.roll, after) < 0.25, `never more than ${hi(r.roll, after).toFixed(3)} rad the other way`);
  assert.ok(hi(r.tilt, 600) < Math.PI / 2, `never past a quarter turn: ${hi(r.tilt, 600).toFixed(3)} rad`);
  const d = rel(r, after);
  assert.ok(mean(d) > -0.5 && mean(d) < 0.1, `rides ${mean(d).toFixed(3)} m about the surface`);
  assert.ok(lo(d) > -1, `and never lower than ${lo(d).toFixed(3)} m under it`);
});

test('three tanks holed: it sinks', async () => {
  const core = await loadCore();
  for (const [name, run] of [
    ['still', runFloat(core, RAFT, { sea: 0, steps: RAFT_STEPS, breach: [1, 2, 3] })],
    ['waves', runFloat(core, RAFT, { breach: [1, 2, 3], breachStep: 600 })],
  ] as const) {
    quiet(run);
    assert.deepEqual([...run.breached].sort(), [1, 2, 3], `${name}: three opened`);
    assert.deepEqual(run.flooded.slice(1, 4), [1, 1, 1].map((x) => run.flooded[1]! * x), `${name}: the three flood alike`);
    assert.ok(run.flooded[1]! > 0.99, `${name}: flooded ${run.flooded[1]!.toFixed(3)}`);
    assert.equal(run.flooded[0], 0);
    assert.ok(run.end[1] < -100, `${name}: sank to ${run.end[1].toFixed(1)} m`);
    assert.ok(run.heave.findIndex((h) => h < -5) > 0, `${name}: went under`);
  }
});

test('the pod splashes down from 300 m with drag only and floats', async () => {
  const r = runSplash(await loadCore(), HOPPER);
  quiet(r, 100);
  // The pod is a never-live rigid body: it cannot yield, so its yield count is 0 (stated, not hoped).
  assert.equal(r.trouble.yields, 0, 'yield count 0');
  assert.ok(r.entryStep > 0 && r.entryStep < 600, `arrives at step ${r.entryStep}`);
  assert.ok(r.entrySpeed > 55 && r.entrySpeed < 80, `enters at ${r.entrySpeed.toFixed(1)} m/s (drag-limited, from ${SPLASH_HEIGHT} m)`);
  assert.ok(r.fastest < 75, `never faster than ${r.fastest.toFixed(1)} m/s`);
  const d = rel(r, 2400);
  assert.ok(lo(d) > -0.6 && hi(d) < 0.3, `floats: its centre stays ${lo(d).toFixed(3)} to ${hi(d).toFixed(3)} m about the surface for the last 20 s`);
  assert.deepEqual(r.flooded, [0], 'a closed hull: it does not flood');
  assert.ok(r.end[1] > -4 && r.end[1] < 4, `ends near the surface: ${r.end[1].toFixed(2)} m`);
});

test('the recorded raft script re-records byte for byte what the native replay checks', async () => {
  const core = await loadCore();
  const rec = recordRaft(core, RAFT);
  assert.equal(rec.steps, RECORDED_STEPS);
  const bytes = encodeRecording(rec);
  assert.deepEqual(bytes, FIXTURE, 'the fixture is what this build records (run scripts/raft-recording.mjs after a change)');
  assert.ok(bytes.length < 150_000, `${bytes.length} bytes`);
  const replay = replayRecording(() => new World(core), decodeRecording(FIXTURE));
  assert.ok(replay.ok, `replays in WebAssembly: ${JSON.stringify(replay.mismatch)}`);
  assert.equal(replay.steps, RECORDED_STEPS);
  assert.equal(replay.hash, rec.finalHash);
});
