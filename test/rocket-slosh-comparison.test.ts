import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, World } from '../src/index.ts';
import { advance, angle, layouts, length, radius, slosh, stage, ticks, type Layout } from '../web/rocket-slosh-trial.ts';
import { Checkpoints } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

// Free flight before the first wall hit. Only the dry shell receives the
// reverse impulse. The fuel stays put in world space even after cutoff.
function axial(t: number) {
  const elapsed = Math.max(0, t-.5), burn = Math.min(.7, elapsed);
  return .7 + (2400/1100)*burn*(elapsed - burn/2);
}

test('compare parcel count, size, clocking and wall resolution for the same fuel and impulses', () => {
  const fixed = slosh(core, true).frames;
  const reference = slosh(core, false);
  const names = Object.keys(layouts) as Layout[];
  const progress = new Checkpoints(names.length, 'layouts');
  const rows = [];
  for (const name of names) {
    const moving = name === 'hex' ? reference : slosh(core, false, 'both', name);
    const brake = slosh(core, false, 'brake', name).frames;
    const { frames } = moving, r = layouts[name].size;
    // The performance path skips all telemetry. It must replay the same flight.
    const w = new World(core);
    try {
      const tank = stage(w, false, name);
      for (let i = 0; i < ticks; i++) advance(w, i, 'both', tank);
      assert.equal(w.stateHash, moving.hash);
    } finally { w.free(); }

    let drift = 0, free = 0, outside = 0, spin = 0, impulse = 0, gap2 = 0, position2 = 0;
    let lateral = 0, early = 0;
    for (const [i, f] of frames.entries()) {
      const ref = reference.frames[i];
      gap2 += angle(f.axis, ref.axis)**2;
      if (f.t <= 3) early = Math.max(early, angle(f.axis, ref.axis));
      lateral = Math.max(lateral, Math.hypot(f.centre[0], f.centre[2]));
      position2 += f.centre.reduce((s,x,k) => s+(x-ref.centre[k])**2, 0);
      drift = Math.max(drift, angle(brake[i].axis,[0,1,0]));
      if (f.t <= 2) free = Math.max(free, Math.abs(brake[i].centre[1] - axial(f.t)));
      for (const sample of [f,brake[i]]) {
        assert.ok(Math.abs(sample.mass - 2116.401) < 1e-6);
        for (const [x,y,z] of sample.parcels) {
          outside = Math.max(outside, Math.hypot(x,z)+r-radius, r-y, y+r-length);
        }
        for (let k = 0; k < 3; k++) {
          impulse = Math.max(impulse, Math.abs(sample.momentum[k]-fixed[i].momentum[k]));
          if (i >= 173) {
            const cutoff = sample === f ? frames[173] : brake[173];
            spin = Math.max(spin, Math.abs(sample.spin[k]-cutoff.spin[k]));
          }
        }
      }
    }
    const peak = Math.hypot(...frames[107].spin);
    rows.push({ name, count: frames[0].parcels.length, freeMm: free*1000, drift, peak, early, lateral,
      tilt3: angle(frames[179].axis,[0,1,0]), gap3: angle(frames[179].axis,fixed[179].axis),
      gap8: angle(frames[479].axis,fixed[479].axis), rmsDeg: Math.sqrt(gap2/ticks),
      rmsCm: 100*Math.sqrt(position2/ticks), outsideMm: outside*1000, spin, impulse });
    progress.next(name);
  }
  console.table(rows.map(row => Object.fromEntries(Object.entries(row).map(([key,v]) =>
    [key, typeof v === 'number' ? +v.toFixed(4) : v]))));
  for (const row of rows) {
    assert.ok(row.freeMm < 4, row.name);
    assert.ok(row.impulse < 1e-6, row.name);
    assert.ok(Math.abs(row.peak - 2*Math.hypot(500,350)) < 2, row.name);
    assert.ok(row.lateral > .01, row.name);
    assert.ok(row.early < 1 && row.gap3 > 1.5 && row.gap3 < 3, row.name);
    // Regression bounds even for rejected layouts. All centres must stay
    // inside the tank. Small spheres can protrude between widely spaced beams.
    assert.ok(row.outsideMm < 15 && row.drift < .4 && row.spin < 2, row.name);
  }
  // Screen for full containment, straight braking and <~0.1% spin error.
  // Keep the failures visible without requiring that they always fail.
  const rejected = rows.filter(r => r.outsideMm > 0 || r.drift >= .15 || r.spin >= 1.25).map(r => r.name);
  console.log('Rejected by physical checks:', rejected.join(', '));
  for (const name of rejected) {
    assert.ok(['squareRotated','smaller','dense','finerRotated'].includes(name), name);
  }
});

test('mass-matched layouts turn together with fuel locked to the wall', () => {
  const fixed = slosh(core, true).frames;
  for (const layout of ['square','rotated','finerWall'] as const) {
    const other = slosh(core, true, 'both', layout).frames;
    for (const [i,f] of other.entries()) {
      assert.ok(angle(f.axis, fixed[i].axis) < 1e-6, layout);
    }
  }
});
