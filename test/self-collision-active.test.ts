/**
 * Plan 016, phase 16.3: activation. Self-collision is on (`SELF_ON`) the way the assembler sends it,
 * and a part only collides with its own craft once it is active (a beam of it broke, a seam folded
 * past the fold angle, or a driven joint is moving it). The same scenes as 16.0 (`test/self-collision-repro.test.ts`)
 * are rerun with self-collision on, and the oracle reads the depth.
 *
 * - An intact craft lists no self pairs and has no active node, through a landing.
 * - L1: the compact leg cut to one beam at 3 and 6 m/s stays out of the hull (deepest excess under half a node radius).
 * - L2: the soft crash landing with the right wing root cut to two beams folds against the fuselage, not through it.
 *
 * The core's step is fixed at 60 Hz with at least 4 substeps (a 240 Hz solver rate); see ER 016, phase 16.3.
 * Numbers print as `[16.3]` lines.
 */
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommandBatch, SELF_ON } from '../src/commands.ts';
import { EVENT_BREAK } from '../src/core.ts';
import { compactHopperText } from '../src/mech-scenes.ts';
import { compileCollide, compilePartTags, type Craft } from '../src/parts/assemble.ts';
import { World } from '../src/world.ts';
import { preparePlaneFlight } from '../src/plane-flight.ts';
import { LoadPilot, trimAt, turnSchedule } from '../src/plane-load.ts';
import { loadCraft } from '../src/parts/craft-file.ts';
import { compactLegCut, hopperHardLanding, runScene, softWingCrash, type Run, type Scene } from './self-collision-scenes.ts';
import type { SelfPair } from './self-collision-oracle.ts';
import { loadCore } from './stability-support.ts';

const core = await loadCore();
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

/** The scene with the craft's collision surface, its part tags and self-collision on, sent before step 0. */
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

/** Smallest node radius among the pair's features' nodes: the L1 and L2 bound is half of it. */
function pairRadius(craft: Craft, p: SelfPair): number {
  const nodes = (kind: 's' | 'c', i: number): number[] => (kind === 's' ? [i] : [craft.beams[i]!.a, craft.beams[i]!.b]);
  const all = [...nodes(p.kind[0] as 's' | 'c', p.a), ...nodes(p.kind[1] as 's' | 'c', p.b)];
  return Math.min(...all.map((n) => craft.nodes[n]!.radius));
}

/** The smallest node radius of the craft (the bound when nothing overlaps). */
function smallestRadius(craft: Craft): number {
  return Math.min(...craft.nodes.map((n) => n.radius));
}

/** Plays the scene with self-collision on and checks the depth bound; returns the run. */
function bounded(scene: Scene, steps: number): Run {
  const run = runScene(core, withSelf(scene), steps, 1);
  const pair = run.deepest.pair;
  const r = pair ? pairRadius(scene.craft, pair) : smallestRadius(scene.craft);
  console.log(
    `[16.3] ${scene.name} self on: deepest excess ${run.deepest.excess.toFixed(4)} m at step ${run.deepest.step}` +
      `${pair ? `, ${pair.kind} ${pair.partA} / ${pair.partB}` : ''}; bound ${(0.5 * r).toFixed(4)} m (half of r ${r}); ${run.broken.size} beams broken; hash ${run.hash}`,
  );
  const watched = [...run.byParts].filter(([k]) => (scene.watch ?? []).some((w) => k.includes(w)));
  const worstWatched = Math.max(0, ...watched.map(([, v]) => v.excess));
  if (watched.length > 0) console.log(`[16.3] ${scene.name} self on: deepest excess of the damaged part (${(scene.watch ?? []).join(', ')}) ${worstWatched.toFixed(4)} m`);
  assert.ok(run.deepest.excess < 0.5 * r, `${scene.name}: deepest self penetration ${run.deepest.excess} m is not under half a node radius (${0.5 * r})`);
  return run;
}

