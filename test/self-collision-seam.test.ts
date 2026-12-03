/**
 * Plan 016, phase 16.0: the two-block seam fixture (acceptance L4). Two lattice blocks, six seam
 * beams, a 3 cm overlap of their skins at spawn. Today nothing pushes on the overlap, so this
 * pins the baseline: the fixture sits still, the oracle sees exactly 3 cm, and with one seam beam
 * cut the other five carry the lower block's weight between them. L4 (phase 16.2) compares the
 * force on those five with self-collision forced on against this baseline, and wants under 1% more.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEAM, crushSeam, holdSeam } from './self-collision-scenes.ts';
import { loadCore } from './stability-support.ts';

const core = await loadCore();

test('the seam fixture overlaps 3 cm at spawn and sits still', () => {
  const held = holdSeam(core, 500, null);
  console.log(`[16.0] seam fixture, intact: overlap ${held.overlapStart.toFixed(4)} m at spawn, ${held.overlapEnd.toFixed(4)} m after 500 steps, sag ${held.sag.toExponential(2)} m, seam strain ${held.settledRatio.toExponential(4)} of yield, hash ${held.hash}`);
  assert.equal(held.alive, SEAM.beams);
  assert.ok(Math.abs(held.overlapStart - SEAM.overlap) < 1e-3, `overlap ${held.overlapStart}`);
  assert.ok(held.sag < 1e-3, `the lower block sags ${held.sag} m`);
  assert.ok(held.overlapEnd > 0.025, 'the overlap stays (nothing pushes it apart yet)');
});

test('with one seam beam cut, the other five hold the block (the L4 baseline)', () => {
  const intact = holdSeam(core, 500, null);
  const cuts = [0, 3, 5].map((c) => holdSeam(core, 500, c));
  for (const [i, held] of cuts.entries()) {
    console.log(`[16.0] seam fixture, one beam cut (#${[0, 3, 5][i]}): ${held.alive} left, seam strain ${held.settledRatio.toExponential(4)} of yield (${((held.settledRatio / intact.settledRatio - 1) * 100).toFixed(1)}% over the intact six), sag ${held.sag.toExponential(2)} m, overlap ${held.overlapEnd.toFixed(4)} m, hash ${held.hash}`);
    assert.equal(held.alive, SEAM.beams - 1);
    assert.ok(held.sag < 5e-3);
    assert.ok(held.settledRatio > intact.settledRatio, 'the five carry more of the weight than the six did');
  }
});

test('L4: with self-collision forced on, the five carry under 1% more than without', () => {
  for (const c of [0, 3, 5]) {
    const off = holdSeam(core, 500, c);
    const on = holdSeam(core, 500, c, true);
    const more = on.settledRatio / off.settledRatio - 1;
    console.log(`[16.2] L4, seam beam #${c} cut: strain ${on.settledRatio.toExponential(4)} forced against ${off.settledRatio.toExponential(4)} off (${(more * 100).toFixed(3)}% more), self impulse max ${on.selfImpulse.toExponential(2)} N s, overlap ${on.overlapEnd.toFixed(4)} m, hash ${on.hash}`);
    assert.equal(on.alive, SEAM.beams - 1);
    assert.ok(more < 0.01, `the five carry ${(more * 100).toFixed(2)}% more`);
    assert.ok(on.overlapEnd > 0.025, 'the 3 cm rest overlap is not pushed apart');
  }
});

test('L5: a broken mount driven straight in stops within m0 plus 2 cm', () => {
  // m0 is the 3 cm spawn overlap plus the core's margin (REST_EPS, 1 cm); the excess the oracle
  // reads is over the 3 cm, so the bound on it is 1 cm + 2 cm.
  const bound = 0.01 + 0.02;
  for (const drive of [2, 5, 20]) {
    const off = crushSeam(core, 300, drive, false);
    const on = crushSeam(core, 300, drive, true);
    console.log(`[16.2] L5, drive ${drive} x weight: excess over the rest overlap ${on.excess.toFixed(4)} m forced, ${off.excess.toFixed(4)} m off; rise ${on.rise.toFixed(4)} m forced, ${off.rise.toFixed(4)} m off; self impulse max ${on.selfImpulse.toExponential(2)} N s; ${on.vessels} vessel(s); hash ${on.hash}`);
    assert.equal(on.vessels, 1, 'the tether keeps one vessel');
    assert.ok(off.excess > bound, 'off, the block is driven through');
    assert.ok(on.excess <= bound, `forced, the block goes ${on.excess} m past its rest overlap`);
  }
});
