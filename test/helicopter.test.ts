/**
 * Plan 039: helicopters. Two airframes of live beams fly on actuator-disc rotors (a thruster for
 * the lift, its gimbal for the cyclic, a host couple for the drive torque) under one hover
 * controller: a single main rotor with a tail rotor, and a tandem with two counter-rotating
 * rotors. Each hovers; then losing the tail (boom cut, or the tail rotor's drive) or the rear
 * rotor takes control away, and the controller, which never learns of the damage, cannot save it.
 * The controller's commands are recorded, so a run replays to its hash with no controller.
 *
 * Measured (ER 039): single hover tilt 3.5°, heading 7.3°, drift 1.35 m; tail boom cut at 8 s,
 * 36° tilt a second later, the main rotor shatters on the ground at 13 s; tail drive lost at 8 s, a
 * yaw spin at height. Tandem hover tilt 0.1°, drift 0.25 m; rear pylon cut, the front rotor shatters
 * at 10 s.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { HOVER_HEIGHT, runHelicopter, type HeliRun } from '../src/helicopter.ts';
import { replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const CUT_AT = 8;

const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

/** The tilt `dt` seconds after the cut, degrees, from the once-a-second track. */
const tiltAfter = (r: HeliRun, dt: number) => r.track.find((k) => k.t === CUT_AT + dt)!.tiltDeg;

function assertReplays(r: HeliRun): void {
  const replay = replayRecording(() => new World(core), r.recording);
  assert.ok(replay.ok, `replay mismatch ${JSON.stringify(replay.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v))}`);
  assert.equal(replay.hash, r.hash);
}

test('Single rotor: lifts off and holds a hover on its main and tail rotors', () => {
  const r = runHelicopter(core, 'single', { seconds: 12 });
  assert.ok(r.hover.maxTiltDeg < 5, `tilt ${r.hover.maxTiltDeg.toFixed(2)}°`);
  assert.ok(r.hover.maxHeadingDeg < 10, `heading off by ${r.hover.maxHeadingDeg.toFixed(2)}°`);
  assert.ok(r.hover.maxDrift < 2, `drift ${r.hover.maxDrift.toFixed(2)} m`);
  assert.ok(r.hover.minHeight > HOVER_HEIGHT - 0.8 && r.hover.maxHeight < HOVER_HEIGHT + 0.5, `height ${r.hover.minHeight.toFixed(2)}..${r.hover.maxHeight.toFixed(2)} m`);
  assert.equal(r.breaks, 0);
  assertReplays(r);
});

test('Single rotor: cutting the tail boom loses control and it comes down', () => {
  const r = runHelicopter(core, 'single', { seconds: 14, cutAt: CUT_AT });
  assert.ok(r.breaks > 0);
  assert.ok(r.hover.maxTiltDeg < 5, `level before the cut (${r.hover.maxTiltDeg.toFixed(2)}°)`);
  assert.ok(tiltAfter(r, 2) > 30, `tilt 2 s after the cut ${tiltAfter(r, 2).toFixed(1)}°`);
  assert.ok(r.after.turnedDeg > 90, `it slews round ${r.after.turnedDeg.toFixed(0)}°`);
  assert.ok(r.after.minHeight < 1, `it hits the ground (lowest ${r.after.minHeight.toFixed(2)} m)`);
  // Phase 39.7: the main rotor, still spinning, strikes and shatters, and its pieces fly.
  const main = r.strikes.find((s) => s.rotor === 'main');
  assert.ok(main?.shattered, `the main rotor shatters (${JSON.stringify(r.strikes)})`);
  assert.equal(r.spin[0], 0);
  assert.ok(r.farthestPiece > 10, `blade pieces fly ${r.farthestPiece.toFixed(1)} m`);
  assertReplays(r);
});

test('Single rotor: losing the tail rotor drive spins it on its mast', () => {
  const r = runHelicopter(core, 'single', { seconds: 14, cutAt: CUT_AT, loss: 'drive' });
  assert.ok(r.after.turnedDeg > 180, `turned ${r.after.turnedDeg.toFixed(0)}° in 6 s`);
  assert.ok(r.after.maxYawRateDeg > 90, `yaw rate up to ${r.after.maxYawRateDeg.toFixed(0)}°/s`);
  assert.ok(r.after.maxTiltDeg < 20, `still upright, just spinning (${r.after.maxTiltDeg.toFixed(1)}°)`);
  assert.ok(r.after.minHeight > HOVER_HEIGHT - 2, `at height (lowest ${r.after.minHeight.toFixed(2)} m)`);
  assert.equal(r.breaks, 0);
});

test('Tandem: holds a hover on two counter-rotating rotors with no tail rotor', () => {
  const r = runHelicopter(core, 'tandem', { seconds: 12 });
  assert.ok(r.hover.maxTiltDeg < 2, `tilt ${r.hover.maxTiltDeg.toFixed(3)}°`);
  assert.ok(r.hover.maxHeadingDeg < 2, `heading off by ${r.hover.maxHeadingDeg.toFixed(3)}°`);
  assert.ok(r.hover.maxDrift < 1, `drift ${r.hover.maxDrift.toFixed(2)} m`);
  assert.equal(r.breaks, 0);
  assertReplays(r);
});

test('Tandem: cutting the rear pylon pitches it over', () => {
  const r = runHelicopter(core, 'tandem', { seconds: 14, cutAt: CUT_AT });
  // The torn-off rear rotor chops into the cabin first, so the pitch-over comes a second later than before 39.7.
  const tilt = Math.max(tiltAfter(r, 2), tiltAfter(r, 3));
  assert.ok(tilt > 45, `tilt within 3 s of the cut ${tilt.toFixed(1)}°`);
  assert.ok(r.after.minHeight < 2, `it comes down (lowest ${r.after.minHeight.toFixed(2)} m)`);
  // Both rotors end shattered: nothing left to drag the wreck along the ground.
  assert.deepEqual(r.spin, [0, 0]);
  assert.ok(r.strikes.filter((s) => s.shattered).length === 2, JSON.stringify(r.strikes));
  assertReplays(r);
});

test('Tandem: losing the rear rotor drive spins it down and brings the craft down', () => {
  // Phase 39.6: the unpowered rear rotor coasts on its stored spin, losing lift as it slows.
  const r = runHelicopter(core, 'tandem', { seconds: 22, cutAt: CUT_AT, loss: 'drive' });
  assert.ok(r.spin[0]! > 0.95 || r.spin[0] === 0, `front rotor governed or shattered (${r.spin[0]!.toFixed(2)})`);
  assert.ok(r.spin[1]! < 0.4, `rear rotor spun down to ${r.spin[1]!.toFixed(2)} of its speed`);
  assert.ok(r.after.minHeight < 2, `it comes down (lowest ${r.after.minHeight.toFixed(2)} m)`);
});
