/**
 * Purpose: plan 014, phase 14.8: the catch tower, built live and breakable. The tower is a steel
 * lattice pinned at its base, the arms are steel trusses on hinge joints locked with a break
 * torque, the booster is a thin-walled tank. A 1.5 t booster and a 200 t one are dropped onto the
 * open arms, which close under them and lock. The tests hold what survives (nothing yields, the
 * tower stands) and what must not (an overloaded drop crushes the tank, a shove buckles the tower,
 * an overweight booster yields the arms), and a second live booster flung at the tower (14.8, the
 * ram: a slow bump holds, a fast hit breaks tower members or crushes the rammer, and a booster
 * already on the arms survives or not by size). The final hashes are pinned.
 * Value: the demo scene is a regression test with measured numbers, and "stands" and "holds" are
 * results of the solver, not of rigid parts.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { catchScene, closeAngle, FULL, STOCK, type CatchSpec, type Hit, type Ram, CATCH_RAM_RECORDINGS } from '../src/catch-scenes.ts';
import { measureCatch, type Measure } from '../src/catch-measure.ts';
import { Core } from '../src/core.ts';
import { runScene } from '../src/collision-scenes.ts';
import { encodeRecording } from '../src/recording.ts';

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
  assert.equal(r.hash, 6460058151090515881n);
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
  assert.equal(r.hash, 9469659949745728892n);
});

test('a booster dropped beyond the arms is rejected', () => {
  const r = run(STOCK, 6, 900);
  assert.ok(r.boosterY < 5, `the booster is on the ground (mean y ${r.boosterY})`);
  assert.equal(r.jointBroken, 0);
  assert.ok(r.maxStrain.armL < YIELD && r.by.armL.yields === 0, 'the arms are untouched');
  assert.ok(r.towerDrift < 0.15, `the tower stands (column and head moved ${r.towerDrift} m)`);
  assert.equal(r.hash, 8108228654624438696n);
});

test('an overloaded drop crushes the booster tank, and the live arms and tower stay standing', () => {
  const r = run({ ...STOCK, boosterMass: 15000, dropHeight: 6 }, 0, 1500);
  assert.ok(r.by.booster.yields > 50 && r.by.booster.breaks > 20, `the tank crushes (${r.by.booster.yields} yields, ${r.by.booster.breaks} breaks)`);
  assert.equal(r.first?.part, 'booster', 'the thin-walled tank gives first');
  // The largest piece topples or stays balanced on end, up to 7.5 m tall (ER 014, 2026-12-24).
  assert.ok(r.boosterHeight < 9, `the crushed booster is short (${r.boosterHeight} m tall)`);
  assert.equal(r.by.tower.yields + r.by.armL.yields + r.by.armR.yields, 0, 'the steel structure holds');
  assert.equal(r.hash, 7764176348288050057n); // moved in 15.13: the per-end ground drain under the crushed tank
});

test('a booster heavier than the full-scale arms yields them', () => {
  const r = run({ ...FULL, boosterMass: 800000 }, 0, 1500);
  assert.ok(r.by.armL.yields > 0 && r.by.armR.yields > 0, `both arms yield (${r.by.armL.yields}, ${r.by.armR.yields})`);
  // The arms give within a step of each other, so either may be first (ER 014, 2026-12-24).
  assert.ok(r.first?.part === 'armL' || r.first?.part === 'armR', `an arm member is the first to give (${r.first?.part})`);
  assert.ok(r.boosterY < 10, `the booster ends on the ground (mean y ${r.boosterY})`);
  assert.equal(r.hash, 3742529197260590183n);
});

test('a hard shove buckles the tower', () => {
  const r = run(STOCK, 0, 900, { at: 400, steps: 30, force: [24e6, 0, 0], above: 15 });
  assert.ok(r.by.tower.yields >= 10 && r.by.tower.breaks >= 1, `tower members yield and break (${r.by.tower.yields} yields, ${r.by.tower.breaks} breaks)`);
  assert.equal(r.first?.part, 'tower', 'a tower member is the first to give');
  assert.ok(r.maxStrain.tower > 3 * YIELD, `the worst tower member is far past yield (strain ${r.maxStrain.tower})`);
  assert.ok(r.towerDrift > 5, `the tower bends over (moved ${r.towerDrift} m)`);
  assert.ok(r.baseDrift < 1e-9, 'the pinned base does not move');
  assert.equal(r.hash, 11092393320550811534n);
});

// ---- a second booster rams the tower (live beams on both sides, craft-against-craft contact) -------

/** Rams `spec`'s tower with a booster of the same size flying at `speed` m/s toward -x, its axis at `height`. */
function ram(spec: CatchSpec, steps: number, over: Ram): Measure {
  return measureCatch(core, catchScene(spec, 0, steps, { ram: over }));
}
const alone = (speed: number, height: number): Ram => ({ at: 30, speed, height, alone: true });
const caught = (speed: number, height: number): Ram => ({ at: 420, speed, height });

test('ram: a 200 t booster at 5 m/s bounces off the full-scale tower and nothing yields', () => {
  const r = ram(FULL, 180, alone(5, 20));
  assert.equal(r.yields + r.breaks, 0, 'no member of either craft yields');
  assert.ok(r.ram!.impactStep > 60 && r.ram!.impactStep < 100, `it arrives at step ${r.ram!.impactStep}`);
  assert.ok(r.ram!.speedAfter < 0, `it rebounds (${-r.ram!.speedAfter} m/s back)`);
  assert.ok(r.towerDrift > 0.2 && r.towerDrift < 1, `the tower flexes (${r.towerDrift} m) and stands (head down ${r.headDrop} m)`);
  assert.ok(r.headDrop < 0.1 && r.baseDrift < 1e-9);
  assert.equal(r.hash, 2415715005531607574n);
});

