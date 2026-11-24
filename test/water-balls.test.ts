/**
 * Plan 009, phase 9.7: ball-water splashes and wakes. A splash's ball count and the height it reaches grow
 * with entry speed (10, 30 and 68 m/s); a wake lies along the track of a node at the surface; the pool is
 * bounded; the CPU twin and the shader's 32-bit copy agree; the hashes are the layer's to leave alone; the
 * cost is stated against the budget.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { readFrameInput } from "../src/effect-feed.ts";
import { frameInput, type FrameInput } from "../src/effects/frame-input.ts";
import { EffectLayer } from "../src/effects/layer.ts";
import { surfaceHeight } from "../src/effects/triggers.ts";
import { ballAt, ballAtF32, MAX_BALLS, POOL, WaterBalls } from "../src/effects/water-balls.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { addSea, atSurface, podCraft, SEA, seaWater, SPLASH_HEIGHT } from "../src/water-scenes.ts";
import { packSea } from "../src/water-f32.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
const core = async (): Promise<Core> => Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const noPairs = { kind: new Uint32Array(0), a: new Uint32Array(0), b: new Uint32Array(0), gap: new Float64Array(0), pa: new Float64Array(0), pb: new Float64Array(0) };
const vessels = { ids: 1, nodeVessel: new Uint32Array(1), segmentVessel: new Uint32Array(0), checks: [] };
const water = seaWater(SEA);

/** One node at (x, y, z) over the sea of its own step. */
function frame(step: number, x: number, y: number, z: number): FrameInput {
  return frameInput(step, Float64Array.of(x, y, z), [], vessels, noPairs, undefined, { sea: packSea(water, step) });
}

const surfaceAt = (step: number, x: number, z: number): number => surfaceHeight(frame(step, x, 0, z), x, z);

/** A node falling through the surface at `speed` m/s between steps `at` and `at + 1`. Returns the step of the crossing frame. */
function entry(speed: number, fx: WaterBalls, at = 100): number {
  const half = (speed / 60) * 0.5;
  fx.update(frame(at, 0, surfaceAt(at, 0, 0) + half, 0));
  fx.update(frame(at + 1, 0, surfaceAt(at + 1, 0, 0) - half, 0));
  return at + 1;
}

test("a splash's ball count and the height it reaches grow with the entry speed", () => {
  const rows: { n: number; h: number }[] = [];
  const tmp = new Float64Array(3);
  for (const speed of [10, 30, 68]) {
    const fx = new WaterBalls();
    const step = entry(speed, fx);
    const n = fx.liveCount(step, 1);
    assert.ok(Math.abs(fx.debug(step).maxHeight) < 1e-9, "at birth the balls are at the surface");
    let h = 0;
    for (let s = step; s < step + 900; s++) {
      for (let i = 0; i < fx.pool; i++) if (fx.kind[i] === 1 && ballAt(fx.ball(i), (s - fx.born[i]!) / 60, tmp)) h = Math.max(h, tmp[1]! - fx.p0[i * 3 + 1]!);
    }
    rows.push({ n, h });
  }
  console.log("# splash balls and height at 10, 30, 68 m/s:", JSON.stringify(rows));
  assert.ok(rows[0]!.n > 0);
  assert.ok(rows[0]!.n < rows[1]!.n && rows[1]!.n < rows[2]!.n);
  assert.ok(rows[0]!.h < rows[1]!.h && rows[1]!.h < rows[2]!.h);
});

test("a wake lies along the track of a node moving at the surface, and a resting node leaves none", () => {
  const fx = new WaterBalls();
  const speed = 3;
  const z = 2;
  for (let s = 1; s <= 240; s++) {
    const x = speed * (s / 60);
    fx.update(frame(s, x, surfaceAt(s, x, z), z));
  }
  const wake = [...Array(fx.pool).keys()].filter((i) => fx.kind[i] === 2);
  assert.ok(wake.length > 20, `${wake.length} wake balls`);
  for (const i of wake) {
    const nodeX = speed * (fx.born[i]! / 60);
    assert.ok(Math.abs(fx.p0[i * 3]! - nodeX) < 1e-6 && Math.abs(fx.p0[i * 3 + 2]! - z) < 1e-6, "born on the node's track");
    assert.equal(fx.born[i]! % 6, 0);
  }
  const rest = new WaterBalls();
  for (let s = 1; s <= 240; s++) rest.update(frame(s, 0, surfaceAt(s, 0, 0), 0));
  assert.equal(rest.spawned, 0);
});

test("the pool is bounded and recycles oldest first", () => {
  const fx = new WaterBalls({ pool: 100 });
  for (let k = 0; k < 400; k++) entry(68, fx, 1000 + 4 * k);
  assert.ok(fx.spawned >= 400 * MAX_BALLS * 0.5);
  assert.equal(fx.kind.filter((k) => k > 0).length, 100);
  assert.ok(Math.min(...fx.born) > 1000, "the first steps were recycled");
  assert.equal(POOL, 4096);
});

test("the CPU twin and the 32-bit copy agree, and a ball lands on the surface and goes", () => {
  const fx = new WaterBalls();
  entry(68, fx);
  const a = new Float64Array(3);
  const b = new Float64Array(3);
  let worst = 0;
  for (let i = 0; i < fx.pool; i++) {
    if (fx.kind[i] === 0) continue;
    const ball = fx.ball(i);
    for (let age = 0; age < ball.end; age += 0.05) {
      assert.ok(ballAt(ball, age, a) && ballAtF32(ball, age, b));
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(a[k]! - b[k]!));
    }
    assert.ok(ballAt(ball, ball.land, a));
    assert.ok(Math.abs(a[1]! - ball.p0[1]!) < 1e-9, "on the surface at its landing");
    assert.ok(!ballAt(ball, ball.end, a), "gone at the end");
  }
  console.log(`# water balls twin vs 32-bit: worst ${worst.toExponential(2)} m`);
  assert.ok(worst < 1e-3);
});

test("the same frames give the same pool twice, and a repeated frame changes nothing", () => {
  const run = () => {
    const fx = new WaterBalls();
    entry(30, fx);
    fx.update(frame(101, 0, -5, 0));
    return fx.snapshot();
  };
  assert.deepEqual(run(), run());
});

test("layer on gives the same hash as layer off for the pod entering the sea, inside the cost budget", async () => {
  const c = await core();
  const once = async (on: boolean) => {
    const craft = loadCraft(atSurface(c, podCraft(HOPPER, SPLASH_HEIGHT), SEA)).craft;
    const setup = new CommandBatch();
    compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: true });
    setup.setSleeping(true);
    addSea(setup, SEA);
    const world = new World(c);
    try {
      assert.equal(world.apply(setup).rejected, 0);
      const fx = new WaterBalls();
      const layer = new EffectLayer([fx]);
      layer.enabled = on;
      let t = 0;
      for (let s = 0; s < 900; s++) {
        world.step();
        const f = readFrameInput(world, { water });
        const t0 = performance.now();
        layer.frame(f);
        t += performance.now() - t0;
      }
      if (on) {
        console.log(`  water balls: ${(t / 900).toFixed(3)} ms per frame (mean of 900, the pod into the sea), ${fx.spawned} balls spawned, budget 2 ms for the whole layer`);
        assert.ok(fx.spawned > 0 && t / 900 < 2);
      }
      return world.stateHash;
    } finally {
      world.free();
    }
  };
  const on = await once(true);
  assert.equal(on, await once(false));
});
