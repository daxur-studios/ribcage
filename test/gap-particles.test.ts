/**
 * Purpose: plan 009, phase 9.3, particles over the gap of a torn seam. On the plane's snapped wing
 * (seam 12 opens at step 254) and on the hopper's hard landing (two seams only partly broken): the spawn
 * starts at the open step, the pool is bounded, the particles' box covers the gap line at the open step,
 * the CPU twin and the shader's 32-bit copy agree, the same recording gives the same particles twice,
 * a paused or repeated frame changes nothing, and the core's hash is the same with the layer on.
 * Value: tearing is seen with the gap covered, and the numbers say so.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_BREAK } from "../src/core.ts";
import { readFrameInput } from "../src/effect-feed.ts";
import { frameInput, type FrameInput } from "../src/effects/frame-input.ts";
import { GapParticles, PARTICLE_LIFE, PER_PAIR, PER_STEP, POOL, SPAWN_STEPS, particleAt, particleAtF32 } from "../src/effects/gap-particles.ts";
import { EffectLayer } from "../src/effects/layer.ts";
import { buildSeamTable, SeamTracker } from "../src/effects/seams.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { preparePlaneFlight } from "../src/plane-flight.ts";
import { LoadPilot, pullSchedule, trimAt } from "../src/plane-load.ts";
import { decodeRecording, Player } from "../src/recording.ts";
import { seamTableOf } from "../src/seam-dump.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

interface PlaneRun {
  hash: string;
  fx: GapParticles | null;
  tracker: SeamTracker | null;
  openPositions: Float64Array | null;
  ends: Uint32Array;
  /** Live counts of seam 12 (the wing root) per step. */
  live: Map<number, number>;
}

/** The plane's hard pull for 340 steps. `repeat` feeds every frame that many times (paused frames). */
async function planeRun(on: boolean, opts: { pool?: number; repeat?: number } = {}): Promise<PlaneRun> {
  const flight = preparePlaneFlight(PLANE, { speed: 180, trim: trimAt(loadCraft(PLANE).craft, 180) });
  const world = new World(await loadCore());
  try {
    world.apply(flight.setup);
    const table = seamTableOf(world);
    const ends = world.snapshot().beams.ends;
    const tracker = new SeamTracker(table);
    const fx = new GapParticles(tracker, ends, opts.pool === undefined ? {} : { pool: opts.pool });
    const layer = new EffectLayer([fx]);
    layer.enabled = on;
    const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
    const live = new Map<number, number>();
    let openPositions: Float64Array | null = null;
    for (let s = 1; s <= 340; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      world.apply(batch);
      world.step();
      const input = readFrameInput(world);
      for (let r = 0; r < (opts.repeat ?? 1); r++) layer.frame(input);
      if (on && !openPositions && tracker.isOpen(12)) openPositions = Float64Array.from(input.positions);
      live.set(s, fx.liveCount(s, 12));
    }
    return { hash: String(world.stateHash), fx: on ? fx : null, tracker: on ? tracker : null, openPositions, ends, live };
  } finally {
    world.free();
  }
}

test("the plane's snapped wing: the spawn starts at the open step, the box covers the gap line, the gap is never bare", async () => {
  const run = await planeRun(true);
  const fx = run.fx!;
  assert.deepEqual(run.tracker!.dump(), [{ seam: 12, open_step: 254 }]);
  // Nothing spawns for a closed seam; every particle is the open seam's, born from the open step on.
  const born = new Set<number>();
  for (let i = 0; i < fx.pool; i++) {
    if (fx.seam[i]! < 0) continue;
    assert.equal(fx.seam[i], 12);
    born.add(fx.born[i]!);
  }
  assert.equal(Math.min(...born), 254, "the spawn starts at the open step, within one step");
  assert.equal(Math.max(...born), 340);
  for (let s = 1; s < 254; s++) assert.equal(run.live.get(s), 0, `particles before the seam opened (step ${s})`);
  for (let s = 254; s <= 340; s++) assert.ok(run.live.get(s)! > 0, `the gap is bare at step ${s}`);
  // The box of the particles born at the open step covers the gap line (every beam's two end nodes) then.
  const box = fx.boxOfBorn(12, 254)!;
  const p = run.openPositions!;
  for (const b of run.tracker!.table.seams[12]!.beams) {
    for (let e = 0; e < 2; e++) {
      const n = run.ends[b * 2 + e]!;
      for (let d = 0; d < 3; d++) {
        assert.ok(p[n * 3 + d]! >= box[d]! - 1e-9 && p[n * 3 + d]! <= box[3 + d]! + 1e-9, `node ${n} axis ${d} is outside the particles' box`);
      }
    }
  }
  const dbg = fx.debug(340, p);
  assert.equal(dbg.rows.filter((r) => r.spawning).length, 1);
  assert.equal(dbg.total, fx.liveCount(340));
  assert.equal(dbg.lines.positions.length, run.tracker!.table.seams[12]!.beams.length * 6);
  console.log(`  wing seam 12: ${run.tracker!.table.seams[12]!.beams.length} beams, ${fx.spawned} spawned, ${fx.liveCount(340)} live at step 340, box ${box.map((v) => v.toFixed(2)).join(" ")}`);
});