test('ram: a 1.5 t booster at 5 m/s bounces off the stock tower, both undamaged', () => {
  const r = ram(STOCK, 180, alone(5, 18));
  assert.equal(r.yields + r.breaks, 0);
  assert.ok(r.ram!.speedAfter < 0 && r.towerDrift < 0.1);
  assert.equal(r.hash, 5580392914129539991n);
});

test('ram: a 1.5 t booster at 60 m/s is crushed against the stock tower, which does not yield', () => {
  const r = ram(STOCK, 200, alone(60, 18));
  assert.equal(r.first?.part, 'rammer', 'the rammer gives first');
  assert.ok(r.by.rammer.yields >= 30 && r.by.rammer.breaks >= 20, `the rammer's tank crushes (${r.by.rammer.yields} yields, ${r.by.rammer.breaks} breaks)`);
  assert.equal(r.by.tower.yields + r.by.tower.breaks + r.by.armL.yields + r.by.armR.yields, 0, 'the 400 t steel tower takes it without a yield');
  assert.ok(r.towerDrift < 0.15, `the tower stands (${r.towerDrift} m)`);
  assert.equal(r.hash, 11261835549322159518n);
});

test('ram: a 200 t booster at 30 m/s breaks tower members and leans the head over', () => {
  const r = ram(FULL, 300, alone(30, 20));
  assert.equal(r.first?.part, 'tower', 'a tower member is the first to give');
  assert.ok(r.by.tower.yields >= 20 && r.by.tower.breaks >= 2, `tower members yield and break (${r.by.tower.yields} yields, ${r.by.tower.breaks} breaks)`);
  assert.equal(r.by.rammer.breaks, 0, 'the rammer tank does not break');
  assert.ok(r.headDrop > 2 && r.headDrop < 10 && r.headShift < -2, `the head leans away (${r.headShift} m in x, ${r.headDrop} m down)`);
  assert.ok(r.baseDrift < 1e-9);
  assert.equal(r.hash, 3720132150916166256n);
});

test('ram: a 200 t booster at 60 m/s brings the full-scale tower down', () => {
  const r = ram(FULL, 600, alone(60, 20));
  assert.equal(r.first?.part, 'tower');
  assert.ok(r.by.tower.breaks >= 10 && r.by.tower.yields >= 40, `the tower's members break (${r.by.tower.yields} yields, ${r.by.tower.breaks} breaks)`);
  assert.ok(r.by.armL.yields + r.by.armR.yields > 0, 'the arms are dragged into it and yield');
  assert.ok(r.headDrop > 15, `the head comes down (${r.headDrop} m)`);
  assert.equal(r.hash, 712827665929639413n);
});

test('ram: a 1.5 t booster at 30 m/s against the stock tower mid-height leaves the caught booster hanging', () => {
  const r = ram(STOCK, 570, caught(30, 18));
  assert.ok(r.by.rammer.yields >= 30 && r.by.rammer.breaks >= 5, `the rammer crushes (${r.by.rammer.yields} yields, ${r.by.rammer.breaks} breaks)`);
  assert.equal(r.by.tower.yields + r.by.armL.yields + r.by.armR.yields + r.by.booster.yields, 0, 'tower, arms and caught booster are untouched');
  assert.ok(r.boosterY > 30 && r.boosterHeight > 11.5 && r.boosterSpeed < 0.2, `the booster hangs on (y ${r.boosterY}, ${r.boosterHeight} m tall)`);
  assert.equal(r.hash, 2071144311239794604n);
});

test('ram: the same hit at the head (booster height) shakes the caught booster but it holds', () => {
  const r = ram(STOCK, 570, caught(30, 34));
  assert.ok(r.by.rammer.yields >= 5, `the rammer yields (${r.by.rammer.yields} yields, ${r.by.rammer.breaks} breaks)`);
  assert.equal(r.by.tower.yields + r.by.armL.yields + r.by.armR.yields, 0, 'tower and arms hold');
  assert.ok(r.by.booster.yields <= 3 && r.boosterY > 30 && r.boosterHeight > 11.5, `the booster stays on the arms (${r.by.booster.yields} yields, y ${r.boosterY}, ${r.boosterHeight} m tall)`);
  assert.equal(r.hash, 3900347418857455025n);
});

test('ram: a 200 t booster at 30 m/s into the full-scale tower with a 200 t booster on the arms drops it', () => {
  const r = ram(FULL, 1020, caught(30, 20));
  assert.ok(r.by.tower.yields >= 20, `the tower yields (${r.by.tower.yields})`);
  assert.ok(r.by.armL.yields > 0 && r.by.armR.yields > 0, 'both arms yield');
  assert.ok(r.boosterY < 10, `the caught booster ends on the ground (mean y ${r.boosterY})`);
  assert.equal(r.hash, 7045981536107693395n);
});

test('ram: the recorded fixtures are what this build records (native replay: cargo test --test mech_scenes)', () => {
  for (const f of CATCH_RAM_RECORDINGS) {
    const fixture = new Uint8Array(readFileSync(new URL(`./fixtures/${f.file}`, import.meta.url)));
    const { recording } = runScene(core, catchScene(f.spec, 0, f.steps, { ram: f.ram }).scene);
    assert.deepEqual(encodeRecording(recording), fixture, `${f.file} is what this build records (run scripts/catch-ram-recordings.mjs after a change)`);
  }
});
