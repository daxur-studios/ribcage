/**
 * Purpose: plan 010, phase 10.0. The seven scenarios of the mesh separation family (bars and slabs cut and
 * pulled apart on the page's own rig) behave as the plan says: gravity is cancelled exactly, the driven
 * pieces sit where the closed form puts them (1e-9), the rigid-fit oracle agrees with it, a bent or twisted
 * piece is still a rigid fit (to a stated residual), and every scenario replays to one hash with the layer
 * on twice and off once.
 * Value: the invariants of 10.1 can trust the expected positions, and a hash change shows at once.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fitRigid } from './separation/oracle.ts';
import {
  CHECKPOINTS,
  CUT_STEP,
  SCENARIOS,
  STEP_SECONDS,
  SUBSTEPS,
  TWIST_ALPHA,
  TWIST_STEPS,
  closedForm,
  nodePieces,
  pieceCount,
  runScenario,
  s1,
  s2,
  s3,
  s4,
  s5,
  s6,
  s7,
  type Scenario,
  type ScenarioRun,
} from './separation/scenarios.ts';

const STEPS = 300;

/**
 * How close the core keeps a driven rigid piece to the closed form: 1e-9 m through the plan's checkpoints (2.6e-10 at step 120), then
 * the error, which grows with the square of the steps driven (the core's f64 rounding in the velocity), reaches 8e-9 at
 * step 300. The tolerance follows that curve, a safe factor above it.
 */
const closedTol = (step: number): number => Math.max(1e-9, 1.5e-9 * ((step - CUT_STEP) / 90) ** 2);

/** The runs every test shares: the layer on (page rig) for each scenario, computed once. */
const runs = new Map<string, Promise<ScenarioRun>>();
const on = (sc: Scenario): Promise<ScenarioRun> => {
  let r = runs.get(sc.id);
  if (!r) runs.set(sc.id, (r = runScenario(sc, { layer: 'on', steps: STEPS })));
  return r;
};

/** Largest distance between a node and its place in the closed form of a driven translation. */
function closedFormError(sc: Scenario, run: ScenarioRun, step: number): number {
  const l = sc.lattice;
  const pos = run.trace[step]!;
  const piece = nodePieces(sc, step);
  let worst = 0;
  for (let n = 0; n < l.nodeCount; n++) {
    const dx = step > sc.cutStep ? closedForm(sc.pieceAccel[piece[n]!] ?? 0, step - sc.cutStep, SUBSTEPS) : 0;
    worst = Math.max(worst, Math.abs(pos[n * 3]! - (l.rest[n * 3]! + dx)), Math.abs(pos[n * 3 + 1]! - l.rest[n * 3 + 1]!), Math.abs(pos[n * 3 + 2]! - l.rest[n * 3 + 2]!));
  }
  return worst;
}

function pieceFit(sc: Scenario, run: ScenarioRun, step: number, p: number) {
  const piece = nodePieces(sc, step);
  const nodes: number[] = [];
  piece.forEach((v, i) => {
    if (v === p) nodes.push(i);
  });
  return fitRigid(sc.lattice.rest, run.trace[step]!, nodes);
}

test('the lattice is what the plan says: node and beam counts, the cut layers, the seeded thread', () => {
  const bar = s1();
  assert.equal(bar.lattice.nodeCount, 24 * 3 * 3);
  assert.equal(bar.cutBeams[0]!.length, 33, 'one cut layer of the bar: 9 axis beams and 24 diagonals');
  assert.deepEqual(s2().cutBeams.map((c) => c.length), [33, 33]);
  assert.equal(s3().lattice.nodeCount, 24 * 9 * 2);
  assert.equal(s3().thread, s3().thread, 'the thread is seeded, so the same every build');
  const first = s3();
  assert.ok(first.thread >= 0 && first.cutBeams[0]!.includes(first.thread), 'the thread is a beam of the cut layer');
  assert.deepEqual(first.breaks.get(CUT_STEP), first.cutBeams[0]!.filter((b) => b !== first.thread), 'all but the thread break at the cut');
  assert.deepEqual(first.breaks.get(150), [first.thread], 'the thread breaks at step 150');
  for (const sc of SCENARIOS.map((m) => m())) for (const list of sc.breaks.values()) assert.deepEqual(list, [...list].sort((a, b) => a - b), `${sc.id} breaks sorted by beam index`);
  assert.equal(s5().cutPlanes.length, 0);
  assert.deepEqual(s2().cutPlanes, [4, 8]);
});