test("the pool is bounded, oldest first", async () => {
  const run = await planeRun(true, { pool: 128 });
  const fx = run.fx!;
  assert.ok(fx.spawned > 128, "the small pool was recycled");
  for (let s = 254; s <= 340; s++) assert.ok(run.live.get(s)! <= 128);
  assert.ok(fx.liveCount(340) <= 128);
  assert.equal(fx.pool, 128);
  assert.equal(POOL, 4096);
  assert.equal(new GapParticles(run.tracker!, run.ends).pool, POOL);
  // Oldest recycled first: the newest step is present, the open step's particles are gone.
  const steps = [...fx.born].filter((b) => b >= 0);
  assert.equal(Math.max(...steps), 340);
  assert.ok(Math.min(...steps) > 254, "the oldest particles were recycled");
});

test("the CPU twin and the shader's 32-bit copy agree", async () => {
  const run = await planeRun(true);
  const fx = run.fx!;
  const a = new Float64Array(3);
  const b = new Float64Array(3);
  let worst = 0;
  let checked = 0;
  for (const step of [254, 261, 340]) {
    for (let i = 0; i < fx.pool; i++) {
      if (!fx.isLive(i, step)) continue;
      const age = (step - fx.born[i]!) / 60;
      particleAt(fx.p0.subarray(i * 3, i * 3 + 3), fx.v0.subarray(i * 3, i * 3 + 3), age, a);
      particleAtF32(fx.p0.subarray(i * 3, i * 3 + 3), fx.v0.subarray(i * 3, i * 3 + 3), age, b);
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(a[k]! - b[k]!));
      checked++;
    }
  }
  assert.ok(checked > 100);
  assert.ok(worst < 1e-3, `the 32-bit copy is ${worst} m off (the plane flies at 180 m/s, far from the origin)`);
  // At age 0 the particle is exactly where it was born.
  particleAt([1, 2, 3], [4, 5, 6], 0, a);
  assert.deepEqual([...a], [1, 2, 3]);
  console.log(`  twin vs 32-bit copy over ${checked} particles: worst ${worst.toExponential(1)} m`);
});

test("the same recording gives the same particles twice, and paused frames change nothing", async () => {
  const one = await planeRun(true);
  const two = await planeRun(true);
  assert.deepEqual(one.fx!.snapshot(), two.fx!.snapshot());
  // Every frame fed three times (a paused page redraws): the same pool.
  const paused = await planeRun(true, { repeat: 3 });
  assert.deepEqual(paused.fx!.snapshot(), one.fx!.snapshot());
  assert.deepEqual([...paused.live], [...one.live]);
});

test("layer off and on end the hard pull on one hash", async () => {
  const off = await planeRun(false);
  const on = await planeRun(true);
  assert.equal(on.hash, off.hash, "the particle layer changed the core's state");
});

test("the hopper's hard landing opens no seam whole, so a partly broken seam spawns nothing", async () => {
  const rec = decodeRecording(new Uint8Array(readFileSync(new URL("./fixtures/hard-landing-rigid.rcrd", import.meta.url))));
  const world = new World(await loadCore());
  try {
    const player = new Player(world, rec);
    player.start();
    const tracker = new SeamTracker(seamTableOf(world));
    const fx = new GapParticles(tracker, world.snapshot().beams.ends);
    while (!player.done) {
      player.advance();
      fx.update(readFrameInput(world));
      assert.equal(fx.liveCount(Number(world.stepCount)), 0);
    }
    assert.equal(player.mismatch, null);
    assert.equal(world.stateHash, rec.finalHash, "the hash with the layer on");
    assert.equal(fx.spawned, 0);
    assert.deepEqual(tracker.dump(), []);
    const partly = tracker.table.seams.filter((s) => tracker.fraction(s.index) > 0).length;
    assert.ok(partly >= 1, "the hard landing breaks beams of some seam");
    console.log(`  hopper hard landing: ${partly} seams partly broken, 0 particles`);
  } finally {
    world.free();
  }
});

