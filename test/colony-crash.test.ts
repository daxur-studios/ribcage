/** The coarse colony: spin comes from the motors and loads the hull, too much spin tears it, and a drop breaks it the same way twice. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ColonyCrash, DT, G, ONE_G_SPIN, RADIUS } from '../src/colony-crash.ts';
import { Core } from '../src/core.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: ColonyCrash, seconds: number): void => { for (let i = 0; i < seconds / DT; i++) { c.step(); heartbeat(c.tick * DT); } };

test('motors spin the colony up to one g and stop it again without breaking a beam', () => {
  const c = new ColonyCrash(core);
  try {
    c.target = ONE_G_SPIN;
    run(c, 45);
    assert.ok(Math.abs(c.spin * c.spin * RADIUS / G - 1) < 0.01, `${c.spin} rad/s`);
    assert.ok(c.load > 0.1 && c.load < 0.9, `spin loads the hull: ${c.load}`);
    c.target = 0;
    run(c, 45);
    assert.ok(Math.abs(c.spin) < 1e-4, `${c.spin} rad/s`);
    assert.equal(c.brokenCount, 0);
  } finally { c.dispose(); }
});

test('spinning far past one g tears the hull apart', () => {
  const c = new ColonyCrash(core, { spin: ONE_G_SPIN });
  try {
    c.target = ONE_G_SPIN * Math.sqrt(8);
    run(c, 60);
    assert.ok(c.brokenCount > 100, `${c.brokenCount} broken`);
  } finally { c.dispose(); }
});

test('a falling colony breaks up on the ground, stays finite and repeats exactly', () => {
  const crash = (): [bigint, number] => {
    const c = new ColonyCrash(core, { spin: ONE_G_SPIN });
    try {
      c.drop(400, 150);
      run(c, 6);
      assert.equal(c.brokenCount, 0, 'free fall breaks nothing');
      run(c, 34);
      assert.ok(c.impact && c.impact.speed > 400, 'it hit the ground');
      assert.ok(c.brokenCount > 300, `${c.brokenCount} broken`);
      assert.ok(c.pos.every(v => Number.isFinite(v) && Math.abs(v) < 2e5), 'every joint is still near the site');
      return [c.world.stateHash, c.brokenCount];
    } finally { c.dispose(); }
  };
  assert.deepEqual(crash(), crash());
});
