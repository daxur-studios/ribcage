/**
 * Purpose: plan 023, phase 23.7: "Grid fin steering". The grid-fin table (a strip of aspect 1:
 * slope 1.48/rad, no stall to 45° in the core's blend past 24° that a flat plate continues,
 * profile drag 0.6) and the steered drop: the empty booster falls engine first from 1500 m with
 * four servo-driven grid fins, and the controller lands it within 5 m of a target 40 m to the
 * side, where with the fins held at zero it lands under its start.
 * The recording replays to the same hash.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { GRID_DROP, pdSteer, runGridFinDrop, zeroSteer } from '../src/grid-fin-scene.ts';
import { stripLiftSlope } from '../src/parts/aero.ts';
import { GRID_FIN_ASPECT, GRID_FIN_CD0 } from '../src/parts/grid-fin.ts';
import { WING_CD0 } from '../src/parts/wing.ts';
import { replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';
import { heartbeat } from './progress.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
/** The landing must be this close to the target, m. */
const MISS = 5;

test('the grid-fin table: low slope, high drag', () => {
  const slope = stripLiftSlope(GRID_FIN_ASPECT, 0);
  assert.ok(Math.abs(slope - 1.48) < 0.01, `slope ${slope}`);
  assert.ok(slope < stripLiftSlope(6, 0) / 2, 'well under a wing of aspect 6');
  assert.equal(GRID_FIN_CD0, 0.6);
  assert.ok(GRID_FIN_CD0 > 20 * WING_CD0, 'lattice drag, not a wing section');
});

test('grid fins steer a falling booster to its target', async () => {
  const core = await Core.load(readFileSync(WASM_PATH));
  const free = runGridFinDrop(core, HOPPER, zeroSteer, {}, (s) => heartbeat(s));
  const run = runGridFinDrop(core, HOPPER, pdSteer(), {}, (s) => heartbeat(s));
  for (const r of [free, run]) {
    assert.ok(r.touchStep > 0, 'it reaches the ground');
    assert.equal(r.broken, 0, 'nothing breaks in the air');
  }
  const off = (r: typeof run) => Math.hypot(r.land[0] - GRID_DROP.target, r.land[1]);
  assert.ok(off(free) > 30, `held fins land far from the target: ${free.land}`);
  assert.ok(off(run) < MISS, `steered landing ${run.land} misses (${GRID_DROP.target}, 0) by ${off(run).toFixed(2)} m`);
  assert.ok(run.maxLean < 15, `it falls upright, most lean ${run.maxLean.toFixed(1)}°`);
  const replay = replayRecording(() => new World(core), run.recording);
  assert.ok(replay.ok, `replay mismatch ${JSON.stringify(replay.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v))}`);
  assert.equal(replay.hash, run.hash);
});
