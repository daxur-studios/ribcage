import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { CraftObserver, formatReportMarkdown, inspectCraft } from '../src/agent-report.ts';
import { formatLanderBenchmarkMarkdown, runLanderDrop } from '../src/benchmarks/lander-drop.ts';
import { Core } from '../src/core.ts';
import { PAD, ROUGH_SPOTS, prepareDrop } from '../src/landing.ts';
import { decodeRecording, replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';
import { Checkpoints } from './progress.ts';

const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');

function resolveWasmPath(): string | URL {
  if (process.env.RIBCAGE_WASM && existsSync(process.env.RIBCAGE_WASM)) {
    return process.env.RIBCAGE_WASM;
  }
  return new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
}

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(resolveWasmPath())));
}

test('inspectCraft returns structured errors for invalid craft files and stance for hopper', () => {
  const badJson = inspectCraft('{not valid json');
  if (badJson.ok) assert.fail('expected invalid JSON to be rejected');
  assert.equal(badJson.code, 'syntax');

  const ok = inspectCraft(HOPPER);
  if (!ok.ok) assert.fail(`expected hopper to load cleanly: ${ok.message}`);
  assert.equal(ok.massKg, 4600);
  assert.equal(ok.partCount, 7);
  assert.equal(ok.stanceOk, true);
  assert.ok(ok.pose.tipDegrees > 20, `expected generous tip margin, got ${ok.pose.tipDegrees}`);
});

test('CraftObserver never changes the simulation state hash', async () => {
  const core = await loadCore();
  const flight = prepareDrop(HOPPER, PAD, 3);

  const plain = new World(core);
  plain.apply(flight.setup);
  for (let s = 0; s < 120; s++) plain.step();
  const expectedHash = plain.stateHash;
  plain.free();

  const watched = new World(core);
  watched.apply(flight.setup);
  const observer = new CraftObserver(flight.loaded.craft, watched);
  for (let s = 0; s < 120; s++) {
    watched.step();
    observer.observeStep();
  }
  const report = observer.finish();
  const observedHash = watched.stateHash;
  watched.free();

  assert.equal(observedHash, expectedHash);
  assert.equal(report.stateHash, `0x${expectedHash.toString(16).padStart(16, '0')}`);
  assert.ok(report.mostStressedPart !== null);
  const md = formatReportMarkdown(report);
  assert.ok(md.includes('Summary:'));
});

test('Lander Drop passes for stock hopper at 3 m/s and replays bit-identically', async () => {
  const core = await loadCore();
  const cp = new Checkpoints(2, 'lander-drop 3 m/s');
  const res = runLanderDrop(core, HOPPER, {
    speed: 3,
    spots: [PAD, ROUGH_SPOTS[0]!],
    maxMassKg: 5000,
    record: true,
  });
  cp.next('drop suite');

  assert.equal(res.passed, true, `expected pass, failed: ${res.failedChecks.join('; ')}`);
  assert.equal(res.scoreMassKg, 4600);
  assert.equal(res.spots.length, 2);

  // Verify the recorded run replays to the exact same state hash.
  const padSpot = res.spots[0]!;
  if (!padSpot.recording || padSpot.recording.byteLength <= 40) {
    assert.fail('expected encoded .rcrd recording bytes');
  }
  const decoded = decodeRecording(padSpot.recording);
  const replay = replayRecording(() => new World(core), decoded);
  cp.next('replay check');
  assert.equal(replay.ok, true);
  assert.equal(replay.mismatch, null);
  assert.equal(`0x${replay.hash.toString(16).padStart(16, '0')}`, padSpot.report.stateHash);

  const md = formatLanderBenchmarkMarkdown(res);
  assert.ok(md.includes('PASS'));
  assert.ok(md.length < 2500, `expected token-efficient report, got ${md.length} chars`);
});

test('Lander Drop fails at 7 m/s on rough terrain and attributes breaks to leg parts', async () => {
  const core = await loadCore();
  const res = runLanderDrop(core, HOPPER, {
    speed: 7,
    spots: [ROUGH_SPOTS[0]!],
    maxMassKg: 5000,
  });

  assert.equal(res.passed, false);
  assert.equal(res.scoreMassKg, null);
  const spot = res.spots[0]!;
  assert.ok(spot.report.totals.brokenBeams > 0, 'expected broken beams at 7 m/s rough drop');
  const brokenLeg = spot.report.parts.find((p) => p.type === 'leg' && p.brokenBeams > 0);
  assert.ok(brokenLeg, 'expected at least one leg part to be attributed with broken beams');
  assert.ok(spot.report.timeline.some((t) => t.kind === 'part-break'));

  const md = formatLanderBenchmarkMarkdown(res);
  assert.ok(md.includes('FAIL'));
  assert.ok(md.includes('BROKEN'));
});
