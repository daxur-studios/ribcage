import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/index.ts';
import { recordTank, specimens, type Frame } from '../web/tank-trial.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

// Rigid motion cannot change a distance between two corners.
function distortion(a: Frame, b: Frame) {
  const distance = (f: Frame, i: number, j: number) =>
    Math.hypot(...[0, 1, 2].map(k => f.points[i + k] - f.points[j + k]));
  let max = 0;
  for (let i = 0; i < a.points.length; i += 3) for (let j = 0; j < i; j += 3)
    max = Math.max(max, Math.abs(distance(a, i, j) - distance(b, i, j)));
  return max;
}

test('same external ramp, different damage, displayed tears agree with native leaks', () => {
  for (const rise of [12, 30, 120]) {
    const [sealed, vented, weak] = specimens.map(s => recordTank(core, s, rise));
    assert.ok(weak.breach > 0 && weak.breach < sealed.breach && sealed.breach <= rise);
    assert.equal(vented.breach, -1);
    for (const { frames, breach, specimen, craft } of [sealed, vented, weak]) {
      const first = frames[0], last = frames.at(-1)!;
      assert.deepEqual(frames.map(f => f.bar), sealed.frames.map(f => f.bar));
      assert.equal(frames[rise].bar, 3.8);
      assert.equal(last.bar, 1);
      for (const f of frames) {
        let area = 0;
        for (const [i, missing] of f.torn.entries()) {
          if (!missing) continue;
          const [a, b, c] = craft.hull[i].nodes;
          const edge = (n: number) => [0, 1, 2].map(k => f.points[3*n+k] - f.points[3*a+k]);
          const [x, y, z] = edge(b), [u, v, w] = edge(c);
          area += Math.hypot(y*w - z*v, z*u - x*w, x*v - y*u) / 2;
        }
        assert.ok(Math.abs(area - f.opening) < 1e-10);
        assert.ok(f.points.every(Number.isFinite) && f.volume > 0 && f.inside > 0);
      }
      if (specimen.vent) {
        assert.ok(frames[rise].kg > 3 * first.kg);
        assert.equal(last.yielded + last.broken, 0);
        assert.ok(distortion(first, last) < 0.001);
      } else {
        const torn = frames[breach];
        assert.ok(torn.volume < first.volume && torn.inside < torn.bar);
        assert.equal(torn.kg, first.kg);
        assert.ok(frames[breach + 1].kg > first.kg);
        assert.ok(last.broken && last.yielded && distortion(first, last) > 0.01);
        console.log(rise, specimen.name, 'opening at bar', torn.bar, 'lost faces', last.torn.filter(Boolean).length,
          'residual span change (m)', distortion(first, last), 'final volume fraction', last.volume / first.volume);
      }
    }
  }
});

test('weak walls still open on finer rings and repeat the same solve', () => {
  for (const n of [8, 12, 16]) {
    const trial = () => recordTank(core, specimens[2], 120, 3.8, n);
    const { frames, breach } = trial();
    assert.ok(breach > 0 && frames[breach].bar < 2.1);
    assert.deepEqual(frames.at(-1), trial().frames.at(-1));
  }
});
