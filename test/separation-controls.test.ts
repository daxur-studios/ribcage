/**
 * Purpose: plan 010, phase 10.2. The negative controls of the invariant library: hand-built meshes that are bad
 * by construction (no engine), the sensitivity gate (the layer-off, uncut binding of every cut scenario fails
 * I1, I2 and I5, and the uncut control S5 cannot fail), and the test-only tear options and the seam-only run.
 * Value: a pass of the library on the real tree means something, because each invariant is shown to fail where
 * it must.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameOf, measure, type CauseClass, type InvariantId, type Measure } from './separation/invariants.ts';
import { allHidden, frameFromTrace, goodCut, nearestStraddlers, withCorner, withUncut } from './separation/fixtures.ts';
import { Checkpoints, heartbeat } from './progress.ts';
import { CHECKPOINTS, nodePieces, runScenario, s1, s2, s3, s4, s5, s6, s7, uncutMesh, type Scenario } from './separation/scenarios.ts';

const failed = (m: Measure): string => [...m.failed].sort().join(',');
const ids = (...x: InvariantId[]): string => [...x].sort().join(',');

test('fixtures: a good cut mesh passes everything and each defect fails the invariants it should', async () => {
  const sc = s1();
  const run = await runScenario(sc, { layer: 'off', steps: 120 });
  const frame = (mesh: Parameters<typeof frameFromTrace>[3]): ReturnType<typeof frameFromTrace> => frameFromTrace(sc, run.trace, 120, mesh);
  const good = goodCut(sc, 120);
  assert.equal(good.straddling.length, 64, 'the cut layer of S1 straddles 64 triangles');
  const m0 = measure(sc, frame(good.mesh));
  assert.equal(failed(m0), '', 'the good cut mesh holds every invariant');
  assert.equal(m0.alphas[0]!.triangles.hidden, 64);

  // One plate (four triangles) bound across the cut as the uncut panels bind it: the long faces of the bug.
  const plate = nearestStraddlers(good, [6, 0.5, 0.5], 4);
  const m1 = measure(sc, frame(withUncut(sc, good, plate)));
  assert.equal(failed(m1), ids('I1', 'I2', 'I5'));
  assert.equal(m1.causes['two-vessels'], 4);
  assert.ok(m1.failures.find((f) => f.invariant === 'I1')!.worst >= 1.99, 'the plate is drawn twice its rest edge (the 0.5 m gap)');
  assert.ok(Math.abs(m1.failures.find((f) => f.invariant === 'I2')!.worst - 0.5) < 1e-3, 'its far corners sit one gap from their oracle');

  // One corner thrown to weight sum 20 (10.5 and -9.5) onto a node of the other piece.
  const piece = nodePieces(sc, 120);
  let t = 0;
  while (good.straddling.includes(t)) t++;
  const own = good.mesh.attr.nodes[t * 3 * 4]!;
  const other = Array.from(piece.keys()).find((n) => piece[n] !== piece[own])!;
  const m2 = measure(sc, frame(withCorner(good.mesh, t, 0, [own, other], [10.5, -9.5])));
  assert.equal(failed(m2), ids('I1', 'I2', 'I4', 'I5', 'I6'));
  assert.equal(m2.causes.extrapolated, 1);
  assert.ok(m2.failures.find((f) => f.invariant === 'I2')!.worst > 10, 'the thrown corner is far from every piece');

  // A rule that hides everything: accounting alone fails (a hidden triangle is out of I1 to I6).
  const m3 = measure(sc, frame(allHidden(good.mesh)));
  assert.equal(failed(m3), ids('I3'));
  assert.equal(m3.causes.hidden, 2048, 'every triangle beyond the straddlers and their ring');
  assert.equal(m3.alphas[0]!.triangles.visible, 0);

  // A whole bar (before the cut) on the uncut binding holds everything.
  assert.equal(failed(measure(sc, frameFromTrace(sc, run.trace, 59, uncutMesh(sc)))), '');
});

test('fixtures: a face over the gap that a thread keeps in one vessel fails as a face of one vessel', async () => {
  const sc = s3();
  const run = await runScenario(sc, { layer: 'off', steps: 120 });
  const good = goodCut(sc, 120);
  assert.equal(failed(measure(sc, frameFromTrace(sc, run.trace, 120, good.mesh, true))), '', 'the good cut of S3 holds, thread and all');
  const th = sc.lattice.beams[sc.thread!]!;
  const at: [number, number, number] = [sc.lattice.rest[th.a * 3]!, sc.lattice.rest[th.a * 3 + 1]!, sc.lattice.rest[th.a * 3 + 2]!];
  const sliver = nearestStraddlers(good, at, 1);
  const m = measure(sc, frameFromTrace(sc, run.trace, 120, withUncut(sc, good, sliver), true));
  assert.equal(failed(m), ids('I1', 'I2', 'I5'));
  assert.equal(m.causes['two-vessels'], 0, 'one vessel: the vessel rule cannot see this face');
  const sum = (Object.values(m.causes) as number[]).reduce((a, b) => a + b, 0);
  assert.equal(sum, 1);
  assert.equal(m.causes['one-vessel'] + m.causes['torn-tet'], 1, `classified ${JSON.stringify(m.causes)}`);
});

const SCENARIOS: readonly (() => Scenario)[] = [s1, s2, s3, s4, s6, s7];

test('sensitivity gate: the uncut layer-off binding of every cut scenario fails I1, I2 and I5; the control S5 cannot fail', async () => {
  const cp = new Checkpoints(SCENARIOS.length + 1, 'scenarios');
  for (const make of SCENARIOS) {
    const sc = make();
    heartbeat();
    const run = await runScenario(sc, { layer: 'off' });
    const lines: string[] = [];
    let admitted: number | null = null;
    for (const step of CHECKPOINTS.filter((x) => x > sc.cutStep + 1)) {
      const m = measure(sc, frameFromTrace(sc, run.trace, step, uncutMesh(sc)));
      lines.push(`${sc.id} ${step}: ${failed(m) || 'ok'}`);
      if (admitted === null && m.failed.has('I1') && m.failed.has('I2') && m.failed.has('I5')) admitted = step;
    }
    assert.notEqual(admitted, null, `${sc.id}: the layer-off mesh never fails I1, I2 and I5, so the scenario cannot detect the bug\n${lines.join('\n')}`);
    cp.next(sc.id);
  }
  const c = s5();
  heartbeat();
  const run = await runScenario(c, { layer: 'off' });
  for (const step of CHECKPOINTS) assert.equal(failed(measure(c, frameFromTrace(c, run.trace, step, uncutMesh(c)))), '', `S5 step ${step}: the control cannot fail`);
  cp.next(c.id);
});

test('knobs: the test-only options leave the defaults and the hashes alone; with the rules off the old failures come back, with them on nothing fails', async () => {
  const off = { maxWeightSum: Infinity, stretchHide: Infinity };
  const cp = new Checkpoints(3, 'scenarios');
  for (const make of [s1, s3, s4]) {
    const sc = make();
    heartbeat();
    const a = await runScenario(sc);
    heartbeat();
    const b = await runScenario(sc, { tear: off });
    assert.equal(a.hash, b.hash, `${sc.id}: the core never sees the options`);
    for (const step of [75, 120, 300]) {
      const ca = a.checkpoints.get(step)!;
      const cb = b.checkpoints.get(step)!;
      assert.ok(ca.hidden > 0, `${sc.id} ${step}: the rules hide the faces over the gap`);
      assert.equal(cb.hidden, 0, `${sc.id} ${step}: rules off hide nothing`);
      assert.equal(failed(measure(sc, frameOf(ca))), '', `${sc.id} ${step}`);
      assert.ok(measure(sc, frameOf(cb)).failed.has('I5'), `${sc.id} ${step}: rules off draw faces into the gap`);
    }
    cp.next(sc.id);
  }
});

test('knobs: the stretch rule alone does the work (the weight-sum rule off changes nothing, the stretch rule off brings the failures back)', async () => {
  const cp = new Checkpoints(2, 'scenarios');
  for (const make of [s1, s3]) {
    const sc = make();
    heartbeat();
    const ref = await runScenario(sc);
    heartbeat();
    const noWeight = await runScenario(sc, { tear: { maxWeightSum: Infinity } });
    heartbeat();
    const noStretch = await runScenario(sc, { tear: { stretchHide: Infinity } });
    for (const step of [120, 300]) {
      assert.equal(failed(measure(sc, frameOf(noWeight.checkpoints.get(step)!))), '', `${sc.id} ${step}`);
      assert.equal(noWeight.checkpoints.get(step)!.hidden, ref.checkpoints.get(step)!.hidden);
      assert.ok(measure(sc, frameOf(noStretch.checkpoints.get(step)!)).failed.has('I5'), `${sc.id} ${step}`);
    }
    cp.next(sc.id);
  }
});

// Finding of 10.2, fixed in 10.3b: the 9.12 rules read `#score`, which was sized only when a seam opened, so vessels that
// split without a seam opening left it empty and the weight-sum rule never fired. A limit tightened below any weight sum
// (a copy inside its tetrahedron sums to 1) must hide every rebound face of the cut layer, the 64 that straddle the cut
// and the rebound faces beside them.
test('knobs: a weight-sum limit below 1 hides every rebound face of the cut layer in S1', async () => {
  const sc = s1();
  const run = await runScenario(sc, { tear: { maxWeightSum: 0.99 } });
  const rule = await runScenario(sc);
  const h = run.checkpoints.get(120)!.hidden;
  assert.ok(h >= 64, `the 64 straddlers are hidden: ${h}`);
  assert.ok(h >= rule.checkpoints.get(120)!.hidden, 'the tightened rule hides at least what the stretch rule hides');
});

test('seam-only: with the vessel read withheld the stretch rule still keeps the faces out of the gap; with it off too they stretch in S1 and S3', async () => {
  const cp = new Checkpoints(2, 'scenarios');
  for (const make of [s1, s3]) {
    const sc = make();
    heartbeat();
    const held = await runScenario(sc, { seamOnly: true });
    assert.equal(failed(measure(sc, frameOf(held.checkpoints.get(120)!))), '', `${sc.id} seam-only with the stretch rule`);
    heartbeat();
    const run = await runScenario(sc, { seamOnly: true, tear: { stretchHide: Infinity, maxWeightSum: Infinity } });
    const m = measure(sc, frameOf(run.checkpoints.get(120)!));
    for (const id of ['I1', 'I2', 'I5'] as const) assert.ok(m.failed.has(id), `${sc.id} seam-only without the rules fails ${id}`);
    const cause: CauseClass[] = ['two-vessels', 'torn-tet', 'one-vessel'];
    assert.ok(cause.some((c) => m.causes[c] > 0));
    cp.next(sc.id);
  }
});
