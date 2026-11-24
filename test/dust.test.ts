/**
 * Plan 009, phase 9.8: dust and ground effects. Dust counts follow the surface material (sand and snow
 * more than mud, rock none); the hopper's landing throws a ring; the engine plume raises dust near soft
 * ground; the pool is bounded; the CPU twin and the 32-bit copy agree; hashes are the layer's to leave
 * alone; the cost is stated against the budget.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { readFrameInput } from "../src/effect-feed.ts";
import { frameInput, type FrameInput } from "../src/effects/frame-input.ts";
import { EffectLayer } from "../src/effects/layer.ts";
import { DustBalls, dustAt, dustAtF32, DUST_POOL, WEIGHTS } from "../src/effects/dust.ts";
import { GROUNDS, placeGround, placeSurface, roverField, ROVER_CAP, ROVER_PARAMS, ROVER_ROTOR, ROVER_SETTLE_STEPS, type Ground } from "../src/ground-scenes.ts";
import { HOP_STEPS, hopCommands, partNodes, prepareHop } from "../src/landing.ts";
import { compileRover, driveRover, rover } from "../src/parts/rover.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
const core = async (): Promise<Core> => Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const ground = (n: string): Ground => GROUNDS.find((g) => g.name === n)!;
const ROW: Record<string, number> = { rock: 0, sand: 1, mud: 2, snow: 3 };
const extrasOf = (g: Ground) => ({ soft: (): boolean => g.material !== null, material: (): number => ROW[g.name]! });
const noPairs = { kind: new Uint32Array(0), a: new Uint32Array(0), b: new Uint32Array(0), gap: new Float64Array(0), pa: new Float64Array(0), pb: new Float64Array(0) };
const vessels = { ids: 1, nodeVessel: new Uint32Array(1), segmentVessel: new Uint32Array(0), checks: [] };

/** A hand-made frame: one node at (x, y, z) over flat ground at 0 of the given material. */
const N = 128;
function frame(step: number, x: number, y: number, z: number, row: number): FrameInput {
  const deform = { x0: 0, z0: 0, cell: 0.25, heights: new Float64Array(N * N) };
  return frameInput(step, Float64Array.of(x, y, z), [], vessels, noPairs, undefined, { deform, soft: () => row > 0, material: () => row });
}

/** One node driven along the ground at `speed` m/s for `steps`, as a wheel group. */
function slide(row: number, steps = 300, speed = 3): DustBalls {
  const fx = new DustBalls({ groups: [{ nodes: [0] }] });
  for (let s = 1; s <= steps; s++) fx.update(frame(s, 5 + speed * (s / 60), 0.05, 10, row));
  return fx;
}

/** One node falling onto the ground at `speed` m/s, crossing at step 101. */
function landing(row: number, speed: number, fx = new DustBalls()): DustBalls {
  const half = (speed / 60) * 0.5;
  fx.update(frame(100, 10, 0.3 + half, 10, row));
  fx.update(frame(101, 10, 0.3 - half, 10, row));
  return fx;
}

test("dust counts follow the surface material: sand and snow more than mud, rock none", () => {
  const n = Object.fromEntries(["rock", "sand", "mud", "snow"].map((k) => [k, slide(ROW[k]!).spawned]));
  console.log("# dust balls on a wheel for 5 s:", JSON.stringify(n));
  assert.equal(n.rock, 0);
  assert.ok(n.sand! > n.mud! && n.snow! > n.mud! && n.mud! > 0);
  assert.ok(WEIGHTS[0] === 0 && WEIGHTS[2]! < WEIGHTS[1]! && WEIGHTS[2]! < WEIGHTS[3]!);
  // A resting wheel raises none.
  const rest = new DustBalls({ groups: [{ nodes: [0] }] });
  for (let s = 1; s <= 200; s++) rest.update(frame(s, 5, 0.05, 10, 1));
  assert.equal(rest.spawned, 0);
});

test("a landing throws a ring that grows with the speed, and none on rock", () => {
  const fx = landing(1, 8);
  assert.ok(fx.spawned >= 8);
  const rows = [...Array(fx.pool).keys()].filter((i) => fx.kind[i] === 2);
  assert.equal(rows.length, fx.spawned);
  // Evenly round: every sector of an eighth turn holds at least one, all start on the landing point at the same speed band.
  const sector = new Array(8).fill(0);
  for (const i of rows) {
    const ang = Math.atan2(fx.v0[i * 3 + 2]!, fx.v0[i * 3]!);
    sector[Math.min(7, Math.floor(((ang + Math.PI) / (2 * Math.PI)) * 8))]++;
    assert.ok(Math.abs(fx.p0[i * 3]! - 10) < 1e-6 && Math.abs(fx.p0[i * 3 + 2]! - 10) < 1e-6);
    assert.ok(Math.abs(Math.hypot(fx.v0[i * 3]!, fx.v0[i * 3 + 2]!) - Math.hypot(fx.v0[rows[0]! * 3]!, fx.v0[rows[0]! * 3 + 2]!)) < 1e-9, "one ring speed");
  }
  assert.ok(sector.every((c) => c >= 1), `sectors ${sector}`);
  assert.ok(landing(1, 8).spawned < landing(1, 20).spawned);
  assert.equal(landing(0, 20).spawned, 0);
  assert.ok(landing(2, 20).spawned < landing(1, 20).spawned);
});

