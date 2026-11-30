/**
 * Plan 014, phase 14.6: the suspended wheel unit (knuckle on a steering hinge, carrier on a spring
 * and damper, wheel on a hub hinge). A rover built on four units steers round a stated circle.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { GROUNDS, ROCK_GROUND, ROVER_PARAMS, placeGround, roverField, runRover, type Ground } from "../src/ground-scenes.ts";
import { sendAction } from "../src/parts/actions.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { loadCraft, saveCraft } from "../src/parts/craft-file.ts";
import { unitRoverCraftFile, type UnitRoverParams } from "../src/parts/unit.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

export const UNIT_ROVER: UnitRoverParams = {
  rover: ROVER_PARAMS,
  sag: 0.08,
  shock: 0.3,
  stroke: 0.22,
  dampingRatio: 0.5,
  designRadius: 8,
  throttleCap: 150,
  brakeCap: 400,
  steerCap: 3000,
  steerRate: 1.5,
};

interface Lap {
  /** Chassis centre path (x, z) per step after the settle. */
  path: [number, number][];
  /** Fitted circle: centre and radius. */
  cx: number;
  cz: number;
  radius: number;
  settledY: number;
  ms: number;
}

/** Least-squares circle through points (Kasa fit). */
function fitCircle(pts: [number, number][]): { cx: number; cz: number; r: number } {
  let sx = 0, sz = 0, sxx = 0, szz = 0, sxz = 0, sxr = 0, szr = 0;
  const n = pts.length;
  for (const [x, z] of pts) {
    sx += x; sz += z; sxx += x * x; szz += z * z; sxz += x * z;
    const r2 = x * x + z * z;
    sxr += x * r2; szr += z * r2;
  }
  const sr = pts.reduce((a, [x, z]) => a + x * x + z * z, 0);
  // Solve [sxx sxz sx; sxz szz sz; sx sz n] [A B C] = [sxr szr sr]
  const m = [[sxx, sxz, sx, sxr], [sxz, szz, sz, szr], [sx, sz, n, sr]];
  for (let i = 0; i < 3; i++) {
    let p = i;
    for (let j = i + 1; j < 3; j++) if (Math.abs(m[j]![i]!) > Math.abs(m[p]![i]!)) p = j;
    [m[i], m[p]] = [m[p]!, m[i]!];
    for (let j = 0; j < 3; j++) {
      if (j === i) continue;
      const f = m[j]![i]! / m[i]![i]!;
      for (let k = i; k < 4; k++) m[j]![k]! -= f * m[i]![k]!;
    }
  }
  const A = m[0]![3]! / m[0]![0]!, B = m[1]![3]! / m[1]![1]!, C = m[2]![3]! / m[2]![2]!;
  const cx = A / 2, cz = B / 2;
  return { cx, cz, r: Math.sqrt(C + cx * cx + cz * cz) };
}

export function circleRun(core: Core, ground: Ground, steer: number, speed = 2, steps = 1500, params = UNIT_ROVER): Lap {
  const field = roverField();
  const loaded = loadCraft(saveCraft(unitRoverCraftFile(params)));
  const craft = loaded.craft;
  const world = new World(core);
  const setup = new CommandBatch();
  placeGround(setup, field, ground);
  compileCraft(setup, craft, { rigid: true, structDamp: 0, breakGroups: false, wheelContact: true });
  assert.equal(world.apply(setup).rejected, 0);
  const chassis = craft.tree.find((t) => t.id === "chassis")!;
  const corners = chassis.nodeOf.slice(0, 4);
  const settle = 240;
  const path: [number, number][] = [];
  let settledY = 0;
  const t0 = performance.now();
  for (let s = 0; s < settle + steps; s++) {
    const b = new CommandBatch();
    if (s === settle) {
      sendAction(b, craft, "steer", steer);
      sendAction(b, craft, "throttle", speed);
    }
    world.apply(b);
    world.step();
    const p = world.positions();
    let cx = 0, cz = 0, cy = 0;
    for (const i of corners) { cx += p[3 * i]!; cy += p[3 * i + 1]!; cz += p[3 * i + 2]!; }
    if (s === settle - 1) settledY = cy / 4;
    if (s >= settle + 300) path.push([cx / 4, cz / 4]);
  }
  const ms = (performance.now() - t0) / (settle + steps);
  world.free();
  const f = fitCircle(path);
  return { path, cx: f.cx, cz: f.cz, radius: f.r, settledY, ms };
}

const SAND = GROUNDS.find((g) => g.name === "sand")!;
const designRadius = (): number => Math.sqrt(UNIT_ROVER.designRadius ** 2 + (ROVER_PARAMS.length / 2) ** 2);

