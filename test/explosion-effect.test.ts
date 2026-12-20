/**
 * Purpose: plan 022, phase 22.5, the explosion's look (plan 009's effects layer). A blast event becomes a
 * flash, a fireball, a smoke column (a mushroom cloud from 50 t of TNT up), thrown chunks and a shock
 * ring on the ground that follows the core's blast front. The look grows with the yield; the CPU twins
 * and the shaders' 32-bit copies agree far from the world origin; the pools stay bounded; the same
 * frames give the same pools twice; and in the headless blast and tank scenes the layer sees every blast,
 * leaves the hash alone and costs less than the 2 ms frame budget.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_EXPLOSION as CORE_EVENT_EXPLOSION, type CoreBlast, type CoreEvent } from '../src/core.ts';
import { blastAction, buildBareBlastTowers, buildBlastTowers } from '../src/blast-scenes.ts';
import { readFrameInput } from '../src/effect-feed.ts';
import {
  blastLook,
  CAP,
  chunkAt,
  chunkAtF32,
  EVENT_EXPLOSION,
  ExplosionEffect,
  FIREBALL,
  FLASH,
  MAX_BLASTS_PER_FRAME,
  MUSHROOM_KG,
  NO_VESSEL,
  puffAt,
  puffAtF32,
  RING_LIFT,
  ringAt,
  ringAtF32,
  RINGS,
  SMOKE,
} from '../src/effects/explosion.ts';
import { frameInput, type FrameInput } from '../src/effects/frame-input.ts';
import { EffectLayer } from '../src/effects/layer.ts';
import { buildRocketCrash, buildTankChain, chainAction } from '../src/tank-scenes.ts';
import { World } from '../src/world.ts';
import { checkpoint, heartbeat } from './progress.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const BUDGET_MS = 2;
const KILOTON = 5e5;
const noPairs = { kind: new Uint32Array(0), a: new Uint32Array(0), b: new Uint32Array(0), gap: new Float64Array(0), pa: new Float64Array(0), pb: new Float64Array(0) };
const noVessels = { ids: 0, nodeVessel: new Uint32Array(0), segmentVessel: new Uint32Array(0), checks: [] };

/** A blast row as the core gives it. */
function row(x: number, y: number, z: number, yieldKg: number, front: number, vessel = NO_VESSEL): CoreBlast {
  return { x, y, z, yieldKg, radius: 200, vessel, nodes: 0, clipped: 0, impulse: [0, 0, 0], impulseSize: 0, front, time: 0 };
}

/** A frame with these blast rows, one explosion event per row in `fired`, and flat ground at `ground`. */
function frame(step: number, rows: CoreBlast[], fired: number[] = [], ground = 0): FrameInput {
  const events: CoreEvent[] = fired.map((i) => ({ kind: EVENT_EXPLOSION, index: i, step: BigInt(step), value: rows[i]!.yieldKg }));
  const deform = { x0: -50_000, z0: -50_000, cell: 1000, heights: new Float64Array(101 * 101).fill(ground) };
  return frameInput(step, new Float64Array(0), events, noVessels, noPairs, undefined, { deform, blasts: rows });
}

test('the effect reads the core event number for an explosion', () => {
  assert.equal(EVENT_EXPLOSION, CORE_EVENT_EXPLOSION);
});

test('wind follows rising smoke from birth, including caps, without moving the front or debris', () => {
  const fx = new ExplosionEffect(), calm = new ExplosionEffect();
  const rows = [row(0,1,0,400,15), row(50,1,0,MUSHROOM_KG,20)];
  const input = frame(1, rows, [0,1]);
  for (const pool of [fx,calm]) pool.update(input);
  let high = 0;
  for (let step=2;step<=360;step++) {
    const f = frame(step, rows);
    calm.update(f);
    fx.update({...f, windAt(_x,y) {
      high = Math.max(high,y);
      return [step<=180 ? 6 : -6, 0, 0];
    }});
    fx.update({...f, windAt:()=>assert.fail('repeated step moved smoke')});
  }
  assert.ok(high>30);
  assert.deepEqual(fx.ringCentre,calm.ringCentre);
  assert.deepEqual(fx.ringRadius,calm.ringRadius);
  assert.deepEqual(fx.cp0,calm.cp0);
  assert.deepEqual(fx.v0,calm.v0);
  const kinds = new Set<number>();
  for (let i=0;i<fx.puffsSpawned;i++) {
    const born=fx.born[i], k=3*i;
    const smoke=fx.kind[i]===SMOKE || fx.kind[i]===CAP;
    const drift=smoke ? (2*Math.max(0,180-born)-Math.max(0,360-born))/10 : 0;
    if (drift) kinds.add(fx.kind[i]);
    assert.ok(Math.abs(fx.p0[k]-calm.p0[k]-drift)<1e-9);
    assert.equal(fx.p0[k+1],calm.p0[k+1]);
    assert.equal(fx.p0[k+2],calm.p0[k+2]);
  }
  assert.deepEqual(kinds,new Set([SMOKE,CAP]));
  fx.update({...frame(5000,[]),windAt:()=>assert.fail('expired puff sampled')});
});

