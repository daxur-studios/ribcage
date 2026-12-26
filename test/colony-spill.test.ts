/** The colony's contents: water stays put until the hull breaks, nothing is made or lost, and what escapes keeps its momentum or reaches the ground. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DT, ONE_G_SPIN, SOIL } from '../src/colony-crash.ts';
import { ColonySpill, type Tally } from '../src/colony-spill.ts';
import { Core } from '../src/core.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (s: ColonySpill, seconds: number): void => { for (let i = 0; i < seconds / DT; i++) { s.step(); heartbeat(s.time); } };
const total = (t: Tally): number => t.aboard + t.flying + t.ground + t.vapour + t.gone;
const same = (a: number, b: number, what: string): void => assert.ok(Math.abs(a / b - 1) < 1e-9, `${what}: ${a} from ${b}`);

test('a whole colony holds its lakes, and they weigh on the hull', () => {
  const dry = new ColonySpill(core, { place: 'orbit', water: 0, spin: ONE_G_SPIN }), wet = new ColonySpill(core, { place: 'orbit', water: 20, spin: ONE_G_SPIN });
  try {
    same(wet.crash.totalMass - dry.crash.totalMass, wet.waterTally.aboard, 'weight added by the water');
    assert.ok(SOIL > 0 && dry.soilTally.aboard > 1e12);
    const before = wet.water.slice();
    run(dry, 5); run(wet, 5);
    assert.ok(wet.crash.load > dry.crash.load * 1.3, `${wet.crash.load} against ${dry.crash.load}`);
    assert.equal(wet.crash.brokenCount, 0);
    assert.equal(wet.flying, 0);
    assert.deepEqual(wet.water, before);
  } finally { dry.dispose(); wet.dispose(); }
});

test('spun apart in orbit, the water pours out, and mass and momentum hold', () => {
  const s = new ColonySpill(core, { place: 'orbit', water: 20, spin: ONE_G_SPIN });
  try {
    const water = total(s.waterTally), soil = total(s.soilTally);
    s.crash.target = ONE_G_SPIN * Math.sqrt(8);
    run(s, 45);
    same(total(s.waterTally), water, 'water');
    same(total(s.soilTally), soil, 'soil');
    assert.ok(s.waterTally.flying > 0.5 * water, `${s.waterTally.flying / water} of the water is out`);
    assert.ok(s.waterTally.ground === 0 && s.waterTally.vapour > 0 && s.air < 1.2e12);
    // Pieces move at hundreds of m/s; the whole should stay where it was.
    const drift = Math.hypot(...s.momentum) / s.crash.totalMass;
    assert.ok(drift < 3, `the whole drifts at ${drift} m/s`);
  } finally { s.dispose(); }
});

test('letting go of the colony does not throw its water off the floor', () => {
  const s = new ColonySpill(core, { place: 'moon', water: 20, spin: ONE_G_SPIN });
  try {
    run(s, 3);
    s.drop(400, 150);
    run(s, 4);
    assert.ok(!s.crash.impact && s.crash.brokenCount === 0, 'still falling, still whole');
    assert.equal(s.flying, 0);
  } finally { s.dispose(); }
});

test('dropped on the Moon, water and soil end up on the ground, the same way twice', () => {
  const crash = (seconds: number): [bigint, number, number] => {
    const s = new ColonySpill(core, { place: 'moon', water: 20, spin: ONE_G_SPIN });
    try {
      const water = total(s.waterTally), soil = total(s.soilTally);
      s.drop(400, 150);
      run(s, seconds);
      same(total(s.waterTally), water, 'water');
      same(total(s.soilTally), soil, 'soil');
      if (seconds > 40) {
        assert.ok(s.waterTally.ground > 0.9 * water, `${s.waterTally.ground / water} of the water landed`);
        assert.ok(s.soilTally.ground > 0.9 * soil, `${s.soilTally.ground / soil} of the soil landed`);
        assert.ok(s.pool.every(h => Number.isFinite(h) && h >= 0));
        assert.ok(s.crash.ground!.some((h, k) => h > s.crash.relief![k]! + 10), 'the ground grew');
      }
      return [s.crash.world.stateHash, s.flying, s.pool.reduce((a, h) => a + h, 0)];
    } finally { s.dispose(); }
  };
  crash(45);
  assert.deepEqual(crash(15), crash(15));
});
