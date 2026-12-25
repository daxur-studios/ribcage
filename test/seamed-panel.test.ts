import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BEAM_BROKEN, BEAM_YIELDED, CommandBatch, Core, PressureHull, World } from '../src/index.ts';
import { compileHull } from '../src/parts/hull.ts';
import { resolveBeam } from '../src/parts/part.ts';
import { seamedTank } from '../src/parts/seamed-panel.ts';
import { recordTank, specimens } from '../web/tank-trial.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

// Bench fixture only. Clamp the supporting frame and leave both banks free.
function bench(peak: number) {
  const { part, left, right } = seamedTank({ radius: 0.5, length: 1.4, rings: 4, wallArea: 100e-6, mass: 120 });
  const batch = new CommandBatch();
  batch.setPlanet({ centre: [0, -10000, 0], radius: 1000, g0: 0 });
  part.nodes.forEach((n, i) => batch.addNode(n.x, n.y, n.z, left.includes(i) || right.includes(i) ? 1 / n.mass : 0, n.radius));
  for (const b of part.beams) batch.addBeam(b.a, b.b, resolveBeam(part, b));
  compileHull(batch, part);
  const w = new World(core);
  try {
    assert.equal(w.apply(batch).rejected, 0);
    const gas = new PressureHull(w, 0, 1e5);
    const depths = [];
    for (let t = 1; t <= 120; t++) {
      const bar = 1 + (peak - 1) * Math.max(0, 1 - Math.abs(t - 30) / 30);
      assert.ok(gas.apply(bar * 1e5));
      w.step();
      const pos = w.positions();
      depths.push(1.4 - (pos[left[1] * 3 + 1] + pos[right[1] * 3 + 1]) / 2);
    }
    const { flags } = w.snapshot().beams;
    assert.equal(flags.some(f => f & BEAM_BROKEN), false);
    return { depths, yielded: flags.some(f => f & BEAM_YIELDED) };
  } finally {
    w.free();
  }
}

test('elastic panel recovers, plastic panel keeps its fold before any tear', () => {
  const light = bench(1.6), heavy = bench(2.2);
  assert.ok(!light.yielded && Math.max(...light.depths) > 0.005);
  assert.ok(light.depths.slice(-30).every(d => Math.abs(d) < 1e-5));
  assert.ok(heavy.yielded && Math.max(...heavy.depths) > 0.05);
  assert.ok(heavy.depths.slice(-30).every(d => d > 0.04 && d < 0.044));
});

test('identical seam ties fail under load and the moving gap drives actual flow', () => {
  const run = () => recordTank(core, specimens[2], 30, 3.8, 8, true);
  const { frames, breach, panel, craft } = run();
  assert.ok(panel && breach > 0);
  const [a, mid, b] = panel.ties.map(i => frames.findIndex(f => f.flags[i] & BEAM_BROKEN));
  assert.equal(mid, breach);
  assert.ok(a > mid + 1 && b > mid + 1);
  const first = frames[mid], wider = frames[mid + 1], spread = frames[Math.max(a, b)];
  assert.equal(first.broken, 1);
  assert.equal(first.kg, frames[0].kg);
  assert.ok(first.opening < 0.005 && first.opening > 0);
  assert.equal(wider.broken, 1);
  assert.ok(wider.opening > 1.5 * first.opening && wider.kg > first.kg);
  assert.equal(spread.broken, 3);
  assert.ok(spread.opening > wider.opening);
  assert.deepEqual(frames, run().frames);
  // Verify aperture and signed volume independently from the displayed mesh.
  for (const f of frames) {
    let area = 0, volume = 0;
    for (const [i, face] of craft.hull.entries()) {
      const [a, b, c] = face.nodes.map(id => f.points.subarray(3 * id, 3 * id + 3));
      const [x, y, z] = b.map((v, j) => v - a[j]), [u, v, w] = c.map((v, j) => v - a[j]);
      const nx = y*w - z*v, ny = z*u - x*w, nz = x*v - y*u;
      if (f.torn[i]) area += Math.hypot(nx, ny, nz) / 2;
      volume += (nx*a[0] + ny*a[1] + nz*a[2]) / 6;
    }
    assert.ok(Math.abs(area - f.opening) < 1e-10);
    assert.ok(Math.abs(volume - f.volume) < 1e-10);
  }
});

test('free tanks retain folded banks after release, vented control recovers', () => {
  for (const rise of [12, 30, 120]) {
    const trials = specimens.map(s => recordTank(core, s, rise, 3.8, 8, true));
    assert.ok(trials[2].breach > 0 && trials[2].breach < trials[0].breach);
    for (const { frames, breach, craft, specimen } of trials) {
      assert.deepEqual(craft.budget.problems, []);
      const last = frames.at(-1)!;
      assert.ok(frames.every(f => f.volume > 0.8 && f.volume < 1.05 && f.points.every(Number.isFinite)));
      if (specimen.vent) {
        assert.equal(breach, -1);
        assert.equal(last.broken + last.yielded, 0);
        assert.ok(last.dent < 1e-5);
      } else {
        assert.ok(last.yielded && last.broken && last.opening > 0);
        assert.ok(frames.slice(-30).every(f => f.dent > 0.15 && Math.abs(f.dent - last.dent) < 0.001));
        if (rise >= 30) {
          assert.equal(last.broken, 3);
          for (const i of craft.nodes.keys()) {
            const live = craft.beams.filter(({ a, b }, j) => (a === i || b === i) && !(last.flags[j] & BEAM_BROKEN));
            assert.ok(live.length >= 3, 'loose corner');
          }
        }
      }
    }
  }
});
