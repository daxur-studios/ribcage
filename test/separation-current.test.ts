/**
 * Purpose: plan 010, phase 10.3. The invariant library run on the page's rig as it stands, scenario by scenario at every
 * checkpoint: what holds is a required test, what fails is a `todo` (the fix plan makes it required), and the thread
 * hypothesis of the plan is settled by a pair of runs of S3 (thread kept to the end, thread broken at step 150).
 * Value: the measured failures are in the suite with their numbers; when the renderer fix lands the `todo`s start to
 * pass and are promoted, and a regression in what holds today is caught at once.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, frameOf, measure, type InvariantId, type Measure } from './separation/invariants.ts';
import { frameFromTrace } from './separation/fixtures.ts';
import { CHECKPOINTS, SCENARIOS, runScenario, s3, uncutMesh, type Scenario, type ScenarioRun } from './separation/scenarios.ts';

const failed = (m: Measure): string => [...m.failed].sort().join(',');

const runs = new Map<string, Promise<ScenarioRun>>();
const run = (sc: Scenario): Promise<ScenarioRun> => {
  let r = runs.get(sc.id);
  if (!r) runs.set(sc.id, (r = runScenario(sc)));
  return r;
};

test('what holds today: before the cut and one step after it every scenario holds everything; the bent control S5 always does', async () => {
  for (const make of SCENARIOS) {
    const sc = make();
    const r = await run(sc);
    for (const step of CHECKPOINTS) {
      if (sc.id !== 'S5' && step > sc.cutStep + 1) continue;
      const m = measure(sc, frameOf(r.checkpoints.get(step)!));
      assert.equal(failed(m), '', describe(sc, m));
    }
  }
});

test('what holds today: accounting, area, support and the page path hold everywhere; nothing is hidden; only S3 while its thread holds draws a long face', async () => {
  for (const make of SCENARIOS) {
    const sc = make();
    const r = await run(sc);
    for (const step of CHECKPOINTS) {
      const m = measure(sc, frameOf(r.checkpoints.get(step)!));
      for (const id of ['I3', 'I4', 'I6', 'I7'] as const) assert.ok(!m.failed.has(id), `${sc.id} ${step}: ${describe(sc, m)}`);
      assert.equal(r.checkpoints.get(step)!.hidden, 0, `${sc.id} ${step}: the 9.12 rules hide nothing (see the knob todo in separation-controls)`);
      const thread = sc.id === 'S3' && step >= 120 && step < 150;
      if (!thread) assert.ok(!m.failed.has('I1') && !m.failed.has('I2'), `${sc.id} ${step}: ${describe(sc, m)}`);
    }
  }
});

// What fails today, layer on (the numbers are in the engineering record, 2026-11-25, 10.3). The fix plan promotes these.
const FAILING: readonly { id: string; invariants: readonly InvariantId[]; from: number }[] = [
  { id: 'S1', invariants: ['I5'], from: 75 },
  { id: 'S2', invariants: ['I5'], from: 90 },
  { id: 'S3', invariants: ['I1', 'I2', 'I5'], from: 75 },
  { id: 'S4', invariants: ['I5'], from: 75 },
  { id: 'S6', invariants: ['I5'], from: 180 },
  { id: 'S7', invariants: ['I5'], from: 75 },
];

for (const { id, invariants, from } of FAILING) {
  for (const inv of invariants) {
    test(`${id} holds ${inv} at every checkpoint after the cut`, { todo: `fails from step ${from}: see the engineering record, 10.3` }, async () => {
      const sc = SCENARIOS.map((x) => x()).find((x) => x.id === id)!;
      const r = await run(sc);
      for (const step of CHECKPOINTS.filter((x) => x > sc.cutStep)) {
        const m = measure(sc, frameOf(r.checkpoints.get(step)!));
        assert.ok(!m.failed.has(inv), `${id} ${step}: ${describe(sc, m)}`);
      }
    });
  }
}

test('the failures pinned today (delete with the fix): which invariants fail on which scenario at which step, and how many faces', async () => {
  const want: Record<string, Record<number, string>> = {
    S1: { 75: 'I5', 90: 'I5', 120: 'I5', 180: 'I5', 300: 'I5' },
    S2: { 90: 'I5', 120: 'I5', 180: 'I5', 300: 'I5' },
    S3: { 75: 'I5', 90: 'I5', 120: 'I1,I2,I5', 180: 'I5', 300: 'I5' },
    S4: { 75: 'I5', 90: 'I5', 120: 'I5', 180: 'I5', 300: 'I5' },
    S5: {},
    S6: { 180: 'I5', 300: 'I5' },
    S7: { 75: 'I5', 90: 'I5', 120: 'I5', 180: 'I5', 300: 'I5' },
  };
  const triangles: Record<string, number> = { S1: 64, S2: 128, S3: 144, S4: 144, S5: 0, S6: 64, S7: 64 };
  for (const make of SCENARIOS) {
    const sc = make();
    const r = await run(sc);
    for (const step of CHECKPOINTS) {
      const m = measure(sc, frameOf(r.checkpoints.get(step)!));
      const expected = want[sc.id]![step] ?? '';
      assert.equal(failed(m), expected.split(',').filter(Boolean).sort().join(','), `${sc.id} ${step}: ${describe(sc, m)}`);
      const violating = Object.values(m.causes).reduce((a, b) => a + b, 0);
      assert.equal(violating, expected === '' ? 0 : triangles[sc.id], `${sc.id} ${step}: ${JSON.stringify(m.causes)}`);
    }
  }
});

test('the thread hypothesis: while a thread keeps the pieces in one vessel the layer does nothing and faces stretch over the gap; once it breaks they do not', async () => {
  const base = s3();
  // The same slab with the thread never broken: one vessel to step 300.
  const kept: Scenario = { ...base, breaks: new Map([[base.cutStep, base.breaks.get(base.cutStep)!]]) };
  const on = await runScenario(kept);
  const off = await runScenario(kept, { layer: 'off' });
  assert.equal(on.vessels, 1, 'the thread keeps one vessel to the end');
  assert.equal(on.hash, off.hash);
  const ratio: number[] = [];
  const worst = (x: Measure): number => x.failures.find((f) => f.invariant === 'I1')!.worst;
  for (const step of [120, 180, 300]) {
    const a = measure(kept, frameOf(on.checkpoints.get(step)!));
    const b = measure(kept, frameFromTrace(kept, off.trace, step, uncutMesh(kept)));
    assert.equal(failed(a), 'I1,I2,I5', `${step}: ${describe(kept, a)}`);
    assert.equal(failed(a), failed(b), `${step}: the layer changes nothing while the thread holds`);
    assert.equal(a.causes['torn-tet'], 144, 'the faces over the gap are in one vessel with a torn tetrahedron');
    assert.equal(a.causes['two-vessels'], 0);
    assert.ok(Math.abs(worst(a) - worst(b)) < 1e-6, 'the drawn faces are the layer-off faces');
    ratio.push(worst(a));
  }
  assert.ok(ratio[0]! < ratio[1]! && ratio[1]! < ratio[2]!, `the long faces grow with the gap: ${ratio.join(', ')}`);

  // The page's S3 (thread broken at step 150): two vessels afterwards, the faces are rebound and no long face remains.
  const r = await run(base);
  assert.equal(r.vessels, 2);
  for (const step of [180, 300]) {
    const m = measure(base, frameOf(r.checkpoints.get(step)!));
    assert.equal(failed(m), 'I5', `${step}: ${describe(base, m)}`);
    assert.equal(m.causes['one-vessel'], 144);
  }
});
