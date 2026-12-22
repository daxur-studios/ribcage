/** The coarse colony: spin comes from the motors and loads the hull, too much spin tears it, and a drop breaks it the same way twice. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BULK, ColonyCrash, DT, G, GROUND_CELL, GROUND_N, ONE_G_SPIN, RADIUS } from '../src/colony-crash.ts';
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

test('wreckage lands on wreckage and settles into ground of the same mass, the same way twice', () => {
  const crash = (): [bigint, number, number] => {
    const c = new ColonyCrash(core, { spin: ONE_G_SPIN, collide: true, rubble: true });
    const { mass } = c.hull;
    const energy = (): number => {
      let e = 0;
      for (let n = 0; n < mass.length; n++) if (!c.settled[n]) {
        const v = Math.hypot(...[0, 1, 2].map(k => (c.pos[n * 3 + k]! - c.was[n * 3 + k]!) / DT));
        e += mass[n]! * (v * v / 2 + G * c.pos[n * 3 + 1]!);
      }
      return e;
    };
    try {
      c.drop(400, 150);
      let touches = 0, most = Infinity;
      const half = GROUND_CELL * (GROUND_N - 1) / 2;
      for (let i = 0; i < 110 / DT; i++) {
        const before = c.ground!.slice();
        c.step();
        for (let n = 0; n < mass.length; n++) if (!c.settled[n] && c.pos[n * 3 + 1]! - c.rest[n]! - c.groundAt(c.pos[n * 3]!, c.pos[n * 3 + 2]!) < 10) {
          const k = Math.floor((c.pos[n * 3]! + half) / GROUND_CELL) + Math.floor((c.pos[n * 3 + 2]! + half) / GROUND_CELL) * GROUND_N;
          for (const at of [k, k + 1, k + GROUND_N, k + GROUND_N + 1]) assert.equal(c.ground![at], before[at], `the ground rose under live joint ${n} and would throw it`);
        }
        heartbeat(c.tick * DT);
        if (!c.impact) continue;
        touches += c.world.craftPairs().kind.length;
        if (i % 15 === 0) { const e = energy(); assert.ok(e <= most * 1.01, `energy rose from ${most} to ${e} J at step ${i}`); most = Math.min(most, e); }
      }
      assert.ok(touches > 100, `${touches} touches`);
      assert.ok(c.settledCount > 700, `${c.settledCount} settled`);
      const buried = mass.reduce((a, m, n) => a + m * c.settled[n]!, 0);
      const risen = c.ground!.reduce((a, h) => a + h, 0) * GROUND_CELL * GROUND_CELL * BULK;
      assert.ok(risen <= buried * 1.0001 && risen > buried * 0.95, `${risen} kg of new ground from ${buried} kg of wreckage`);
      assert.ok(c.pos.every(v => Number.isFinite(v) && Math.abs(v) < 2e5), 'every joint is still near the site');
      return [c.world.stateHash, c.brokenCount, c.settledCount];
    } finally { c.dispose(); }
  };
  assert.deepEqual(crash(), crash());
});
