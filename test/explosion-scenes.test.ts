/**
 * Plan 022, phase 22.6: the Explosions page's scenes, run in Node as the page runs them.
 * The law: each free probe takes the push the published curve gives, within 2%, and meets the front in
 * the step the curve gives, from 1 kg to 1 kt. A tower near a 400 kg blast loses walls and the far one
 * keeps them; a bare frame near it breaks. The crater is as deep and wide as the law, a box rests in it,
 * and a save loads and runs on the same. The rocket crash's slow tank holds, the 20 m/s one bursts and the
 * 40 m/s one blasts with all its fuel; the plane's tank blasts. The effects change no hash.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { readFrameInput } from '../src/effect-feed.ts';
import { ExplosionEffect } from '../src/effects/explosion.ts';
import { EffectLayer } from '../src/effects/layer.ts';
import {
  buildExplosionScene,
  CraterCheck,
  CrashWatch,
  DEFAULT_YIELD,
  isCrashScene,
  KILOTON_KG,
  LawMeter,
  ROCKET_TANK_YIELD,
  TowerWatch,
  type CraterReading,
  type ExplosionSceneId,
  type Rupture,
  type TowerReading,
} from '../src/explosion-scenes.ts';
import { CRASH_SPEEDS } from '../src/tank-scenes.ts';
import { World } from '../src/world.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

interface Ran {
  hash: bigint;
  law: { law: number; published: number; frontOk: boolean; reached: number } | null;
  near: TowerReading | null;
  far: TowerReading | null;
  crater: CraterReading | null;
  ruptures: Rupture[];
  /** Blasts the effects layer spawned (0 with it off). */
  blasts: number;
}

/** Runs scene `id` at `yieldKg` to its end as the page does; `fx` runs the effects layer on every step as well. */
function run(id: ExplosionSceneId, yieldKg = DEFAULT_YIELD[id], fx = false): Ran {
  const world = new World(core);
  const b = new CommandBatch();
  const scene = buildExplosionScene(b, id, yieldKg, false, PLANE);
  assert.equal(world.apply(b).rejected, 0, `${id} builds`);
  for (const more of scene.more) assert.equal(world.apply(more).rejected, 0, `${id}'s later batches`);
  const meter = id === 'law' ? new LawMeter(core, scene) : null;
  const watch = scene.towers ? new TowerWatch(scene.towers, world.positions().slice()) : null;
  const crater = scene.crater ? new CraterCheck(core, scene) : null;
  const crash = isCrashScene(id) ? new CrashWatch() : null;
  const effect = new ExplosionEffect();
  const layer = fx ? new EffectLayer([effect]) : null;
  try {
    for (let step = 0; step < scene.steps; step++) {
      const c = new CommandBatch();
      scene.script(step, c);
      assert.equal(world.apply(c).rejected, 0, `${id} step ${step}`);
      world.step();
      const events = world.events().map((e) => ({ ...e }));
      if (meter && !meter.done) meter.after(world);
      watch?.after(events, world.positions());
      crater?.after(world);
      crash?.after(events);
      layer?.frame(readFrameInput(world, scene.crater ? {} : undefined));
      heartbeat(step / 60);
    }
    return {
      hash: world.stateHash,
      law: meter ? { ...meter.worst(), reached: meter.readings.filter((r) => r.done).length } : null,
      near: watch?.near ?? null,
      far: watch?.far ?? null,
      crater: crater ? { ...crater.reading } : null,
      ruptures: crash?.ruptures ?? [],
      blasts: effect.blastsSpawned,
    };
  } finally {
    meter?.free();
    crater?.free();
    world.free();
  }
}

test('the law: every probe takes the published push within 2% and meets the front in its step, 1 kg to 1 kt', { timeout: 600_000 }, () => {
  const yields = [1, 400, KILOTON_KG];
  const marks = new Checkpoints(yields.length, 'yields');
  for (const kg of yields) {
    const r = run('law', kg).law!;
    marks.next(`${kg} kg`);
    console.log(`law ${kg} kg: worst ${(100 * r.published).toFixed(2)}% from the published curve, ${(100 * r.law).toFixed(3)}% from the law`);
    assert.equal(r.reached, 9, `${kg} kg: all nine probes took their whole push`);
    assert.ok(r.published < 0.02, `${kg} kg: within 2% of the published curve (${r.published})`);
    assert.ok(r.frontOk, `${kg} kg: the front meets each probe in the step the curve gives`);
  }
});

