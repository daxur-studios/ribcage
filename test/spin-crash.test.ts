/** Purpose: the spin launcher stands, spins its arm up on a driven hinge, throws its payload clear, and wrecks itself when let go early, cut, blasted or oversped. Value: the failures come from the physics, not animation. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Core } from '../src/core.ts';
import { AXLE, SPEED, SPIN_DT, SpinCrash } from '../src/spin-crash.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: SpinCrash, seconds: number): void => { for (let i = 0; i < seconds / SPIN_DT; i++) c.step(); };
const broken = (c: SpinCrash, ...parts: string[]): number => c.hull.part.filter((p, k) => parts.includes(p) && c.broken[k]).length;
/** A launcher at full speed. */
const spinning = (): SpinCrash => { const c = new SpinCrash(core); c.spinUp(); run(c, 40); return c; };
const far = (c: SpinCrash): number => { const [x, y, z] = c.payloadAt; return Math.hypot(x, y - AXLE, z); };

test('stands without breaking', () => {
  const c = new SpinCrash(core);
  run(c, 20);
  assert.equal(c.brokenCount, 0);
  assert.ok(c.load < 0.6, `load ${c.load}`);
  c.dispose();
});

test('spins up with both halves of the arm opposite, and throws the payload clear the same way twice', () => {
  const launch = () => {
    const c = spinning();
    assert.equal(c.brokenCount, 0);
    assert.equal(c.speed, SPEED);
    const [a, b] = c.hull.tips.map(n => [c.pos[n * 3]!, c.pos[n * 3 + 1]! - AXLE]);
    assert.ok(Math.hypot(a![0]! + b![0]!, a![1]! + b![1]!) < 5, 'the two ends are no longer opposite');
    c.release();
    run(c, 10);
    return c;
  };
  const one = launch(), two = launch();
  assert.ok(one.released && one.launch > 300, `left at ${one.launch} m/s`);
  assert.ok(far(one) > 1500, `only got ${far(one)} m`);
  assert.equal(broken(one, 'arm', 'casing', 'support', 'payload'), 0);
  assert.deepEqual(one.pos, two.pos);
  one.dispose();
  two.dispose();
});

test('a release at the wrong moment sends the payload into the casing', () => {
  const c = spinning();
  c.release(true);
  run(c, 15);
  assert.ok(broken(c, 'casing') > 0, 'the casing is whole');
  assert.ok(far(c) < 1000, `the payload got ${far(c)} m away`);
  c.dispose();
});

for (const [name, act, seconds] of [
  ['the arm is cut near the hub', (c: SpinCrash) => c.cutArm(), 20],
  ['a charge goes off beside a frame', (c: SpinCrash) => c.blastFoot(), 10],
] as const) {
  test(`wrecks itself when ${name}`, () => {
    const c = spinning();
    act(c);
    run(c, seconds);
    assert.ok(broken(c, 'arm', 'casing') > 15, `only ${broken(c, 'arm', 'casing')} broke`);
    c.dispose();
  });
}

test('the payload end tears off when it is driven past its limit', () => {
  const c = spinning();
  c.overspeed();
  run(c, 25);
  assert.ok(broken(c, 'arm') > 0 && broken(c, 'casing') > 0, 'nothing gave');
  const n = c.hull.tips[0] * 3;
  assert.ok(Math.hypot(c.pos[n]!, c.pos[n + 1]! - AXLE) > 500, 'the end of the arm held');
  c.dispose();
});
