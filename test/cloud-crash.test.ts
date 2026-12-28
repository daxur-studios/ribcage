/** The cloud base on the shared crash module: its bags lift what they displace, it hangs level, recovers from one lost bag and goes down with four. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BAYS, CloudCrash, VENUS, cloudBase } from '../src/cloud-crash.ts';
import { Core } from '../src/core.ts';
import { GasBags } from '../src/gas-bags.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: CloudCrash, seconds: number): void => { for (let i = 0; i < seconds / c.dt; i++) { c.step(); heartbeat(c.tick * c.dt); } };
const G = 8.87;

/** What the pressure on bag 0 adds up to, N. */
function pull(bags: GasBags, nodes: Float64Array, broken: Uint8Array, dt = 0): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0], own = new Set(bags.of.bags[0]!.joints), carried = bags.carried[0]! * own.size * G;
  bags.press(nodes, broken, dt, (n, x, y, z) => { if (own.has(n)) { sum[0] += x; sum[1] += y; sum[2] += z; } });
  sum[1] -= carried;
  return sum;
}

test('the pressure on a whole bag adds up to the air it displaces, less its gas', () => {
  const base = cloudBase(), bags = new GasBags(base.gas, base.nodes, G), whole = new Uint8Array(base.beams.length);
  const { density } = bags.outside(VENUS.level + 1), wanted = (volume: number, gas: number): number => (density * volume - gas) * G;
  const [x, y, z] = pull(bags, base.nodes, whole);
  assert.ok(Math.abs(y - wanted(bags.volume[0]!, bags.gas[0]!)) < 0.01 * y, `lifts ${y} N`);
  assert.ok(Math.hypot(x, z) < 1e-6 * y, `drifts by ${Math.hypot(x, z)} N`);
  // Half the gas lifts half as much, from the top of the bag.
  bags.gas[0]! /= 2;
  const half = pull(bags, base.nodes, whole)[1];
  assert.ok(Math.abs(half / y - 0.5) < 0.03, `half the gas lifts ${half / y}`);
});

test('a tear at the top empties a bag, and one at the bottom of a limp bag does not', () => {
  const base = cloudBase(), { ribs } = base.hung[0]!, left = (row: number[]): number => {
    const bags = new GasBags(base.gas, base.nodes, G), broken = new Uint8Array(base.beams.length), full = bags.gas[0]!;
    for (const k of row) broken[k] = 1;
    bags.gas[0]! *= 0.5;
    for (let i = 0; i < 1200; i++) bags.press(base.nodes, broken, 0.05, () => {});
    return bags.gas[0]! / full;
  };
  assert.ok(left(ribs[0]!) < 0.1, `${left(ribs[0]!)} left`);
  assert.ok(left(ribs.at(-1)!) === 0.5, `${left(ribs.at(-1)!)} left`);
});

test('left alone it hangs level and still', () => {
  const c = new CloudCrash(core);
  try {
    const ballast = c.ballast[0]!;
    run(c, 60);
    assert.equal(c.brokenCount, 0);
    assert.ok(Math.abs(c.sunk) < 8 && Math.abs(c.lean()) < 0.5 && Math.abs(c.slope) < 0.5, `sunk ${c.sunk}, lean ${c.lean()}, slope ${c.slope}`);
    assert.equal(c.ballast[0], ballast);
    assert.ok(c.load < 0.8, `load ${c.load}`);
  } finally { c.dispose(); }
});

test('with one corner bag gone it tips, sheds ballast and recovers, the same way every time', () => {
  const [a, b] = [new CloudCrash(core), new CloudCrash(core)];
  try {
    for (const c of [a, b]) { run(c, 1); c.start('one'); }
    run(a, 20); run(b, 20);
    assert.deepEqual(a.pos, b.pos);
    assert.ok(Math.abs(a.slope) > 5, `slope ${a.slope}`);
    run(a, 50);
    assert.equal(a.holding, 11);
    assert.ok(Math.abs(a.slope) < 4 && Math.abs(a.lean()) < 4 && Math.abs(a.sunk) < 20, `slope ${a.slope}, lean ${a.lean()}, sunk ${a.sunk}`);
    assert.ok(a.hull.part.every((p, k) => p === 'fabric' || !a.broken[k]), 'only fabric tore');
  } finally { a.dispose(); b.dispose(); }
});

test('without the four middle bags the deck parts in the middle, and without four on one side it rolls', () => {
  const middle = new CloudCrash(core), side = new CloudCrash(core);
  try {
    middle.start('middle'); side.start('side');
    run(middle, 40); run(side, 40);
    const gone = middle.hull.beams.flatMap((s, k) => middle.broken[k] && middle.hull.part[k] === 'keel' ? [(middle.hull.nodes[s.a * 3]! + middle.hull.nodes[s.b * 3]!) / 2] : []);
    assert.ok(gone.length > 0 && gone.every(x => Math.abs(x) < 600 / BAYS * 2.5), `keel broke at ${gone}`);
    const y = (i: number): number => middle.pos[middle.hull.frames[i]!.keel[0] * 3 + 1]!;
    assert.ok((y(0) + y(BAYS)) / 2 - y(BAYS / 2) > 60, 'the middle hangs under the ends');
    assert.ok(Math.abs(side.lean()) > 40 && side.sunk > 100, `lean ${side.lean()}, sunk ${side.sunk}`);
  } finally { middle.dispose(); side.dispose(); }
});