test('the look grows with the yield, and a mushroom cloud from 50 t of TNT', () => {
  const yields = [1, 10, 100, 400, 5e3, MUSHROOM_KG, KILOTON];
  const looks = yields.map(blastLook);
  for (let i = 1; i < looks.length; i++) {
    const a = looks[i - 1]!;
    const b = looks[i]!;
    for (const k of ['fireball', 'fireballTime', 'flashTime', 'height', 'puffs', 'chunks', 'chunkSpeed', 'chunkSize'] as const) assert.ok(b[k] >= a[k], `${k} at ${yields[i]} kg`);
  }
  yields.forEach((y, i) => assert.equal(looks[i]!.mushroom, y >= MUSHROOM_KG, `mushroom at ${y} kg`));
  const near = (v: number, want: number) => Math.abs(v - want) / want < 0.1;
  assert.ok(near(blastLook(100).fireball, 5), `100 kg fireball ${blastLook(100).fireball} m`);
  assert.ok(near(blastLook(KILOTON).fireball, 45), `1 kt fireball ${blastLook(KILOTON).fireball} m`);
  console.log(`# look (kg: fireball m, smoke m, puffs, chunks): ${yields.map((y, i) => `${y}: ${looks[i]!.fireball.toFixed(1)}, ${looks[i]!.height.toFixed(0)}, ${looks[i]!.puffs}, ${looks[i]!.chunks}`).join('; ')}`);
});

test('one event spawns a flash, a fireball, smoke and chunks, and a cap for a mushroom', () => {
  for (const y of [1, 400, KILOTON]) {
    const fx = new ExplosionEffect();
    fx.update(frame(10, [row(3, 2, -4, y, 1)], [0]));
    const look = blastLook(y);
    assert.equal(fx.blastsSpawned, 1);
    assert.equal(fx.puffsSpawned, look.puffs, `${y} kg puffs`);
    assert.equal(fx.chunksSpawned, look.chunks, `${y} kg chunks`);
    let flash = 0;
    let fire = 0;
    let smoke = 0;
    let cap = 0;
    for (let i = 0; i < fx.puffPool; i++) {
      if (fx.kind[i] === FLASH) flash++;
      if (fx.kind[i] === FIREBALL) fire++;
      if (fx.kind[i] === SMOKE) smoke++;
      if (fx.kind[i] === CAP) cap++;
    }
    assert.equal(flash, 1);
    assert.ok(fire >= 8 && smoke > 0);
    assert.equal(cap > 0, look.mushroom, `${y} kg cap`);
    // Chunks come down on the ground, not through it.
    const out = new Float64Array(3);
    for (let i = 0; i < look.chunks; i++) {
      chunkAt(fx.cp0.subarray(i * 3, i * 3 + 3), fx.cv0.subarray(i * 3, i * 3 + 3), fx.chunkLand[i]!, fx.chunkLand[i]!, out);
      assert.ok(Math.abs(out[1]! - 0.1) < 1e-6, `chunk ${i} lands at ${out[1]}`);
    }
    // The flash shows at once and every puff is gone by the end of the longest life.
    assert.equal(fx.liveCount(10, FLASH), 1);
    let last = 0;
    for (let i = 0; i < fx.puffPool; i++) if (fx.kind[i]) last = Math.max(last, fx.born[i]! + fx.end[i]! * 60);
    assert.equal(fx.liveCount(Math.ceil(last) + 1), 0);
  }
});

