/** Planes at the cloud base: what a skin takes from a joint it gives to its corners, and a plane lands, leaves, or tears a bag, on a base that is free to move. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CloudCrash } from '../src/cloud-crash.ts';
import { Core } from '../src/core.ts';
import { Skins, type Touch } from '../src/skins.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: CloudCrash, seconds: number): void => { for (let i = 0; i < seconds / c.dt; i++) { c.step(); heartbeat(c.tick * c.dt); } };
/** Where the middle of the plane is. */
const middle = (c: CloudCrash): [number, number, number] => { const on = c.plane.sections[2]!; return [0, 1, 2].map(k => on.reduce((s, n) => s + c.pos[(c.plane.joint + n) * 3 + k]!, 0) / on.length) as [number, number, number]; };
/** Broken beams of the plane, and kinds of the base's broken parts. */
const lost = (c: CloudCrash): number => c.plane.beams.filter((_, k) => c.broken[c.plane.beam + k]).length;
const torn = (c: CloudCrash): string[] => c.hull.part.flatMap((p, k) => c.broken[k] && p !== 'plane' ? [p] : []);

test('a push on a skin is taken from its corners, force and turn alike, and a face gives way at its limit', () => {
  const pos = new Float64Array([0, 0, 0, 0, 0, 10, 10, 0, 0, 2, 0.3, 3]), speed = [4, -3, 2], dt = 0.05;
  const press = (holds: number, touch: Partial<Touch>): { sum: number[]; turn: number[]; up: number; cut: number[] } => {
    const was = pos.slice(), sum = [0, 0, 0], turn = [0, 0, 0];
    let up = 0;
    for (let k = 0; k < 3; k++) was[9 + k]! -= speed[k]! * dt;
    const skins = new Skins([{ faces: [{ a: 0, b: 1, c: 2, edges: [5, 6, 7] }], holds, deep: 5 }], 1);
    const cut = skins.press([{ joint: 3, radius: 0.5, ...touch }], { pos, was, mass: new Float64Array(4).fill(1000), dt, broken: new Uint8Array(8), push: (n, ...f) => {
      const at = [0, 1, 2].map(k => pos[n * 3 + k]!);
      if (n === 3) up = f[1];
      for (let k = 0; k < 3; k++) { sum[k]! += f[k]!; turn[k]! += at[(k + 1) % 3]! * f[(k + 2) % 3]! - at[(k + 2) % 3]! * f[(k + 1) % 3]!; }
    } }, [1, 0, 0], 0.4);
    return { sum, turn, up, cut };
  };
  for (const touch of [{}, { spring: 1e5, damp: 1e3, wheel: true }]) {
    const { sum, turn, up, cut } = press(1e9, touch);
    assert.ok(up > 0 && cut.length === 0, `pushes up with ${up} N`);
    assert.ok(Math.hypot(...sum) < 1e-9 * up, `left over ${sum} N`);
    // Friction acts at the joint, up to its radius above the face.
    assert.ok(Math.hypot(...turn) < 0.5 * up, `turns by ${turn} Nm`);
  }
  assert.deepEqual(press(1000, {}).cut, [5, 6, 7]);
});

test('a plane lands, brakes and stays put, and nothing breaks', () => {
  const c = new CloudCrash(core);
  try {
    c.visit('land');
    run(c, 26);
    const [x, , z] = middle(c);
    assert.ok(c.pilot!.down && Math.abs(x) < 280 && Math.abs(z) < 5, `at ${x}, ${z}`);
    run(c, 8);
    const [x2, , z2] = middle(c);
    assert.ok(Math.hypot(x2 - x, z2 - z) < 3, `moved ${Math.hypot(x2 - x, z2 - z)} m in 8 s`);
    assert.equal(c.brokenCount, 0);
  } finally { c.dispose(); }
});

test('a plane takes off before the runway ends and climbs away', () => {
  const c = new CloudCrash(core);
  try {
    c.visit('leave');
    const start = middle(c)[1];
    run(c, 18);
    const [x, y] = middle(c);
    assert.ok(x > 330 && y > start + 15, `at ${x}, ${y - start} m up`);
    assert.equal(c.brokenCount, 0);
  } finally { c.dispose(); }
});

test('a plane that hits a bag breaks up and tears it, the base recovers, the same way every time', () => {
  const [a, b] = [new CloudCrash(core), new CloudCrash(core)];
  try {
    for (const c of [a, b]) { c.visit('ram'); run(c, 9); }
    assert.deepEqual(a.pos, b.pos);
    assert.ok(lost(a) > 0, 'the plane is damaged');
    assert.ok(torn(a).length > 0 && torn(a).every(p => p === 'fabric'), `the base lost ${torn(a)}`);
    assert.deepEqual([...new Set(a.holes.map(h => h.bag))].length, 1);
    run(a, 41);
    const [hit, whole] = [a.bags.gas[a.holes[0]!.bag]!, a.bags.gas[0]!];
    assert.ok(hit > 0 && hit < 0.6 * whole, `the bag kept ${hit / whole} of its gas, above the hole`);
    assert.ok(Math.abs(a.sunk) < 15 && Math.abs(a.lean()) < 4 && Math.abs(a.slope) < 4, `sunk ${a.sunk}, lean ${a.lean()}, slope ${a.slope}`);
  } finally { a.dispose(); b.dispose(); }
});