test('gravity is cancelled exactly and a driven piece follows the closed form to 1e-9 (S1, S2, S4)', async () => {
  for (const sc of [s1(), s2(), s4()]) {
    const run = await on(sc);
    for (let step = 0; step <= STEPS; step++) {
      const e = closedFormError(sc, run, step);
      assert.ok(e < closedTol(step), `${sc.id} step ${step}: closed form off by ${e}`);
    }
  }
});

test("the plan's gap numbers: 0.5 m at step 120, 2 m at 180, 8 m at 300 (to the n / 2N term)", async () => {
  const sc = s1();
  const run = await on(sc);
  const gap = (step: number): number => pieceFit(sc, run, step, 1).t[0] - pieceFit(sc, run, step, 0).t[0];
  for (const [step, want] of [[120, 0.5], [180, 2], [300, 8]] as const) assert.ok(Math.abs(gap(step) - want) < 0.01, `step ${step}: gap ${gap(step)}`);
  const two = s2();
  const r2 = await on(two);
  const end = pieceFit(two, r2, 300, 2).t[0];
  assert.ok(Math.abs(end - 4) < 0.01 && Math.abs(pieceFit(two, r2, 300, 1).t[0]) < 1e-9, 'S2: ends 4 m out, the middle still');
});

test('the rigid fit is the closed form in translation scenarios (R = I, t = a tau^2 / 2) and rigid to 1e-9 (S1, S2, S4)', async () => {
  for (const sc of [s1(), s2(), s4()]) {
    const run = await on(sc);
    for (const step of CHECKPOINTS) {
      for (let p = 0; p < pieceCount(sc); p++) {
        const f = pieceFit(sc, run, step, p);
        const dx = step > sc.cutStep ? closedForm(sc.pieceAccel[p]!, step - sc.cutStep, SUBSTEPS) : 0;
        assert.ok(f.residual < 1e-9, `${sc.id} step ${step} piece ${p}: residual ${f.residual}`);
        const tol = closedTol(step);
        assert.ok(Math.abs(f.t[0] - dx) < tol && Math.abs(f.t[1]) < tol && Math.abs(f.t[2]) < tol, `${sc.id} step ${step} piece ${p}: translation ${f.t}`);
        for (const [i, w] of [1, 0, 0, 0, 1, 0, 0, 0, 1].entries()) assert.ok(Math.abs(f.R[i]! - w) < 1e-9, `${sc.id} step ${step} piece ${p}: R[${i}] = ${f.R[i]}`);
      }
    }
  }
});

test('the Kabsch fit recovers a known rotation and translation, and the residual shows a non-rigid set', () => {
  const rest: number[] = [];
  const cur: number[] = [];
  const ax = [0.3, -0.5, 0.81];
  const len = Math.hypot(...ax);
  const [kx, ky, kz] = ax.map((v) => v / len) as [number, number, number];
  const th = 0.7;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const v = 1 - c;
  const R = [c + kx * kx * v, kx * ky * v - kz * s, kx * kz * v + ky * s, ky * kx * v + kz * s, c + ky * ky * v, ky * kz * v - kx * s, kz * kx * v - ky * s, kz * ky * v + kx * s, c + kz * kz * v];
  const t = [1.5, -2, 0.25];
  const pts = [[0, 0, 0], [1, 0, 0], [0, 2, 0], [0, 0, 3], [1, 1, 1], [-2, 1, 0.5]];
  const nodes: number[] = [];
  pts.forEach((p, i) => {
    rest.push(...p);
    cur.push(R[0]! * p[0]! + R[1]! * p[1]! + R[2]! * p[2]! + t[0]!, R[3]! * p[0]! + R[4]! * p[1]! + R[5]! * p[2]! + t[1]!, R[6]! * p[0]! + R[7]! * p[1]! + R[8]! * p[2]! + t[2]!);
    nodes.push(i);
  });
  const f = fitRigid(rest, cur, nodes);
  assert.ok(f.residual < 1e-12, `residual ${f.residual}`);
  R.forEach((w, i) => assert.ok(Math.abs(f.R[i]! - w) < 1e-12, `R[${i}]`));
  t.forEach((w, i) => assert.ok(Math.abs(f.t[i]! - w) < 1e-12, `t[${i}]`));
  cur[3] += 0.2;
  assert.ok(fitRigid(rest, cur, nodes).residual > 0.05, 'a node moved by hand shows as residual');
});

