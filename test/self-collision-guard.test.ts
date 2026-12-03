/**
 * Plan 016, phase 16.4: the wrong-side guard. A self pair that has crossed the other's centre line
 * is pushed back along the side it came from, not out through the far side.
 *
 * - L1 and L2 at 60 Hz and at the 30 Hz stand-in. The fixed step is 60 Hz and its substep count
 *   follows the craft's stiffness (4 to 32), so a 30 Hz host is stood in for by doubling every
 *   speed: the contact search then sees the same travel per search as at 30 Hz (see ER 016,
 *   phase 16.4). Fewer substeps does not do it: the craft shreds with self collision off.
 * - The fold sweep: a block folded into another at 1, 3 and 10 times a normal angular speed. No
 *   sphere is left on the far side of a capsule.
 *
 * Numbers print as `[16.4]` lines.
 */
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommandBatch, SELF_ON } from '../src/commands.ts';
import { compileCollide, compilePartTags, type Craft } from '../src/parts/assemble.ts';
import { compactLegCut, runScene, softWingCrash, type Run, type Scene } from './self-collision-scenes.ts';
import { foldSweep } from './self-collision-fold.ts';
import type { SelfPair } from './self-collision-oracle.ts';
import { loadCore } from './stability-support.ts';

const core = await loadCore();
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

function withSelf(scene: Scene): Scene {
  const inner = scene.script;
  return {
    ...scene,
    name: `${scene.name}-self`,
    script: (b: CommandBatch, s: number) => {
      if (s === 0) {
        compileCollide(b, scene.craft);
        compilePartTags(b, scene.craft);
        b.setSelfCollide(SELF_ON);
      }
      inner?.(b, s);
    },
  };
}

function pairRadius(craft: Craft, p: SelfPair): number {
  const nodes = (kind: 's' | 'c', i: number): number[] => (kind === 's' ? [i] : [craft.beams[i]!.a, craft.beams[i]!.b]);
  const all = [...nodes(p.kind[0] as 's' | 'c', p.a), ...nodes(p.kind[1] as 's' | 'c', p.b)];
  return Math.min(...all.map((n) => craft.nodes[n]!.radius));
}

function bounded(scene: Scene, steps: number, rate: string): Run {
  const run = runScene(core, withSelf(scene), steps);
  const pair = run.deepest.pair;
  const r = pair ? pairRadius(scene.craft, pair) : Math.min(...scene.craft.nodes.map((n) => n.radius));
  console.log(`[16.4] ${scene.name} at ${rate}: deepest excess ${run.deepest.excess.toFixed(4)} m at step ${run.deepest.step}; bound ${(0.5 * r).toFixed(4)} m; ${run.broken.size} beams broken; hash ${run.hash}`);
  assert.ok(run.deepest.excess < 0.5 * r, `${scene.name}: deepest self penetration ${run.deepest.excess} m is not under half a node radius (${0.5 * r})`);
  return run;
}

// [rate, speed factor]: 30 Hz travels twice as far between two searches.
const RATES: [string, number][] = [['60 Hz', 1], ['30 Hz stand-in', 2]];

test('L1 at both rates: the compact leg cut to one beam stays out of the hull at 3 and 6 m/s', () => {
  for (const [rate, k] of RATES) for (const speed of [3, 6]) bounded(compactLegCut(core, HOPPER, speed * k), 450, rate);
});

test('L2 at both rates: the soft crash landing folds the wing against the fuselage, not through it', () => {
  for (const [rate, k] of RATES) {
    for (const sink of [3, 6]) {
      const run = bounded(softWingCrash(PLANE, { sink: sink * k, bank: 20, forward: 20 * k, rootKeep: 2 }), 300, rate);
      assert.equal(Math.max(...run.readings.map((r) => r.vessels)), 1, `${sink} m/s: the wing stays attached (one vessel)`);
    }
  }
});

test('the fold sweep: at 1, 3 and 10 times the angular speed no sphere is left on the far side of a capsule', () => {
  const rows: string[] = [];
  const bad: string[] = [];
  for (const k of [1, 3, 10]) {
    const f = foldSweep(core, k);
    const row = `${k}x: excess ${f.excess.toFixed(4)} m, crossings ${f.crossings}, far side ${f.farSide}, pairs ${f.pairs}, impulse ${f.selfImpulse.toFixed(1)}, hash ${f.hash}`;
    rows.push(row);
    if (f.farSide > 0 || f.crossings > 0) bad.push(row);
  }
  console.log(`[16.4] fold sweep | ${rows.join(' | ')}`);
  assert.deepEqual(bad, [], 'a sphere crossed a capsule or was left on its far side');
});

test('the guard is deterministic: the fold at 10x ends on one hash twice', () => {
  assert.equal(foldSweep(core, 10, 100).hash, foldSweep(core, 10, 100).hash);
});

test('the fold beyond the sweep (20x to 160x): numbers only, the guard does not yet hold these', () => {
  const rows: string[] = [];
  for (const k of [20, 40, 80, 160]) {
    const f = foldSweep(core, k);
    rows.push(`${k}x: excess ${f.excess.toFixed(3)} m, crossings ${f.crossings}, far side ${f.farSide}, impulse ${f.selfImpulse.toFixed(0)}`);
  }
  console.log(`[16.4] fold beyond the sweep | ${rows.join(' | ')}`);
});