// ---- a hand-made seam: the window, the pairs, the seeds ---------------------------------------

function hand() {
  const ends = Uint32Array.from([0, 1, 2, 3, 1, 2, 0, 3, 3, 4]);
  const table = buildSeamTable({ nodeSegment: Uint32Array.from([0, 0, 1, 1, 2]), parent: Uint32Array.from([0xffffffff, 0, 1]), seamA: Uint32Array.from([0, 1]), seamB: Uint32Array.from([1, 2]) }, ends);
  return { table, ends };
}

const positions = Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0]);
const emptyPairs = { kind: new Uint32Array(0), a: new Uint32Array(0), b: new Uint32Array(0), gap: new Float64Array(0), pa: new Float64Array(0), pb: new Float64Array(0) };

function frame(step: number, breaks: number[] = [], pairs = emptyPairs): FrameInput {
  const events = breaks.map((index) => ({ kind: EVENT_BREAK, index, step: BigInt(step), value: 0.5 }));
  return frameInput(step, positions, events, {} as never, pairs);
}

test("a seam spawns for exactly 90 steps from its open step, and the gap is covered the whole time", () => {
  const { table, ends } = hand();
  const fx = new GapParticles(new SeamTracker(table), ends, { pool: 20000 });
  const liveAt: number[] = [];
  for (let s = 1; s <= 200; s++) {
    fx.update(frame(s, s === 5 ? [2, 3] : []));
    liveAt[s] = fx.liveCount(s);
  }
  const born = new Set<number>();
  for (let i = 0; i < fx.pool; i++) if (fx.seam[i]! >= 0) born.add(fx.born[i]!);
  assert.equal(Math.min(...born), 5);
  assert.equal(Math.max(...born), 5 + SPAWN_STEPS - 1);
  assert.equal(born.size, SPAWN_STEPS);
  for (let s = 1; s < 5; s++) assert.equal(liveAt[s], 0);
  for (let s = 5; s < 5 + SPAWN_STEPS + PARTICLE_LIFE - 1; s++) assert.ok(liveAt[s]! > 0, `bare at step ${s}`);
  assert.equal(liveAt[5 + SPAWN_STEPS + PARTICLE_LIFE - 1], 0);
  // Seam 1 (one beam) never opened: none of its particles. At the open step: 2 anchors per beam of seam 0 plus PER_STEP.
  assert.equal(fx.liveCount(5, 1), 0);
  assert.equal(fx.liveCount(5, 0), 4 + PER_STEP);
  assert.equal(fx.spawned, 4 + PER_STEP * SPAWN_STEPS);
});

test("a repeated or earlier frame is ignored; a single step adds exactly one step of spawns", () => {
  const { table, ends } = hand();
  const fx = new GapParticles(new SeamTracker(table), ends);
  fx.update(frame(5, [2, 3]));
  const a = fx.snapshot();
  fx.update(frame(5, [2, 3]));
  fx.update(frame(4));
  assert.deepEqual(fx.snapshot(), a);
  fx.update(frame(6));
  assert.equal(fx.spawned, 4 + PER_STEP * 2);
});

test("a craft pair pressed at the seam adds particles there; a far or open-gap pair adds none", () => {
  const { table, ends } = hand();
  const pair = (x: number, gap: number) => ({ kind: Uint32Array.from([1]), a: Uint32Array.from([0]), b: Uint32Array.from([1]), gap: Float64Array.from([gap]), pa: Float64Array.from([x, 0.5, 0]), pb: new Float64Array(3) });
  const run = (pairs: typeof emptyPairs) => {
    const fx = new GapParticles(new SeamTracker(table), ends);
    fx.update(frame(5, [2, 3], pairs));
    return fx.spawned;
  };
  const base = run(emptyPairs);
  assert.equal(run(pair(0.5, 0)), base + PER_PAIR);
  assert.equal(run(pair(40, 0)), base);
  assert.equal(run(pair(0.5, 0.5)), base);
});

test("spawns are seeded by step and seam, never by the clock", () => {
  const { table, ends } = hand();
  const run = () => {
    const fx = new GapParticles(new SeamTracker(table), ends);
    for (let s = 1; s <= 30; s++) fx.update(frame(s, s === 5 ? [2, 3] : []));
    return fx.snapshot();
  };
  assert.deepEqual(run(), run());
  const src = readFileSync(new URL("../src/effects/gap-particles.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /Math\.random|Date\.now|performance\.now/);
});