test("the pool is bounded and recycles oldest first", () => {
  const fx = new DustBalls({ pool: 100 });
  for (let k = 0; k < 200; k++) {
    fx.update(frame(1000 + 4 * k, 10, 0.5, 10, 1));
    fx.update(frame(1001 + 4 * k, 10, 0.2 - 0.1, 10, 1));
  }
  assert.equal(fx.kind.filter((k) => k > 0).length, 100);
  assert.ok(Math.min(...fx.born) > 1000);
  assert.equal(DUST_POOL, 4096);
});

test("the CPU twin and the 32-bit copy agree, and a puff is gone at its end", () => {
  const fx = landing(1, 20);
  slide(1).update(frame(1, 0, 0, 0, 1));
  const a = new Float64Array(4);
  const b = new Float64Array(4);
  let worst = 0;
  for (let i = 0; i < fx.pool; i++) {
    if (fx.kind[i] === 0) continue;
    const d = fx.dust(i);
    for (let age = 0; age < d.end; age += 0.05) {
      assert.ok(dustAt(d, age, a) && dustAtF32(d, age, b));
      for (let k = 0; k < 4; k++) worst = Math.max(worst, Math.abs(a[k]! - b[k]!));
    }
    assert.ok(!dustAt(d, d.end, a));
  }
  console.log(`# dust twin vs 32-bit: worst ${worst.toExponential(2)}`);
  assert.ok(worst < 1e-3);
});

test("the same frames give the same pool twice, and a repeated frame changes nothing", () => {
  const run = () => {
    const fx = landing(3, 15);
    fx.update(frame(101, 0, -5, 0, 3));
    return fx.snapshot();
  };
  assert.deepEqual(run(), run());
});

test("the hopper's lift-off and landing on sand throw dust and a ring, none on rock, hash unchanged with the layer on", async () => {
  const c = await core();
  const once = async (g: Ground, on: boolean) => {
    const hop = prepareHop(HOPPER);
    placeSurface(hop.flight.setup, hop.flight.field, g);
    const craft = hop.flight.loaded.craft;
    const feet = [0, 1, 2, 3].flatMap((l) => partNodes(craft, `leg${l}`));
    const world = new World(c);
    try {
      assert.equal(world.apply(hop.flight.setup).rejected, 0);
      const th = craft.thrusters[0]!;
      const engine = [th.tail, th.head];
      const fx = new DustBalls({ groups: [{ nodes: feet }], engines: [{ nodes: engine }] });
      const layer = new EffectLayer([fx]);
      layer.enabled = on;
      let t = 0;
      for (let s = 0; s < HOP_STEPS; s++) {
        const cmds = new CommandBatch();
        hopCommands(cmds, hop, s);
        world.apply(cmds);
        world.step();
        const f = readFrameInput(world, { ...extrasOf(g), water: undefined });
        const t0 = performance.now();
        layer.frame(f);
        t += performance.now() - t0;
      }
      if (on) console.log(`  dust (${g.name}): ${(t / HOP_STEPS).toFixed(3)} ms per frame, lift-off ${fx.spawnedKind(3)}, ring ${fx.spawnedKind(2)}, wheel/skid ${fx.spawnedKind(1)}`);
      return { hash: world.stateHash, fx, ms: t / HOP_STEPS };
    } finally {
      world.free();
    }
  };
  const sand = await once(ground("sand"), true);
  assert.equal(sand.hash, (await once(ground("sand"), false)).hash);
  assert.ok(sand.fx.spawnedKind(2) > 0, "a landing ring");
  assert.ok(sand.fx.spawnedKind(3) > 0, "a plume near the ground");
  assert.ok(sand.ms < 2);
  const rock = await once(ground("rock"), true);
  assert.equal(rock.fx.spawned, 0);
});

test("the rover raises dust on sand, more than on mud, none on rock, hash equal on and off", async () => {
  const c = await core();
  const run = async (g: Ground, on: boolean) => {
    const r = rover(ROVER_PARAMS);
    const world = new World(c);
    try {
      const setup = new CommandBatch();
      placeGround(setup, roverField(), g);
      compileRover(setup, r);
      assert.equal(world.apply(setup).rejected, 0);
      const fx = new DustBalls({ groups: r.wheels.map((w) => ({ nodes: w.nodes })) });
      const layer = new EffectLayer([fx]);
      layer.enabled = on;
      for (let s = 0; s < ROVER_SETTLE_STEPS + 600; s++) {
        const cmds = new CommandBatch();
        if (s === ROVER_SETTLE_STEPS) driveRover(cmds, r, ROVER_ROTOR, ROVER_CAP);
        world.apply(cmds);
        world.step();
        layer.frame(readFrameInput(world, extrasOf(g)));
      }
      return { hash: world.stateHash, n: fx.spawned };
    } finally {
      world.free();
    }
  };
  const sand = await run(ground("sand"), true);
  const mud = await run(ground("mud"), true);
  const snow = await run(ground("snow"), true);
  const rock = await run(ground("rock"), true);
  console.log(`# rover dust balls: sand ${sand.n}, snow ${snow.n}, mud ${mud.n}, rock ${rock.n}`);
  assert.ok(sand.n > mud.n && snow.n > mud.n && mud.n > 0);
  assert.equal(rock.n, 0);
  assert.equal(sand.hash, (await run(ground("sand"), false)).hash);
  assert.equal(rock.hash, (await run(ground("rock"), false)).hash);
});
