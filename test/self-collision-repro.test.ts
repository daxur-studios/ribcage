/**
 * Plan 016, phase 16.0: both self-collision failures reproduced on the current core, with numbers.
 * Nothing here turns self-collision on (it does not exist yet); the oracle
 * (`test/self-collision-oracle.ts`) reads positions only, so these runs say how deep one part of a
 * craft goes into another today. Later phases rerun the same scenes and expect the depth to fall.
 *
 * Numbers print as `[16.0]` lines, and each run writes its recording and a per-step table under
 * `artifacts/self-collision/` (gitignored, regenerable). Depths are the excess over the pair's
 * rest overlap at spawn; "start" is the first step the excess passes 5 mm, "deep start" the first
 * step it passes 5 cm.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactHopperText } from '../src/mech-scenes.ts';
import { ROUGH_SPOTS } from '../src/landing.ts';
import { compactLegCut, hopperHardLanding, runScene, softWingCrash, type Run, type Scene } from './self-collision-scenes.ts';
import { loadCore } from './stability-support.ts';

const core = await loadCore();
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');
const OUT = new URL('../artifacts/self-collision/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const DEEP = 0.05;

/** First step the excess overlap passes `limit`, or -1. */
function firstOver(run: Run, limit: number): number {
  return run.readings.find((r) => r.excess > limit)?.step ?? -1;
}

function play(scene: Scene, steps: number): Run {
  const run = runScene(core, scene, steps, 1, true);
  const pair = run.deepest.pair;
  console.log(
    `[16.0] ${scene.name}: deepest excess ${run.deepest.excess.toFixed(3)} m (raw ${run.deepest.depth.toFixed(3)}) at step ${run.deepest.step}` +
      `${pair ? `, ${pair.kind} ${pair.partA} / ${pair.partB}` : ''}; starts step ${run.start} (5 mm), ${firstOver(run, DEEP)} (5 cm); ` +
      `${run.broken.size} beams broken, first break ${run.firstBreak}; max vessels ${Math.max(...run.readings.map((r) => r.vessels))}; hash ${run.hash}`,
  );
  const file = scene.name.replace(/[^a-z0-9.-]+/gi, '_');
  writeFileSync(new URL(`${file}.rcrd`, OUT), run.recording!);
  const rows = run.readings.map((r) => `${r.step}\t${r.count}\t${r.deepest.toFixed(4)}\t${r.excess.toFixed(4)}\t${r.broken}\t${r.vessels}`);
  writeFileSync(new URL(`${file}.tsv`, OUT), `step\tpairs\tdeepest\texcess\tbroken\tvessels\n${rows.join('\n')}\n`);
  return run;
}

test('the oracle reads nothing on an intact craft sitting still', () => {
  const run = runScene(core, hopperHardLanding(HOPPER, 0), 120, 4);
  assert.equal(run.deepest.excess, 0, 'a craft at rest overlaps no more than it did at spawn');
});

test('broken legs: the compact leg with its bracket cut to one beam, at 3 and 6 m/s', () => {
  for (const speed of [3, 6]) {
    const control = runScene(core, hopperHardLanding(compactHopperText(HOPPER), speed), 450, 2);
    assert.ok(control.deepest.excess < 0.005, `the intact compact hopper at ${speed} m/s should not self-penetrate (${control.deepest.excess})`);
    const run = play(compactLegCut(core, HOPPER, speed), 450);
    assert.ok(run.deepest.excess > 0.2, `${speed} m/s: a leg foot should go through the pod, deepest ${run.deepest.excess}`);
    assert.equal(run.deepest.pair?.kind, 'sc');
  }
});

test('broken legs: the page hard landing of the welded hopper on its rough spots, 6 and 7 m/s', () => {
  for (const speed of [6, 7]) {
    let deepest = 0;
    for (const spot of ROUGH_SPOTS) {
      const run = play(hopperHardLanding(HOPPER, speed, spot), 450);
      deepest = Math.max(deepest, run.deepest.excess);
    }
    assert.ok(deepest > 0.2, `${speed} m/s: a snapped leg should go well into the hull on at least one rough spot, deepest ${deepest}`);
  }
  const calm = runScene(core, hopperHardLanding(HOPPER, 3), 300, 2);
  assert.equal(calm.broken.size, 0);
  assert.ok(calm.deepest.excess < 0.005, '3 m/s on the pad breaks nothing and self-penetrates nothing');
});

test('wing fold: a soft crash landing at 3 and 6 m/s sink rate, the right wing root cut to two beams', () => {
  const settings = { bank: 20, forward: 20, rootKeep: 2 };
  for (const sink of [3, 6]) {
    const control = play(softWingCrash(PLANE, { sink, bank: 20, forward: 20 }), 300);
    const run = play(softWingCrash(PLANE, { sink, ...settings }), 300);
    assert.ok(run.deepest.excess > 0.25, `${sink} m/s: the wing should fold into the tail and fuselage, deepest ${run.deepest.excess}`);
    assert.ok(run.deepest.excess > control.deepest.excess + 0.15, `${sink} m/s: the damaged root should add to the intact landing's overlap (${control.deepest.excess})`);
    assert.equal(Math.max(...run.readings.map((r) => r.vessels)), 1, `${sink} m/s: the wing stays attached (one vessel)`);
    const wing = [...run.byParts].filter(([k]) => k.includes('wingR'));
    assert.ok(wing.length > 0 && Math.max(...wing.map(([, v]) => v.excess)) > 0.25);
  }
});

test('the scenes are deterministic: the same hash twice', () => {
  const a = runScene(core, softWingCrash(PLANE, { sink: 3, bank: 20, forward: 20, rootKeep: 2 }), 120, 20);
  const b = runScene(core, softWingCrash(PLANE, { sink: 3, bank: 20, forward: 20, rootKeep: 2 }), 120, 20);
  assert.equal(a.hash, b.hash);
});
