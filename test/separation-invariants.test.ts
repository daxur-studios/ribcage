/**
 * Purpose: plan 010, phase 10.1. Tests for the invariant library (`test/separation/invariants.ts`): its geometry
 * helpers on known shapes, that a whole bar passes everything, that the uncut layer-off mesh fails exactly the
 * invariants the plan names with the numbers the closed forms give, and that the cause classifier names the cause.
 * Value: the library is trusted before 10.2 builds its controls and 10.3 reads the tree with it.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALPHAS, LIMITS, clipHalf, describe, frameOf, measure, pointSegment, pointTriangle, polyArea, triArea } from './separation/invariants.ts';
import { CUT_STEP, PULL, SUBSTEPS, closedForm, runScenario, s1, s3, s5, uncutMesh } from './separation/scenarios.ts';

test('geometry helpers on known shapes', () => {
  assert.equal(triArea([0, 0, 0], [2, 0, 0], [0, 2, 0]), 2);
  assert.equal(pointSegment([1, 1, 0], [0, 0, 0], [2, 0, 0]), 1);
  assert.equal(pointSegment([5, 0, 0], [0, 0, 0], [2, 0, 0]), 3);
  const tri: [number, number, number][] = [
    [0, 0, 0],
    [2, 0, 0],
    [0, 2, 0],
  ];
  assert.equal(pointTriangle([0.5, 0.5, 3], tri[0]!, tri[1]!, tri[2]!), 3);
  assert.ok(Math.abs(pointTriangle([2, 2, 0], tri[0]!, tri[1]!, tri[2]!) - Math.SQRT2) < 1e-12);
  // The half of the triangle with x >= 1: a triangle of area 0.5 (legs 1 and 1).
  const half = clipHalf(tri, [1, 0, 0], [0, 0, 0], 1, 1);
  assert.ok(Math.abs(polyArea(half) - 0.5) < 1e-12);
  assert.equal(clipHalf(tri, [1, 0, 0], [0, 0, 0], 5, 1).length, 0);
});

test('a whole bar passes every invariant at every alpha, with the layer on and off', async () => {
  const s = s1();
  const run = await runScenario(s, { checkpoints: [59] });
  const cp = run.checkpoints.get(59)!;
  for (const mesh of [cp.mesh, uncutMesh(s)]) {
    const m = measure(s, frameOf(cp, mesh));
    assert.deepEqual([...m.failed], [], describe(s, m));
    assert.equal(m.alphas.length, ALPHAS.length);
    for (const a of m.alphas) {
      assert.equal(a.triangles.hidden, 0);
      assert.equal(a.triangles.lost, 0);
      assert.equal(a.triangles.total, s.lattice.panels.indices.length / 3);
      assert.ok(a.f32f64 < LIMITS.f32f64);
      for (const p of a.i4.pieces) assert.ok(Math.abs(p.ratio - 1) < 1e-4, `area ratio ${p.ratio}`);
    }
  }
});

test('S5, the bent unbroken control, passes everything at every checkpoint and hides nothing', async () => {
  const s = s5();
  const run = await runScenario(s);
  for (const [, cp] of run.checkpoints) {
    const m = measure(s, frameOf(cp));
    assert.deepEqual([...m.failed], [], describe(s, m));
    assert.equal(m.alphas[2]!.triangles.hidden, 0);
    assert.equal(cp.hidden, 0);
  }
});

test('S1 on the uncut mesh fails I1, I2 and I5 once the pieces separate, by the closed-form gap', async () => {
  const s = s1();
  const run = await runScenario(s, { checkpoints: [61, 120, 180] });
  for (const step of [120, 180]) {
    const cp = run.checkpoints.get(step)!;
    const m = measure(s, frameOf(cp, uncutMesh(s)));
    // Each piece moved by closedForm(PULL, n): the far-side corners of a straddling face are off by twice that.
    const gap = 2 * closedForm(PULL, step - CUT_STEP, SUBSTEPS);
    const a = m.alphas[2]!;
    assert.ok(Math.abs(a.i2.worst - gap) < 1e-3, `I2 worst ${a.i2.worst} against the gap ${gap}`);
    for (const id of ['I1', 'I2', 'I5'] as const) assert.ok(m.failed.has(id), `${id}: ${describe(s, m)}`);
    assert.equal(a.i2.violations, a.triangles.straddling, 'exactly the straddling triangles span two pieces');
    assert.equal(a.i2.spanning, a.i2.violations, 'each is one face over two pieces, none is extrapolated');
    assert.equal(a.i2.farFromAll, 0);
    // The same on the lerped frames the page draws.
    for (const al of m.alphas) assert.equal(al.i2.violations, a.i2.violations);
  }
  // At step 61 the gap is under a millimetre: the uncut mesh still holds.
  const m61 = measure(s, frameOf(run.checkpoints.get(61)!, uncutMesh(s)));
  assert.deepEqual([...m61.failed], [], describe(s, m61));
});

test('the cause classifier names two vessels for a split bar and a torn tetrahedron for a thread-held slab', async () => {
  const a = s1();
  const runA = await runScenario(a, { checkpoints: [120] });
  const mA = measure(a, frameOf(runA.checkpoints.get(120)!, uncutMesh(a)));
  const n = mA.alphas[2]!.i1.violations;
  assert.ok(n > 0);
  assert.equal(mA.causes['two-vessels'], n, JSON.stringify(mA.causes));
  const b = s3();
  const runB = await runScenario(b, { checkpoints: [90] });
  const cp = runB.checkpoints.get(90)!;
  assert.equal(new Set(Array.from(cp.nodeVessel)).size, 1, 'a thread of surviving beams keeps one vessel');
  const mB = measure(b, frameOf(cp, uncutMesh(b)));
  assert.ok(mB.failed.has('I5'));
  assert.equal(mB.causes['torn-tet'], mB.alphas[2]!.i5.violatingTriangles, JSON.stringify(mB.causes));
  assert.equal(mB.causes['two-vessels'], 0);
});

test('the shader corners agree with the f64 weighted sum, and a measure replays to the same numbers', async () => {
  const s = s1();
  const run = await runScenario(s, { checkpoints: [75, 300] });
  for (const [, cp] of run.checkpoints) {
    for (const mesh of [cp.mesh, uncutMesh(s)]) {
      const m = measure(s, frameOf(cp, mesh));
      for (const al of m.alphas) assert.ok(al.f32f64 < LIMITS.f32f64, `f32 against f64 ${al.f32f64} at alpha ${al.alpha}`);
      const again = measure(s, frameOf(cp, mesh));
      assert.equal(JSON.stringify(again.failures), JSON.stringify(m.failures));
      assert.equal(JSON.stringify(again.causes), JSON.stringify(m.causes));
    }
  }
});
