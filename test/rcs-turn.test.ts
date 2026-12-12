/**
 * Plan 023, phase 23.2: "RCS turn". The hopper with four RCS blocks on its tank falls free high
 * above the field with the air off; the host controller pulses the blocks to turn it 90° about
 * its long axis and stop it there. The recording of the controller's throttles replays to the
 * same hash with no controller running.
 *
 * Measured (ER 023, 23.2): 90.002° at 12 s, the rate then 0.01°/s, within 0.06° of 90° over the
 * last 3 s, at most 15°/s on the way, 18 pulses, no beam broken.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { replayRecording } from '../src/recording.ts';
import { RCS_MAX_RATE, runRcsTurn } from '../src/rcs-scene.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');

test('RCS turn: pulses turn the hopper 90° about its long axis and stop it within 1°', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const run = runRcsTurn(core, HOPPER);
  assert.ok(Math.abs(run.endYawDeg - 90) < 1, `it ends at ${run.endYawDeg.toFixed(3)}°`);
  assert.ok(run.settledErrDeg < 1, `it stays within ${run.settledErrDeg.toFixed(3)}° of 90° over the last 3 s`);
  assert.ok(Math.abs(run.endRateDeg) < 0.1, `it has stopped: ${run.endRateDeg.toFixed(4)}°/s`);
  assert.ok(run.maxRateDeg < ((RCS_MAX_RATE * 180) / Math.PI) * 1.1, `the turn keeps to its rate (${run.maxRateDeg.toFixed(2)}°/s)`);
  assert.ok(run.pulses > 0 && run.pulses < 100, `it turns in pulses (${run.pulses})`);
  assert.equal(run.breaks, 0);
  const replay = replayRecording(() => new World(core), run.recording);
  assert.ok(replay.ok, `replay mismatch ${JSON.stringify(replay.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v))}`);
  assert.equal(replay.hash, run.hash);
});
