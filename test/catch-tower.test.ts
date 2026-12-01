/**
 * Purpose: plan 014, phase 14.8: the catch tower, built live and breakable. The tower is a steel
 * lattice pinned at its base, the arms are steel trusses on hinge joints locked with a break
 * torque, the booster is a thin-walled tank. A 1.5 t booster and a 200 t one are dropped onto the
 * open arms, which close under them and lock. The tests hold what survives (nothing yields, the
 * tower stands) and what must not (an overloaded drop crushes the tank, a shove buckles the tower,
 * an overweight booster yields the arms). The final hashes are pinned.
 * Value: the demo scene is a regression test with measured numbers, and "stands" and "holds" are
 * results of the solver, not of rigid parts.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { catchScene, closeAngle, FULL, STOCK, type CatchSpec, type Hit } from '../src/catch-scenes.ts';
import { measureCatch, type Measure } from '../src/catch-measure.ts';
import { Core } from '../src/core.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

const SIXTY_SECONDS = 3600;
/** The strain the core first reports a steel member yielding at (its events read 0.0176 to 0.0206). */
const YIELD = 0.0175;

function run(spec: CatchSpec, x: number, steps: number, hit?: Hit): Measure {
  return measureCatch(core, catchScene(spec, x, steps, hit ? { hit } : {}));
}

test('the stock booster is caught by the live arms and held for 60 s', () => {
  const r = run(STOCK, 0, SIXTY_SECONDS);
  const closed = closeAngle(STOCK);
  assert.ok(r.contactStep > 30, `the arms close before the booster touches them (first contact at step ${r.contactStep})`);
  assert.equal(r.yields, 0, 'no member yields');
  assert.equal(r.breaks, 0, 'no member breaks');
  assert.equal(r.jointBroken, 0, 'neither arm lock gives way');
  for (const k of ['tower', 'armL', 'armR', 'booster'] as const) assert.ok(r.maxStrain[k] < YIELD, `${k} members stay below yield (largest strain ${r.maxStrain[k]})`);
  for (const a of r.angles) assert.ok(Math.abs(a - closed) < 0.03, `an arm holds its angle (${a}) near closed (${closed})`);
  assert.ok(r.boosterY > 30 && r.boosterY < 36, `the booster hangs from the arms (mean y ${r.boosterY})`);
  assert.ok(r.boosterHeight > 11.5, `the booster hangs upright, not tipped over (${r.boosterHeight} m tall)`);
  assert.ok(r.boosterSpeed < 0.05, `the booster is at rest over the last second (${r.boosterSpeed} m moved)`);
  assert.ok(r.baseDrift < 1e-9, 'the pinned base does not move');
  assert.ok(r.towerDrift < 0.15, `the tower stands (column and head moved ${r.towerDrift} m)`);
  assert.equal(r.hash, 3003553841743126651n);
});

test('the full-scale 200 t booster is caught and held for 60 s without a yield', () => {
  const r = run(FULL, 0, SIXTY_SECONDS);
  assert.equal(r.yields, 0, 'no member yields');
  assert.equal(r.breaks, 0, 'no member breaks');
  assert.equal(r.jointBroken, 0, 'neither arm lock gives way');
  assert.ok(r.maxStrain.armL < 1.2 * YIELD, `the arms work close to yield, not far past it (${r.maxStrain.armL})`);
  assert.ok(r.maxStrain.tower < YIELD, `the tower is below yield (${r.maxStrain.tower})`);
  assert.ok(r.boosterY > 25 && r.boosterHeight > 26, `the booster hangs upright (mean y ${r.boosterY}, ${r.boosterHeight} m tall)`);
  assert.ok(r.boosterSpeed < 1.5, `it sways but stays (moved ${r.boosterSpeed} m in the last second)`);
  assert.ok(r.baseDrift < 1e-9, 'the pinned base does not move');
  assert.ok(r.towerDrift > 0.5 && r.towerDrift < 3, `the tower visibly flexes and stands (moved ${r.towerDrift} m)`);
  assert.equal(r.hash, 16059754755709942671n);
});

test('a booster dropped beyond the arms is rejected', () => {
  const r = run(STOCK, 6, 900);
  assert.ok(r.boosterY < 5, `the booster is on the ground (mean y ${r.boosterY})`);
  assert.equal(r.jointBroken, 0);
  assert.ok(r.maxStrain.armL < YIELD && r.by.armL.yields === 0, 'the arms are untouched');
  assert.ok(r.towerDrift < 0.15, `the tower stands (column and head moved ${r.towerDrift} m)`);
  assert.equal(r.hash, 4802477939228820116n);
});

test('an overloaded drop crushes the booster tank, and the live arms and tower stay standing', () => {
  const r = run({ ...STOCK, boosterMass: 15000, dropHeight: 6 }, 0, 1500);
  assert.ok(r.by.booster.yields > 50 && r.by.booster.breaks > 20, `the tank crushes (${r.by.booster.yields} yields, ${r.by.booster.breaks} breaks)`);
  assert.equal(r.first?.part, 'booster', 'the thin-walled tank gives first');
  assert.ok(r.boosterHeight < 5, `the crushed booster is short (${r.boosterHeight} m tall)`);
  assert.equal(r.by.tower.yields + r.by.armL.yields + r.by.armR.yields, 0, 'the steel structure holds');
  assert.equal(r.hash, 10981406878462715282n);
});

test('a booster heavier than the full-scale arms yields them', () => {
  const r = run({ ...FULL, boosterMass: 800000 }, 0, 1500);
  assert.ok(r.by.armL.yields > 0 && r.by.armR.yields > 0, `both arms yield (${r.by.armL.yields}, ${r.by.armR.yields})`);
  assert.equal(r.first?.part, 'armL', 'an arm member is the first to give');
  assert.ok(r.boosterY < 10, `the booster ends on the ground (mean y ${r.boosterY})`);
  assert.equal(r.hash, 13340046848975270206n);
});

test('a hard shove buckles the tower', () => {
  const r = run(STOCK, 0, 900, { at: 400, steps: 30, force: [24e6, 0, 0], above: 15 });
  assert.ok(r.by.tower.yields >= 10 && r.by.tower.breaks >= 1, `tower members yield and break (${r.by.tower.yields} yields, ${r.by.tower.breaks} breaks)`);
  assert.equal(r.first?.part, 'tower', 'a tower member is the first to give');
  assert.ok(r.maxStrain.tower > 3 * YIELD, `the worst tower member is far past yield (strain ${r.maxStrain.tower})`);
  assert.ok(r.towerDrift > 5, `the tower bends over (moved ${r.towerDrift} m)`);
  assert.ok(r.baseDrift < 1e-9, 'the pinned base does not move');
  assert.equal(r.hash, 17011107137074115688n);
});
