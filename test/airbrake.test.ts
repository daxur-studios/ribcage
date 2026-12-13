/**
 * Plan 023, phase 23.5: "Airbrake" (src/airbrake-scene.ts). The reference plane at cruise speed
 * opens a hinged panel on its fuselage by a servo target. Its extra deceleration over the same
 * flight with the panel stowed matches the plate's drag at the measured panel angle within 5%;
 * the panel stows again, and the recording replays to the same hash with no host policy running.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkAirbrake, PLANE_AIRBRAKE, runAirbrake } from '../src/airbrake-scene.ts';
import { Core } from '../src/core.ts';
import { replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

test('Airbrake: the deceleration matches the plate drag at the measured angle, and it stows', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const open = runAirbrake(core, PLANE, true);
  const base = runAirbrake(core, PLANE, false);
  const c = checkAirbrake(open, base);
  console.log(`airbrake: ${c.angleDeg.toFixed(2)} deg, measured ${c.measured.toFixed(4)} m/s², predicted ${c.predicted.toFixed(4)} m/s², stowed ${c.stowedDeg.toFixed(3)} deg, drag share ${c.stowedShare.toFixed(3)}`);
  const openDeg = (PLANE_AIRBRAKE.open * 180) / Math.PI;
  assert.ok(Math.abs(c.angleDeg - openDeg) < 1, `the panel holds ${c.angleDeg.toFixed(2)} deg, commanded ${openDeg}`);
  assert.ok(c.predicted > 0.5, `the plate drags: ${c.predicted.toFixed(3)} m/s²`);
  assert.ok(Math.abs(c.measured / c.predicted - 1) < 0.05, `measured ${c.measured.toFixed(4)} against predicted ${c.predicted.toFixed(4)} m/s²`);
  assert.ok(Math.abs(c.stowedDeg) < 0.5, `stowed at ${c.stowedDeg.toFixed(3)} deg`);
  assert.ok(c.stowedShare < 0.1, `stowed drag is ${(100 * c.stowedShare).toFixed(1)}% of the open drag`);
  // The baseline never moves the panel.
  assert.ok(Math.max(...base.angle.map(Math.abs)) < (0.5 * Math.PI) / 180, 'the baseline panel stays stowed');
  const replay = replayRecording(() => new World(core), open.recording);
  assert.ok(replay.ok, `replay mismatch ${JSON.stringify(replay.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v))}`);
  assert.equal(replay.hash, open.hash);
});