test('a 400 kg blast takes walls off the near tower and none off the far one; a bare near frame breaks', { timeout: 600_000 }, () => {
  const marks = new Checkpoints(2, 'scenes');
  const t = run('tower');
  marks.next('tower');
  console.log(`tower: near ${JSON.stringify(t.near)}, far ${JSON.stringify(t.far)}`);
  assert.ok(t.near!.wallsOff > 0, 'the near tower loses walls');
  assert.equal(t.far!.wallsOff, 0, 'the far tower keeps its walls');
  assert.equal(t.far!.frameBroken, 0, 'and its frame');
  const b = run('bare');
  marks.next('bare');
  console.log(`bare: near ${JSON.stringify(b.near)}, far ${JSON.stringify(b.far)}`);
  assert.ok(b.near!.frameBroken > 0, 'the bare near frame breaks');
  assert.equal(b.far!.frameBroken, 0, 'the bare far frame holds');
});

test('the crater is as deep and wide as the law, the box rests in it, and a save loads and runs on the same', { timeout: 600_000 }, () => {
  const c = run('crater').crater!;
  console.log(`crater: ${JSON.stringify(c)}`);
  assert.ok(Math.abs(c.depth / c.lawDepth - 1) < 0.05, `depth ${c.depth} against the law's ${c.lawDepth}`);
  assert.ok(Math.abs(c.radius / c.lawRadius - 1) < 0.1, `radius ${c.radius} against the law's ${c.lawRadius}`);
  assert.ok(c.boxBelow > 0, `the box rests below the old ground (${c.boxBelow})`);
  assert.equal(c.loadedSame, true, 'the save loads to the same hash and ground');
  assert.equal(c.ranSame, true, 'and runs on beside the original the same');
});

test('rocket crash: the 5 m/s tank holds, 20 m/s bursts, 40 m/s blasts with all its fuel; the plane blasts', { timeout: 600_000 }, () => {
  const r = run('rocket').ruptures;
  console.log(`rocket crash: ${r.map((x) => `${CRASH_SPEEDS[x.tank]} m/s step ${x.step} ${x.yieldKg.toFixed(1)} kg`).join(', ')}`);
  const of = (speed: number) => r.filter((x) => x.tank === CRASH_SPEEDS.indexOf(speed));
  assert.deepEqual(of(5), [], 'the 5 m/s tank holds');
  assert.equal(of(20).length, 1);
  assert.equal(of(20)[0]!.yieldKg, 0, 'the 20 m/s tank bursts with no blast');
  assert.equal(of(40).length, 1);
  assert.ok(Math.abs(of(40)[0]!.yieldKg - ROCKET_TANK_YIELD) < 1e-9, 'the 40 m/s tank blasts with all its fuel');
  const p = run('plane').ruptures;
  console.log(`plane crash: ${p.map((x) => `step ${x.step} ${x.yieldKg.toFixed(2)} kg`).join(', ')}`);
  assert.equal(p.length, 1, 'the plane tank ruptures');
  assert.ok(p[0]!.yieldKg > 0, 'and blasts');
});

test('the effects change no hash: tower, crater and rocket crash end the same with the layer on and off', { timeout: 600_000 }, () => {
  const ids: ExplosionSceneId[] = ['tower', 'crater', 'rocket'];
  const marks = new Checkpoints(ids.length, 'scenes');
  for (const id of ids) {
    const off = run(id);
    const on = run(id, DEFAULT_YIELD[id], true);
    marks.next(id);
    assert.ok(on.blasts > 0, `${id}: the layer drew a blast`);
    assert.equal(on.hash, off.hash, `${id}: one hash with the effects on and off`);
  }
});