test('the CPU twins and the 32-bit copies agree far from the world origin', () => {
  // The page uploads starts relative to the render origin (`setRelative`), so the copies get them that way.
  const centre = [12_345.5, 310.25, -7_654.75];
  const origin = [12_300, 300, -7_600];
  const rel = (p: ArrayLike<number>) => [p[0]! - origin[0]!, p[1]! - origin[1]!, p[2]! - origin[2]!];
  const a = new Float64Array(4);
  const b = new Float64Array(4);
  let worst = 0;
  let n = 0;
  for (const y of [1, 400, KILOTON]) {
    const fx = new ExplosionEffect({ groundY: 300 });
    fx.update(frameInput(5, new Float64Array(0), [{ kind: EVENT_EXPLOSION, index: 0, step: 5n, value: y }], noVessels, noPairs, undefined, { blasts: [row(centre[0]!, centre[1]!, centre[2]!, y, 10)] }));
    for (let i = 0; i < fx.puffPool; i++) {
      if (!fx.kind[i]) continue;
      const d = fx.puff(i);
      const r = { ...d, p0: rel(d.p0) };
      for (let j = 0; j < 7; j++) {
        const t = (d.end * j) / 7;
        assert.ok(puffAt(d, t, a) && puffAtF32(r, t, b));
        for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(a[k]! - origin[k]! - b[k]!));
        worst = Math.max(worst, Math.abs(a[3]! - b[3]!));
        n++;
      }
      assert.ok(!puffAt(d, d.end, a) && !puffAtF32(r, d.end, b), 'a puff is gone at its end');
    }
    for (let i = 0; i < fx.chunkPool; i++) {
      if (fx.chunkBorn[i]! < 0) continue;
      const p0 = fx.cp0.subarray(i * 3, i * 3 + 3);
      const v0 = fx.cv0.subarray(i * 3, i * 3 + 3);
      const land = fx.chunkLand[i]!;
      for (const t of [0, 0.3 * land, land, land + 1]) {
        assert.ok(chunkAt(p0, v0, t, land, a) && chunkAtF32(rel(p0), v0, t, land, b));
        for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(a[k]! - origin[k]! - b[k]!));
        n++;
      }
    }
    for (const r of [1, 37.5, 900]) {
      for (const side of [-0.5, 0, 0.5]) {
        ringAt(centre, r, Math.cos(1), Math.sin(1), side, a);
        ringAtF32(rel(centre), r, Math.cos(1), Math.sin(1), side, b);
        for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(a[k]! - origin[k]! - b[k]!));
        n++;
      }
    }
  }
  console.log(`# explosion twins vs 32-bit over ${n} samples: worst ${worst.toExponential(2)} m`);
  assert.ok(worst < 1e-3, `the 32-bit copies are ${worst} m off`);
});

test('the pools stay bounded under many 1 kt blasts, and a crowded frame drops the extras', () => {
  const fx = new ExplosionEffect();
  for (let s = 1; s <= 40; s++) fx.update(frame(s * 10, [row(s * 100, 1, 0, KILOTON, 5)], [0]));
  assert.equal(fx.blastsSpawned, 40);
  assert.equal(fx.p0.length, fx.puffPool * 3);
  assert.equal(fx.cp0.length, fx.chunkPool * 3);
  assert.ok(fx.puffsSpawned > fx.puffPool && fx.chunksSpawned > fx.chunkPool, 'the pools wrapped');
  assert.ok(fx.seen.length <= 64);
  let on = 0;
  for (let k = 0; k < RINGS; k++) on += fx.ringOn[k]!;
  assert.ok(on <= RINGS);
  const many = Array.from({ length: MAX_BLASTS_PER_FRAME + 3 }, (_, i) => row(i * 50, 1, 0, 100 + i, 3));
  const crowd = new ExplosionEffect();
  crowd.update(frame(7, many, many.map((_, i) => i)));
  assert.equal(crowd.blastsSpawned, MAX_BLASTS_PER_FRAME);
  assert.equal(crowd.dropped, 3);
});

test('the same frames give the same pools twice; a repeated step changes nothing', () => {
  const go = (rep: number) => {
    const fx = new ExplosionEffect();
    for (let s = 1; s <= 30; s++) {
      const rows = [row(10, 1, 5, 400, s), row(-20, 3, 8, KILOTON, s * 2, 4)];
      for (let r = 0; r < rep; r++) fx.update(frame(s, rows, s === 3 ? [0] : s === 9 ? [1] : []));
    }
    return fx.snapshot();
  };
  assert.deepEqual(go(1), go(1));
  assert.deepEqual(go(3), go(1));
});

test('the ring follows the front where it meets the ground, and goes when the row does', () => {
  const fx = new ExplosionEffect();
  const h = 4;
  fx.update(frame(1, [row(0, h, 0, 400, 2)], [0]));
  const ring = fx.seen[0]!.ring;
  assert.equal(fx.ringOn[ring], 0, 'a front still above the ground draws no ring');
  fx.update(frame(2, [row(0, h, 0, 400, 30)]));
  assert.equal(fx.ringOn[ring], 1);
  assert.ok(Math.abs(fx.ringRadius[ring]! - Math.sqrt(30 * 30 - h * h)) < 1e-9);
  assert.equal(fx.ringCentre[ring * 3 + 1], RING_LIFT);
  fx.update(frame(3, []));
  assert.equal(fx.ringOn[ring], 0, 'the row is gone');
});