/** Steps the scene and returns the most self pairs and active nodes seen on any step. */
function stats(scene: Scene, steps: number): { pairs: number; active: number; minFold: number; broken: number } {
  const world = new World(core);
  try {
    world.apply(scene.setup);
    let pairs = 0;
    let active = 0;
    let minFold = 1;
    let broken = 0;
    for (let s = 0; s < steps; s++) {
      const b = new CommandBatch();
      scene.script?.(b, s);
      if (b.count > 0) world.apply(b);
      world.step();
      const st = world.selfStats();
      pairs = Math.max(pairs, st.pairs);
      active = Math.max(active, st.active);
      minFold = Math.min(minFold, st.foldCos);
      broken += world.events().filter((e) => e.kind === EVENT_BREAK).length;
    }
    return { pairs, active, minFold, broken };
  } finally {
    world.free();
  }
}

test('an intact craft lists no self pairs and activates nothing through a landing', () => {
  for (const scene of [hopperHardLanding(HOPPER, 3), hopperHardLanding(compactHopperText(HOPPER), 3), softWingCrash(PLANE, { sink: 3, bank: 20, forward: 20 })]) {
    const s = stats(withSelf(scene), 300);
    const angle = (Math.acos(Math.min(1, s.minFold)) * 180) / Math.PI;
    console.log(`[16.3] ${scene.name} intact, self on: most self pairs ${s.pairs}, most active nodes ${s.active}, largest fold ${angle.toFixed(2)} deg`);
    assert.equal(s.active, 0, `${scene.name}: an intact craft has no active node`);
    assert.equal(s.pairs, 0, `${scene.name}: an intact craft lists no self pairs`);
  }
});

test('L1: the compact leg cut to one beam stays out of the hull at 3 and 6 m/s', () => {
  for (const speed of [3, 6]) {
    const scene = compactLegCut(core, HOPPER, speed);
    const s = stats(withSelf(scene), 450);
    assert.ok(s.active > 0, `${speed} m/s: the cut activates the leg`);
    bounded(scene, 450);
  }
});

test('L2: the soft crash landing with the right wing root cut to two beams folds against the fuselage, not through it', () => {
  for (const sink of [3, 6]) {
    const scene = softWingCrash(PLANE, { sink, bank: 20, forward: 20, rootKeep: 2 });
    const run = bounded(scene, 300);
    assert.equal(Math.max(...run.readings.map((r) => r.vessels)), 1, `${sink} m/s: the wing stays attached (one vessel)`);
  }
});

test('activation is deterministic: the same hash twice', () => {
  const a = runScene(core, withSelf(softWingCrash(PLANE, { sink: 3, bank: 20, forward: 20, rootKeep: 2 })), 120, 20);
  const b = runScene(core, withSelf(softWingCrash(PLANE, { sink: 3, bank: 20, forward: 20, rootKeep: 2 })), 120, 20);
  assert.equal(a.hash, b.hash);
});

test('the fold angle: a 4 g turn at 150 m/s activates nothing', () => {
  // The wing-snap test's flight: 1 g for 4 s, then 2 g and 4 g turns, each reached over 1 s and held 4 s.
  const flight = preparePlaneFlight(PLANE, { speed: 150, trim: trimAt(loadCraft(PLANE).craft, 150) });
  const world = new World(core);
  try {
    world.apply(flight.setup);
    const on = new CommandBatch();
    compileCollide(on, flight.craft);
    compilePartTags(on, flight.craft);
    on.setSelfCollide(SELF_ON);
    world.apply(on);
    const pilot = new LoadPilot(flight, turnSchedule(240, [2, 4]));
    let active = 0;
    let pairs = 0;
    let minFold = 1;
    let peak = 0;
    for (let s = 1; s <= 840; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      world.apply(batch);
      world.step();
      const st = world.selfStats();
      active = Math.max(active, st.active);
      pairs = Math.max(pairs, st.pairs);
      minFold = Math.min(minFold, st.foldCos);
      peak = Math.max(peak, pilot.n);
    }
    const angle = (Math.acos(Math.min(1, minFold)) * 180) / Math.PI;
    console.log(`[16.3] 4 g turn at 150 m/s, self on: peak load ${peak.toFixed(2)} g, largest seam fold ${angle.toFixed(2)} deg (fires at 10), most active nodes ${active}, most self pairs ${pairs}`);
    assert.ok(peak > 3.8, `the turn reached ${peak} g`);
    assert.equal(active, 0, 'a 4 g turn activates no part');
    assert.equal(pairs, 0);
  } finally {
    world.free();
  }
});