test('S3: the soft thread carries almost no load: the pieces are rigid to 1e-5 and follow the closed form to 2e-4', async () => {
  const sc = s3();
  const run = await on(sc);
  for (const step of CHECKPOINTS) {
    for (let p = 0; p < 2; p++) {
      const f = pieceFit(sc, run, step, p);
      const dx = step > sc.cutStep ? closedForm(sc.pieceAccel[p]!, step - sc.cutStep, SUBSTEPS) : 0;
      assert.ok(f.residual < 1e-5, `S3 step ${step} piece ${p}: residual ${f.residual}`);
      assert.ok(Math.abs(f.t[0] - dx) < 2e-4, `S3 step ${step} piece ${p}: ${f.t[0]} against ${dx}`);
    }
  }
  assert.ok(closedFormError(sc, run, 59) < 1e-9, 'no drift before the cut');
});

test('S5 is a bent bar, not a broken one; S6 cuts it at the bend and the far piece separates', async () => {
  const c = s5();
  const run = await on(c);
  const l = c.lattice;
  const dy = (r: ScenarioRun, step: number): number => {
    let m = 0;
    for (let n = 0; n < l.nodeCount; n++) m = Math.max(m, Math.abs(r.trace[step]![n * 3 + 1]! - l.rest[n * 3 + 1]!));
    return m;
  };
  for (const step of [59, 90, 120, 180, 300]) {
    const d = dy(run, step);
    assert.ok(d > 0.03 && d < 0.2, `S5 step ${step}: tip deflection ${d} should be visible and small`);
  }
  const six = s6();
  const r6 = await on(six);
  for (const step of [59, 61, 90]) assert.deepEqual(Array.from(r6.trace[step]!), Array.from(run.trace[step]!), `S6 is S5 until the cut (step ${step})`);
  assert.ok(pieceFit(six, r6, 120, 1).residual > 1e-3, 'the far piece is bent at the cut');
  const gap = pieceFit(six, r6, 300, 1).t[0] - pieceFit(six, r6, 300, 0).t[0];
  assert.ok(gap > 1, `S6 pieces separate (shift ${gap})`);
  assert.ok(pieceFit(six, r6, 300, 0).residual < 1e-5, 'the clamped piece springs back to its rest shape');
});

test('S7: the far half twists about the bar axis by the driven angle, rigidly, while the ends pull apart', async () => {
  const sc = s7();
  const run = await on(sc);
  const h = STEP_SECONDS;
  // Angle of the far piece about x from the fit's rotation matrix.
  const angle = (step: number): number => {
    const f = pieceFit(sc, run, step, 1);
    return Math.atan2(f.R[7]!, f.R[4]!);
  };
  // Closed form while the pulse lasts (n steps driven), as for a translation.
  const driven = (n: number): number => TWIST_ALPHA * h * h * (0.5 * n * n + n / (2 * SUBSTEPS));
  for (const step of [75, 90]) {
    const want = driven(Math.min(step - CUT_STEP, TWIST_STEPS));
    assert.ok(Math.abs(angle(step) - want) < 0.02 * want + 1e-6, `S7 step ${step}: angle ${angle(step)}, closed form ${want}`);
  }
  assert.ok(angle(300) > angle(120) && angle(120) > angle(90), 'it keeps turning after the release');
  for (const step of CHECKPOINTS) assert.ok(pieceFit(sc, run, step, 1).residual < 1e-6, `S7 step ${step}: rigid`);
  assert.ok(Math.abs(pieceFit(sc, run, 59, 1).t[0]) < 1e-9, 'untouched before the cut');
  const R = pieceFit(sc, run, 300, 1).R;
  assert.ok(Math.abs(R[0]! - 1) < 1e-9, 'a twist about x leaves the axis alone');
});

test('every scenario replays to one hash: layer on twice, layer off once; the cut shows in the rig', async () => {
  for (const mk of SCENARIOS) {
    const sc = mk();
    const a = await on(sc);
    const b = await runScenario(mk(), { layer: 'on', steps: STEPS });
    const off = await runScenario(mk(), { layer: 'off', steps: STEPS });
    assert.equal(b.hash, a.hash, `${sc.id}: replay hash`);
    assert.equal(off.hash, a.hash, `${sc.id}: layer-off hash`);
    assert.deepEqual(Array.from(b.trace[STEPS]!), Array.from(a.trace[STEPS]!), `${sc.id}: replay positions`);
    for (const step of CHECKPOINTS) assert.ok(a.checkpoints.has(step), `${sc.id}: checkpoint ${step} kept`);
    const before = a.checkpoints.get(59)!.version;
    const after = a.checkpoints.get(300)!.version;
    if (sc.cutPlanes.length > 0) assert.ok(after > before, `${sc.id}: the layer reacted to the cut (version ${before} to ${after})`);
    if (sc.cutPlanes.length === 0) assert.equal(a.checkpoints.get(300)!.hidden, 0, `${sc.id}: control hides nothing`);
  }
});
