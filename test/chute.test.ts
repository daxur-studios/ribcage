/**
 * Plan 023, phase 23.4: "Chute landing" and "Chute torn" (src/chute-scene.ts). The hopper carries a
 * packed parachute on its pod. Opened in two stages it brings the pod down below 8 m/s; opened in
 * a quarter of a second at high speed its lines snap and the canopy flies off. Each recording
 * replays to the same hash with no host policy running.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CHUTE_LANDING, CHUTE_TORN, runChute } from '../src/chute-scene.ts';
import { Core } from '../src/core.ts';
import { CHUTE_RING } from '../src/parts/chute.ts';
import { replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';
import { heartbeat } from './progress.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');

const replays = (core: Core, run: ReturnType<typeof runChute>) => {
  const replay = replayRecording(() => new World(core), run.recording);
  assert.ok(replay.ok, `replay mismatch ${JSON.stringify(replay.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v))}`);
  assert.equal(replay.hash, run.hash);
};

test('Chute landing: reefed then full, the pod lands below 8 m/s', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const run = runChute(core, HOPPER, CHUTE_LANDING, heartbeat);
  console.log(`landing: touch at step ${run.touchStep}, ${run.touchSpeed.toFixed(2)} m/s, fastest ${run.maxFall.toFixed(1)} m/s`);
  assert.deepEqual(run.deployed.map((d) => d[1]), [0.1, 1]);
  assert.ok(run.touchStep > 0, 'it reaches the ground');
  assert.ok(run.touchSpeed < 8, `the pod lands at ${run.touchSpeed.toFixed(2)} m/s`);
  assert.equal(run.linesBroken, 0);
  replays(core, run);
});

test('Chute torn: a full opening at high speed snaps every line', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const run = runChute(core, HOPPER, CHUTE_TORN, heartbeat);
  console.log(`torn: fastest ${run.maxFall.toFixed(1)} m/s, pod ${run.podVy.toFixed(1)}, canopy ${run.canopyVy.toFixed(1)}, lines ${run.linesBroken}`);
  assert.equal(run.linesBroken, CHUTE_RING);
  assert.equal(run.lineBreakEvents, CHUTE_RING, 'one ordinary break event a line');
  assert.ok(run.podVy < -40, `the hopper falls on: ${run.podVy.toFixed(1)} m/s`);
  assert.ok(run.canopyVy > run.podVy + 20, `the canopy falls slower than the hopper: ${run.canopyVy.toFixed(1)} m/s`);
  replays(core, run);
});
