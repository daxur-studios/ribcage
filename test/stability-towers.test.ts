/**
 * Plan 013, phase 13.1: the growth-versus-decay classifier and the two tower scenes. Measurement only.
 *
 * Since 13.5 both scenes carry the default structural damping, so these runs are E3's on-case. Quick mode runs 80 s of each scene. Long mode (`RIBCAGE_LONG=1`) runs the ten minutes the plan asks for and writes the
 * per-window amplitude and kinetic maximum to `artifacts/stability/`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, LONG, loadCore, runScene, stackScene, towerScene, type RunResult, type TowerScene } from './stability-support.ts';

const core = await loadCore();
const series = (n: number, f: (k: number) => number): number[] => Array.from({ length: n }, (_, k) => f(k));

test('classifier: synthetic series get their class', () => {
  const n = 60;
  const flat = (v: number): number[] => series(n, () => v);
  assert.equal(classify(flat(1e-9), flat(1e-20)).class, 'rest');
  assert.equal(classify(series(n, (k) => 1e-2 * Math.exp(-0.01 * 10 * k)), series(n, (k) => 1e-4 * Math.exp(-0.02 * 10 * k))).class, 'decay');
  assert.equal(classify(flat(1e-3), flat(1e-6)).class, 'limit-cycle');
  const g = classify(series(n, (k) => 1e-4 * Math.exp(0.01 * 10 * k)), series(n, (k) => 1e-8 * Math.exp(0.02 * 10 * k)));
  assert.equal(g.class, 'growth');
  assert.equal(g.mismatch, false);
  // A jump that doubles the smallest window is growth even when the late slope is flat.
  assert.equal(classify(series(n, (k) => (k < 20 ? 1e-4 : 1e-3)), flat(1e-6)).class, 'growth');
  // Amplitude and kinetic energy that disagree are flagged.
  assert.equal(classify(series(n, (k) => 1e-2 * Math.exp(-0.01 * 10 * k)), flat(1e-6)).mismatch, true);
});

function report(name: string, r: RunResult, tag: string): string {
  const v = r.verdict;
  const line = `${name}: ${v.class} sigma ${v.sigma.toFixed(4)} /s, K slope ${v.sigmaK.toFixed(4)}${v.mismatch ? ' (K MISMATCH)' : ''}, a first ${r.a[0]!.toExponential(2)}, last ${r.a[r.a.length - 1]!.toExponential(2)}, max substeps ${r.maxSubsteps}, top drift ${r.topDrift.toExponential(2)} m, events ${r.events}, ${r.ms} ms`;
  if (LONG) {
    mkdirSync(new URL('../artifacts/stability/', import.meta.url), { recursive: true });
    const rows = r.a.map((a, k) => `${(k + 0.5) * 10}\t${a}\t${r.K[k]}`);
    writeFileSync(new URL(`../artifacts/stability/${tag}.tsv`, import.meta.url), ['t_s\ta_m\tK_max_J', ...rows].join('\n') + '\n');
    writeFileSync(new URL(`../artifacts/stability/${tag}.txt`, import.meta.url), line + '\n');
  }
  console.log(line);
  return line;
}

function run(name: string, tag: string, make: () => TowerScene): RunResult {
  const scene = make();
  try {
    const r = runScene(scene, LONG ? 600 : 80);
    report(name, r, `${tag}${LONG ? '-600s' : '-80s'}`);
    return r;
  } finally {
    scene.world.free();
  }
}

test('terrain tower (standard tower on rock): the knock dies away', () => {
  const r = run('tower', 'tower', () => towerScene(core));
  assert.notEqual(r.verdict.class, 'growth');
  assert.ok(r.verdict.a.length >= 7);
  e3On('tower', r);
});

test('craft stack on rock (sleeping at its default): the knock dies away', () => {
  const r = run('stack', 'stack', () => stackScene(core));
  assert.notEqual(r.verdict.class, 'growth');
  e3On('stack', r);
});

/**
 * E3 with structural damping on (13.5: `buildTower` and the assembler send the default rate): the
 * tracked mid-height node's horizontal amplitude in the window 50 to 60 s after the knock under 1 mm,
 * and, in the long run, the top's drift from the 60 s window to the last under 5 mm.
 */
function e3On(name: string, r: RunResult): void {
  assert.ok(r.a[5]! < 1e-3, `${name}: amplitude ${r.a[5]} m in the window ending at 60 s`);
  if (LONG) assert.ok(r.topDrift < 5e-3, `${name}: top drift ${r.topDrift} m from 60 s to 600 s`);
}

test('craft stack on rock with sleeping off (every body live): measured, class recorded', () => {
  // Measurement only: this scene grows over ten minutes (see the engineering record), so the class is reported, not asserted.
  const r = run('stack awake', 'stack-awake', () => stackScene(core, { sleeping: false }));
  assert.ok(r.verdict.a.length >= 7);
});
