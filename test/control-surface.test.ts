/**
 * Plan 023, phase 23.6: "Moving surfaces" (src/control-surface-scene.ts). A wing on a stand in a
 * steady wind carries a flap and an aileron, hinged panels with their own wing strips, each driven
 * at both ends of its hinge by servos. At 0 degrees the panelled wing lifts as the one-strip wing
 * within 1% (no area counted twice); the lift change follows the measured hinge angles within 2%;
 * a flap torn off its hinge leaves and stops lifting; the recording replays to the same hash.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { checkSurfaces, prepareSurfaces, runSurfaces, SURFACE_WING } from '../src/control-surface-scene.ts';
import { Core } from '../src/core.ts';
import { AERO_STRIP } from '../src/parts/aero.ts';
import { shortenStrip } from '../src/parts/control-surface.ts';
import { wing } from '../src/parts/wing.ts';
import { replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

test('a panel strip reads no joint angle: deflection 0, tau 0, on its own four nodes', () => {
  const { panels, part } = prepareSurfaces(true);
  assert.equal(panels.length, 2);
  // Each panel: its own four nodes and two servo joints.
  for (const p of panels) {
    assert.ok(p.area > 0);
    assert.notEqual(p.jointRecord, p.farJointRecord);
    assert.equal(new Set(p.nodes).size, 4);
    for (const n of p.nodes) assert.ok(n >= part.nodes.length, 'the panel is on its own nodes');
  }
  // The strips in front of the panels gave up exactly the panels' area.
  const plain = wing(SURFACE_WING);
  const before = plain.aero.reduce((s, e) => s + e.coef[0]!, 0);
  const after = part.aero.reduce((s, e) => s + e.coef[0]!, 0);
  const panelArea = panels.reduce((s, p) => s + p.area, 0);
  assert.ok(Math.abs(before - after - panelArea) < 1e-12, `${before} - ${after} against ${panelArea}`);
});

test('shortenStrip refuses a non-strip element or a strip it would empty', () => {
  const w = wing(SURFACE_WING);
  assert.equal(w.aero[0]!.kind ?? AERO_STRIP, AERO_STRIP);
  assert.throws(() => shortenStrip(w, 99, 0.1), /not a wing strip/);
  assert.throws(() => shortenStrip(w, 0, w.aero[0]!.coef[0]!), /cannot give/);
  const s = shortenStrip(w, 0, 0.1);
  assert.ok(Math.abs(s.aero[0]!.coef[0]! - (w.aero[0]!.coef[0]! - 0.1)) < 1e-12);
  assert.equal(w.aero[0]!.coef[0], wing(SURFACE_WING).aero[0]!.coef[0], 'the source part is unchanged');
});

test('Moving surfaces: 0 degrees lifts as one strip, the lift follows the hinge angles, a torn flap stops lifting', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const run = runSurfaces(core, true);
  const plain = runSurfaces(core, false);
  const c = checkSurfaces(run, plain);
  console.log(`surfaces: zero ratio ${c.zeroRatio.toFixed(5)}, torn ${c.tornRatio.toFixed(4)} (expected ${c.tornExpected.toFixed(4)}), flap ${c.flapGone.toFixed(1)} m away, ${c.broken} pins broken`);
  for (const m of c.moves) console.log(`  flap ${m.flapDeg.toFixed(2)} deg, aileron ${m.aileronDeg.toFixed(2)} deg: measured ${m.measured.toFixed(1)} N, predicted ${m.predicted.toFixed(1)} N`);
  assert.ok(Math.abs(c.zeroRatio - 1) < 0.01, `panelled wing at 0 deg lifts ${c.zeroRatio} of the one-strip wing`);
  assert.equal(c.moves.length, 3);
  for (const m of c.moves) {
    assert.ok(Math.abs(m.predicted) > 50, `a move worth measuring: ${m.predicted} N`);
    assert.ok(Math.abs(m.measured / m.predicted - 1) < 0.02, `measured ${m.measured} against predicted ${m.predicted} N`);
  }
  // Both of the flap's pins let go, the flap falls away, and the wing keeps only its own lift.
  assert.equal(c.broken, 2);
  assert.ok(c.flapApart);
  assert.ok(c.flapGone > 5, `the torn flap is only ${c.flapGone} m away`);
  assert.ok(Math.abs(c.tornRatio / c.tornExpected - 1) < 0.01, `torn ratio ${c.tornRatio} against ${c.tornExpected}`);
  const replay = replayRecording(() => new World(core), run.recording);
  assert.ok(replay.ok, `replay mismatch ${JSON.stringify(replay.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v))}`);
  assert.equal(replay.hash, run.hash);
  assert.equal(runSurfaces(core, true).hash, run.hash, 'the same run twice is the same');
});