interface SceneRun {
  hash: bigint;
  events: number;
  fx: ExplosionEffect | null;
  ringChecks: number;
  meanMs: number;
  maxMs: number;
}

/** Steps a scene `steps` times; with the layer on, feeds it the frame input after every step as the page does. */
function runScene(build: (b: CommandBatch) => void, steps: number, action: (b: CommandBatch, s: number) => void, on: boolean): SceneRun {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    build(b);
    assert.equal(w.apply(b).rejected, 0, 'the scene builds');
    const fx = on ? new ExplosionEffect() : null;
    const layer = fx ? new EffectLayer([fx]) : null;
    let events = 0;
    let ringChecks = 0;
    let total = 0;
    let max = 0;
    let frames = 0;
    for (let s = 0; s < steps; s++) {
      const c = new CommandBatch();
      action(c, s);
      w.apply(c);
      w.step();
      for (const e of w.events()) if (e.kind === CORE_EVENT_EXPLOSION) events++;
      if (layer && fx) {
        const t0 = performance.now();
        const f = readFrameInput(w, undefined, (x,y,z) => {
          const [u,v,r] = w.windAt(x,y,z);
          return [u+6,v,r];
        });
        layer.frame(f);
        const ms = performance.now() - t0;
        total += ms;
        max = Math.max(max, ms);
        frames++;
        // Every drawn ring is its blast's front cut by the ground.
        for (const seen of fx.seen) {
          if (!fx.ringOn[seen.ring]) continue;
          const r = f.blasts?.find((x) => x.x === seen.centre[0] && x.y === seen.centre[1] && x.z === seen.centre[2]);
          if (!r) continue;
          const h = r.y - seen.ground;
          assert.ok(Math.abs(fx.ringRadius[seen.ring]! - Math.sqrt(r.front * r.front - h * h)) < 1e-9);
          ringChecks++;
        }
      }
      heartbeat(s / 60);
    }
    return { hash: w.stateHash, events, fx, ringChecks, meanMs: frames ? total / frames : 0, maxMs: max };
  } finally {
    w.free();
  }
}

const SCENES: { name: string; build: (b: CommandBatch) => void; steps: number; action: (b: CommandBatch, s: number) => void }[] = [
  { name: 'blast towers, 400 kg', build: (b) => buildBlastTowers(b), steps: 240, action: (b, s) => blastAction(b, s) },
  { name: 'bare towers, 1 kt', build: (b) => buildBareBlastTowers(b), steps: 200, action: (b, s) => blastAction(b, s, KILOTON) },
  { name: 'rocket crash', build: (b) => buildRocketCrash(b), steps: 120, action: () => {} },
  { name: 'tank chain', build: (b) => buildTankChain(b), steps: 180, action: chainAction },
];

test('in the blast and tank scenes the layer sees every blast, keeps the hash, and fits the budget', () => {
  const lines: string[] = [];
  SCENES.forEach((sc, i) => {
    checkpoint(i, SCENES.length, sc.name);
    const off = runScene(sc.build, sc.steps, sc.action, false);
    const on = runScene(sc.build, sc.steps, sc.action, true);
    assert.equal(on.hash, off.hash, `${sc.name}: one hash with the layer on and off`);
    assert.ok(on.events > 0, `${sc.name}: the scene blasts`);
    assert.equal(on.events, off.events);
    assert.equal(on.fx!.blastsSpawned, on.events, `${sc.name}: the layer saw every blast`);
    assert.equal(on.fx!.missed + on.fx!.dropped, 0);
    assert.ok(on.ringChecks > 0, `${sc.name}: a ring was drawn and checked`);
    assert.ok(on.meanMs < BUDGET_MS, `${sc.name}: ${on.meanMs.toFixed(3)} ms a frame`);
    lines.push(`${sc.name}: ${on.events} blasts, ${on.ringChecks} ring checks, ${on.meanMs.toFixed(3)} ms mean, ${on.maxMs.toFixed(2)} ms max`);
  });
  checkpoint(SCENES.length, SCENES.length, 'done');
  console.log(`# explosion layer per scene (budget ${BUDGET_MS} ms): ${lines.join('; ')}`);
});
