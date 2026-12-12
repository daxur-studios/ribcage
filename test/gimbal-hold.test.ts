/**
 * Plan 023, phase 23.1: "Gimbal hold". The tall rocket lifts off at full thrust into a 15 m/s side
 * wind. Without a gimbal the wind leans it over; with the host controller steering the gimbal it
 * stays upright, the gimbal stays inside its limit, and the recording of the controller's
 * commands replays to the same hash with no controller running.
 *
 * Measured (ER 023, 23.1): no gimbal 23.4° at 12 s; with the gimbal at most 0.38°, the largest
 * target 0.2° of the 6° limit, never at the limit, no beam broken.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { GIMBAL_LIMIT, runGimbalHold } from '../src/gimbal-scene.ts';
import { replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const ROCKET = readFileSync(new URL('./fixtures/tall-rocket.craft.json', import.meta.url), 'utf8');

/** With the gimbal, the rocket's tilt stays within this, degrees, all flight. */
const HOLD_DEG = 2;
/** Without it, the wind leans it at least this far, degrees: the hold is the controller's work. */
const FREE_DEG = 10;

test('Gimbal hold: the controller keeps the tall rocket upright in a 15 m/s side wind', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const free = runGimbalHold(core, ROCKET, false);
  const held = runGimbalHold(core, ROCKET, true);
  assert.ok(free.maxTiltDeg > FREE_DEG, `with no gimbal the wind leans it ${free.maxTiltDeg.toFixed(2)}°`);
  assert.ok(held.maxTiltDeg < HOLD_DEG, `held, it tilts at most ${held.maxTiltDeg.toFixed(3)}°`);
  assert.ok(held.maxGimbalDeg <= (GIMBAL_LIMIT * 180) / Math.PI + 1e-9, `the gimbal stays in its limit (${held.maxGimbalDeg.toFixed(3)}°)`);
  assert.ok(held.height > 500, `it flies (${held.height.toFixed(0)} m)`);
  assert.equal(held.breaks, 0);
  // The controller's commands are recorded: the replay needs no controller and lands on the hash.
  const replay = replayRecording(() => new World(core), held.recording);
  assert.ok(replay.ok, `replay mismatch ${JSON.stringify(replay.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v))}`);
  assert.equal(replay.hash, held.hash);
});
