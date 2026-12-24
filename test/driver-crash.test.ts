/** Purpose: the mass driver stands, throws its sled off the tip undamaged, and wrecks itself when abused. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Core } from '../src/core.ts';
import { DRIVER_DT, DriverCrash, OVERTHRUST, START } from '../src/driver-crash.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: DriverCrash, seconds: number): void => { for (let i = 0; i < seconds / DRIVER_DT; i++) c.step(); };
const broken = (c: DriverCrash, ...parts: string[]): number => c.hull.part.filter((p, k) => parts.includes(p) && c.broken[k]).length;

test('the track stands with the sled parked on it', () => {
  const c = new DriverCrash(core);
  run(c, 10);
  assert.equal(c.brokenCount, 0);
  assert.equal(c.held, 4);
  assert.ok(c.load < 1, `load ${c.load}`);
  assert.ok(c.sledAt[0] < START + 60, `the sled crept to ${c.sledAt[0]}`);
  c.dispose();
});

test('a launch throws the sled clear and breaks nothing, the same every time', () => {
  const once = (): [number, number, number] => {
    const c = new DriverCrash(core);
    c.drop();
    run(c, 14);
    assert.ok(c.away);
    assert.ok(c.launch > 400, `left at ${c.launch}`);
    assert.equal(c.brokenCount, 0);
    assert.ok(c.sledAt[0] > 2000 && c.sledAt[1] > 600, `reached ${c.sledAt}`);
    const at = c.sledAt;
    c.dispose();
    return at;
  };
  assert.deepEqual(once(), once());
});

test('too much thrust shakes the sled apart and damages the curve', () => {
  const c = new DriverCrash(core);
  c.drop(OVERTHRUST);
  run(c, 12);
  assert.ok(broken(c, 'sled') > 4, `sled ${broken(c, 'sled')}`);
  assert.ok(broken(c, 'rail', 'girder', 'pylon') > 10, `track ${broken(c, 'rail', 'girder', 'pylon')}`);
  c.dispose();
});

test('a span dropped out of the track breaks the sled that runs into it', () => {
  const c = new DriverCrash(core);
  c.cutTrack(225);
  c.drop();
  run(c, 12);
  assert.ok(broken(c, 'sled') > 4, `sled ${broken(c, 'sled')}`);
  assert.ok(c.launch < 350, `left at ${c.launch}`);
  c.dispose();
});

test('a charge at a pylon brings the track down and the sled never leaves it', () => {
  const c = new DriverCrash(core);
  c.blastPylon(200);
  c.drop();
  run(c, 20);
  assert.ok(broken(c, 'pylon') > 20, `pylons ${broken(c, 'pylon')}`);
  assert.ok(broken(c, 'rail', 'girder') > 50, `track ${broken(c, 'rail', 'girder')}`);
  assert.ok(!c.away);
  assert.ok(c.sledAt[1] < 30, `the sled is at ${c.sledAt[1]}`);
  c.dispose();
});
