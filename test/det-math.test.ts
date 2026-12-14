/**
 * Plan 023, after 23.9: the host's own atan, atan2 and acos (`src/det-math.ts`) stay within 1 ulp (acos 2) of
 * `Math`'s across the quadrants and edge cases, while using only `+ − × ÷` and `sqrt`, so a recorded
 * controller gives the same bits in Chrome and Node.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acos, atan, atan2, hypot3 } from '../src/det-math.ts';

/** Units in the last place between a and b (0 when equal). */
function ulps(a: number, b: number): number {
  if (Object.is(a, b)) return 0;
  const f = new Float64Array([a, b]);
  const i = new BigInt64Array(f.buffer);
  const k = (v: bigint) => (v < 0n ? -(v & 0x7fffffffffffffffn) : v);
  const d = k(i[0]!) - k(i[1]!);
  return Number(d < 0n ? -d : d);
}

/** A fixed pseudo-random stream (xorshift), so the samples are the same every run. */
function* stream(n: number): Generator<number> {
  let s = 0x9e3779b97f4a7c15n;
  for (let k = 0; k < n; k++) {
    s ^= (s << 13n) & 0xffffffffffffffffn;
    s ^= s >> 7n;
    s ^= (s << 17n) & 0xffffffffffffffffn;
    yield Number(s & 0xfffffffffffffn) / 2 ** 52;
  }
}

test('atan, atan2 and acos are within 1 ulp (acos 2) of Math over 100k samples', () => {
  let worst = 0;
  let worstAcos = 0;
  const it = stream(300_000);
  const next = () => it.next().value as number;
  for (let k = 0; k < 100_000; k++) {
    const scale = 10 ** (next() * 12 - 6);
    const y = (next() * 2 - 1) * scale;
    const x = (next() * 2 - 1) * (k % 3 === 0 ? scale : 1);
    worst = Math.max(worst, ulps(atan2(y, x), Math.atan2(y, x)), ulps(atan(y), Math.atan(y)));
    const c = x / Math.max(1, Math.abs(x));
    worstAcos = Math.max(worstAcos, ulps(acos(c), Math.acos(c)));
  }
  assert.ok(worst <= 1, `atan and atan2: worst ${worst} ulp`);
  assert.ok(worstAcos <= 2, `acos: worst ${worstAcos} ulp`);
});

test('edge cases follow Math', () => {
  const v = [0, -0, 1, -1, 1e-300, -1e-300, 1e300, -1e300, Infinity, -Infinity, NaN, 0.5, -2.5];
  for (const y of v) for (const x of v) assert.ok(ulps(atan2(y, x), Math.atan2(y, x)) <= 1, `atan2(${y}, ${x}) = ${atan2(y, x)}, Math ${Math.atan2(y, x)}`);
  for (const x of [-1, -0.5, 0, 0.5, 1, 1 - 2 ** -53, -1 + 2 ** -53]) assert.ok(Math.abs(acos(x) - Math.acos(x)) <= 4e-16, `acos(${x})`);
  assert.ok(Number.isNaN(acos(1.0000001)));
  assert.equal(hypot3(3, 4, 12), 13);
});
