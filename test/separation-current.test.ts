/**
 * Purpose: plan 010, phases 10.3 and 10.3b. The invariant library run on the page's rig, scenario by scenario at every
 * checkpoint: I1 to I7 are required on S1 to S7 (the renderer fix of 10.3b made the failures measured in 10.3 pass),
 * and the thread hypothesis is settled by runs of S3 (thread kept to the end, thread broken at step 150).
 * Value: a face drawn across the gap between separated pieces is caught on every scenario, and the control that turns
 * the 10.3b rule off still reproduces the measured failure, so the pass means something.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, frameOf, measure, type Measure } from './separation/invariants.ts';
import { frameFromTrace } from './separation/fixtures.ts';
import { CHECKPOINTS, SCENARIOS, runScenario, s3, uncutMesh, type Scenario, type ScenarioRun } from './separation/scenarios.ts';

const failed = (m: Measure): string => [...m.failed].sort().join(',');

const runs = new Map<string, Promise<ScenarioRun>>();
const run = (sc: Scenario): Promise<ScenarioRun> => {
  let r = runs.get(sc.id);
  if (!r) runs.set(sc.id, (r = runScenario(sc)));
  return r;
};

for (const make of SCENARIOS) {
  const id = make().id;
  test(`${id} holds I1 to I7 at every checkpoint (before the cut, one step after it, and while the pieces separate)`, async () => {
    const sc = make();
    const r = await run(sc);
    for (const step of CHECKPOINTS) {
      const m = measure(sc, frameOf(r.checkpoints.get(step)!));
      assert.equal(failed(m), '', `${sc.id} ${step}: ${describe(sc, m)}`);
    }
  });
}

test('the control S5 (bent, never cut) hides nothing at any checkpoint; the cut scenarios hide nothing before the cut', async () => {
  for (const make of SCENARIOS) {
    const sc = make();
    const r = await run(sc);
    for (const step of CHECKPOINTS) {
      if (sc.id !== 'S5' && step >= sc.cutStep) continue;
      assert.equal(r.checkpoints.get(step)!.hidden, 0, `${sc.id} ${step}: nothing to hide`);
    }
  }
});

test('the thread hypothesis: with a thread keeping one vessel the faces over the gap are still not drawn; the rule off draws them as before', async () => {
  const base = s3();
  // The same slab with the thread never broken: one vessel to step 300.
  const kept: Scenario = { ...base, breaks: new Map([[base.cutStep, base.breaks.get(base.cutStep)!]]) };
  const on = await runScenario(kept);
  const off = await runScenario(kept, { layer: 'off' });
  const bare = await runScenario(kept, { tear: { maxWeightSum: Infinity, stretchHide: Infinity } });
  assert.equal(on.vessels, 1, 'the thread keeps one vessel to the end');
  assert.equal(on.hash, off.hash, 'the layer changes nothing the core sees');
  assert.equal(on.hash, bare.hash);
  const worst = (x: Measure): number => x.failures.find((f) => f.invariant === 'I1')!.worst;
  const ratio: number[] = [];
  for (const step of [120, 180, 300]) {
    const a = measure(kept, frameOf(on.checkpoints.get(step)!));
    assert.equal(failed(a), '', `${step}: ${describe(kept, a)}`);
    assert.ok(on.checkpoints.get(step)!.hidden > 0, `${step}: the faces over the gap are hidden`);
    // The rules off: the faces are the layer-off faces (one vessel, a torn tetrahedron) and stretch with the gap.
    const b = measure(kept, frameOf(bare.checkpoints.get(step)!));
    const c = measure(kept, frameFromTrace(kept, off.trace, step, uncutMesh(kept)));
    assert.equal(failed(b), 'I1,I2,I5', `${step}: ${describe(kept, b)}`);
    assert.equal(failed(b), failed(c));
    assert.equal(b.causes['torn-tet'], 144, 'with the rules off the faces over the gap are one vessel with a torn tetrahedron');
    ratio.push(worst(b));
  }
  assert.ok(ratio[0]! < ratio[1]! && ratio[1]! < ratio[2]!, `the long faces grow with the gap: ${ratio.join(', ')}`);

  // The page's S3 (thread broken at step 150): two vessels afterwards and everything holds.
  const r = await run(base);
  assert.equal(r.vessels, 2);
  for (const step of [180, 300]) {
    const m = measure(base, frameOf(r.checkpoints.get(step)!));
    assert.equal(failed(m), '', `${step}: ${describe(base, m)}`);
  }
});