test("the unit rover steers round its design circle on rock", async () => {
  const lap = circleRun(await loadCore(), ROCK_GROUND, 1);
  const want = designRadius();
  console.log(`unit rover, rock circle: ${lap.radius.toFixed(3)} m against ${want.toFixed(3)} m (${((100 * Math.abs(lap.radius - want)) / want).toFixed(2)} %), ${lap.ms.toFixed(2)} ms per step`);
  assert.ok(Math.abs(lap.radius - want) / want < 0.05, `radius ${lap.radius} vs ${want}`);
});

test("the unit rover steers round its design circle on sand", async () => {
  const lap = circleRun(await loadCore(), SAND, 1);
  const want = designRadius();
  console.log(`unit rover, sand circle: ${lap.radius.toFixed(3)} m against ${want.toFixed(3)} m (${((100 * Math.abs(lap.radius - want)) / want).toFixed(2)} %)`);
  assert.ok(Math.abs(lap.radius - want) / want < 0.05, `radius ${lap.radius} vs ${want}`);
});

test("the unit rover drives straight over sand and its brake stops it", async () => {
  const core = await loadCore();
  const craft = loadCraft(saveCraft(unitRoverCraftFile(UNIT_ROVER))).craft;
  const world = new World(core);
  const setup = new CommandBatch();
  placeGround(setup, roverField(), SAND);
  compileCraft(setup, craft, { rigid: true, structDamp: 0, breakGroups: false, wheelContact: true });
  assert.equal(world.apply(setup).rejected, 0);
  const corners = craft.tree.find((t) => t.id === "chassis")!.nodeOf.slice(0, 4);
  const centre = (): [number, number, number] => {
    const p = world.positions();
    let x = 0, y = 0, z = 0;
    for (const i of corners) { x += p[3 * i]!; y += p[3 * i + 1]!; z += p[3 * i + 2]!; }
    return [x / 4, y / 4, z / 4];
  };
  const aim = new CommandBatch();
  sendAction(aim, craft, "steer", 0);
  world.apply(aim);
  for (let s = 0; s < 240; s++) world.step();
  const start = centre();
  const go = new CommandBatch();
  sendAction(go, craft, "cruise", 2);
  world.apply(go);
  for (let s = 0; s < 600; s++) world.step();
  const cruise = centre();
  const speed = Math.hypot(cruise[0] - start[0], cruise[2] - start[2]) / 10;
  const sideways = Math.abs(cruise[2] - start[2]);
  const stop = new CommandBatch();
  sendAction(stop, craft, "brake", 1);
  world.apply(stop);
  for (let s = 0; s < 120; s++) world.step();
  const braked = centre();
  for (let s = 0; s < 60; s++) world.step();
  const after = centre();
  const left = Math.hypot(after[0] - braked[0], after[2] - braked[2]);
  console.log(`unit rover, sand: ${speed.toFixed(3)} m/s over 10 s (asked 2 rad/s, 0.8 m/s), ${sideways.toFixed(3)} m sideways; after the brake it creeps ${left.toFixed(3)} m in 1 s (cruise was 0.8 m/s)`);
  assert.ok(Math.abs(speed - 0.8) < 0.15, `speed ${speed}`);
  assert.ok(sideways < 0.3, `drifted ${sideways} m sideways`);
  assert.ok(left < 0.1, `still rolling ${left} m in 1 s`);
  world.free();
});

test("J8 budget: the unit rover costs under 4 times the plain rover per step (the 1.5 target is open, phase 14.9)", async () => {
  const core = await loadCore();
  const plain = Math.min(runRover(core, ROCK_GROUND, undefined, { file: true }).ms, runRover(core, ROCK_GROUND, undefined, { file: true }).ms);
  const unit = Math.min(circleRun(core, ROCK_GROUND, 0, 2, 1000).ms, circleRun(core, ROCK_GROUND, 0, 2, 1000).ms);
  console.log(`J8: plain rover ${plain.toFixed(3)} ms per step, unit rover ${unit.toFixed(3)} ms per step, ratio ${(unit / plain).toFixed(2)}`);
  // The plan asks for under 1.5. Twelve joints (hinge, slider, hub per corner) against four cost about
  // three times as much, nearly all in the joint passes (ER 014, phase 14.6); this holds the measured ceiling.
  // Even one joint pass leaves it near 1.9 times (ER 014, 2026-11-30), so 1.5 waits for one joint per corner (14.9).
  assert.ok(unit < 4 * plain, `${unit} ms against ${plain} ms`);
});
