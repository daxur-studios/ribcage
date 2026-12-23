/** Purpose: the sky crane walker stands, and walks forward on its own hinges. Value: it moves by the physics, not by animation. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Core } from '../src/core.ts';
import { GAIT, WALKER_DT, WalkerCrash } from '../src/walker-crash.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: WalkerCrash, seconds: number): void => { for (let i = 0; i < seconds / WALKER_DT; i++) c.step(); };
const twist = (c: WalkerCrash): number => Math.max(...c.hull.feet.map(([a, b]) => Math.abs(c.pos[b * 3]! - c.pos[a * 3]!)));

test('stands on four feet without breaking or creeping', () => {
  const c = new WalkerCrash(core);
  run(c, 30);
  assert.equal(c.brokenCount, 0);
  assert.ok(c.load < 0.6, `load ${c.load}`);
  assert.ok(Math.abs(c.walked) < 3, `crept ${c.walked} m`);
  c.dispose();
});

test('walks two cycles straight, lifting one foot at a time, the same way twice', () => {
  const walk = () => {
    const c = new WalkerCrash(core);
    c.walking = true;
    let most = 0;
    for (let i = 0; i < 2 * GAIT.cycle / WALKER_DT; i++) {
      c.step();
      most = Math.max(most, c.hull.feet.filter(([a]) => c.pos[a * 3 + 1]! > 11).length);
    }
    const out = { c, most, pos: c.pos.slice() };
    return out;
  };
  const one = walk(), two = walk();
  assert.deepEqual(one.pos, two.pos);
  assert.equal(one.c.brokenCount, 0);
  assert.equal(one.most, 1);
  // The body ends each cycle swayed back from its mean.
  assert.ok(Math.abs(one.c.walked - (2 * GAIT.stride - GAIT.sway)) < 8, `walked ${one.c.walked} m`);
  assert.ok(twist(one.c) < 4, `feet twisted ${twist(one.c)} m`);
  one.c.dispose(); two.c.dispose();
});
