import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/index.ts';
import { largestOpening, PROBE_DIAMETER } from '../src/parts/gap.ts';
import { cylinders, recordTank, type Trial } from '../web/tank-trial.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

// The whole beam must clear the passage, not just the nodes. Conservatively
// pad even non-colliding structural chords by the collision radius.
function passage({ craft }: Trial) {
  let radius = Infinity;
  for (const p of craft.nodes) {
    assert.ok(Math.abs(Math.hypot(p.x, p.z) - 1.5) < 1e-10);
    assert.ok(p.radius < 0.5); // end caps cannot reach the central five metres
    radius = Math.min(radius, Math.hypot(p.x, p.z) - p.radius);
  }
  for (const { a, b } of craft.beams) {
    const p = craft.nodes[a], q = craft.nodes[b];
    if (p.y === q.y && (p.y === 0 || p.y === 6)) continue;
    // Closest point on the projected chord of a circle is its midpoint.
    radius = Math.min(radius, Math.hypot(p.x + q.x, p.z + q.z) / 2 - Math.max(p.radius, q.radius));
  }
  return 2 * Math.max(0, radius);
}

test('sealed cylinder layouts have the same skin and mass, only two have a clear 2 m passage at rest', () => {
  const trials = cylinders.map(s => recordTank(core, s));
  for (const trial of trials) {
    const { craft, frames } = trial;
    assert.equal(craft.nodes.length, 112);
    assert.equal(craft.nodes.reduce((sum, n) => sum + n.mass, 0), 3000);
    assert.deepEqual(craft.hull, trials[0].craft.hull);
    assert.deepEqual(frames[0].points, trials[0].frames[0].points);
    assert.ok(largestOpening(craft) < PROBE_DIAMETER);
    if (trial.specimen.framing === 'braced') assert.equal(passage(trial), 0);
    else assert.ok(passage(trial) > 2);
  }
});

test('the free sidewall folds under external pressure with supported ends and no leak', () => {
  for (const rise of [12, 30, 120]) for (const s of cylinders) {
    const { frames, ringNodes: n } = recordTank(core, s, rise);
    const low = Math.min(...frames.map(f => f.span));
    const last = frames.at(-1)!;
    for (const f of frames) {
      assert.equal(f.broken, 0);
      assert.equal(f.opening, 0);
      assert.equal(f.kg, frames[0].kg);
      assert.ok(f.volume > 0.65 * frames[0].volume);
      for (const base of [0, 6 * n]) for (let i = base; i < base + n / 2; i++) {
        const diameter = Math.hypot(...[0, 1, 2].map(k => f.points[3*i+k] - f.points[3*(i+n/2)+k]));
        assert.ok(diameter > 2.95);
      }
    }
    if (s.framing === 'braced') {
      assert.ok(low > 2.98);
      assert.equal(last.yielded, 0);
    } else {
      assert.ok(low < 2.1);
      assert.ok(Math.max(...frames.map(f => f.inside)) > 1.2);
      if (s.framing === 'frames') {
        assert.ok(last.span < 2.7 && last.span > low);
        assert.ok(last.yielded > 0);
      }
    }
  }
});

test('cabin recovery, pressure sign, resolution sensitivity and repeatability', () => {
  const cabin = cylinders[1];
  for (const peak of [1.05, 0.65]) {
    const { frames } = recordTank(core, cabin, 30, peak);
    assert.equal(frames.at(-1)!.yielded, 0);
    assert.ok(Math.abs(frames.at(-1)!.span - 3) < 0.01);
    assert.equal(frames[30].volume > frames[0].volume, peak < 1);
  }
  const coarse = recordTank(core, cabin, 30, 1.45, 12);
  assert.ok(Math.min(...coarse.frames.map(f => f.span)) > 2.7);
  const run = recordTank(core, cabin);
  assert.ok(Math.min(...run.frames.map(f => f.span)) < 2.1);
  assert.deepEqual(run.frames, recordTank(core, cabin).frames);
});
