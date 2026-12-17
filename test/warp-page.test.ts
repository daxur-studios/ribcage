/**
 * Plan 029, 29.2: warp on the craft page. The pieces of the page's warp (the step cap from measured
 * cost, the default policy, the pace and the status line) are checked as numbers; the cap is then
 * measured on the rover, the plane and the rocket in vacuum through the simulation host with the
 * page's catch-up at "Max", each run ending on the hash of the 1x run; and the page itself is loaded
 * in a headless browser at Max to see the policy and the CPU limit said on its status line.
 * Slow (about two minutes): reports progress through `test/progress.ts`, runs through the queue.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { scenarioFor } from "../src/craft-page.ts";
import { HOP_STEPS } from "../src/landing.ts";
import {
  askedRate,
  capFromCost,
  catchUp,
  CostWindow,
  defaultWarpPolicy,
  MAX_CAP,
  MIN_CAP,
  POLICY_CAP,
  POLICY_Q,
  START_CAP,
  stepsInBudget,
  warpLine,
  warpPace,
} from "../src/physics-warp.ts";
import { ListPlayer } from "../src/recording.ts";
import { SimHost, type FrameResult } from "../src/sim-host.ts";
import { warpCostScene, type WarpCostInputs, type WarpCostScene, type WarpSceneId } from "../src/warp-cost-scenes.ts";
import { World } from "../src/world.ts";
import { browserPath, pageDom } from "./browser-page.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_URL = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const text = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const INPUTS: WarpCostInputs = {
  rocket: text("tall-rocket.craft.json"),
  hopper: text("hopper.craft.json"),
  planeCircuit: fixture("plane-circuit.rcrd"),
  parked: new Uint8Array(gunzipSync(fixture("planet-parked.rcrd.gz"))),
};
const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const skip = browserPath === undefined || !existsSync(join(DIST, "web", "craft.html")) ? "no browser or no built page (pnpm build:web)" : false;
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, "0")}`;

test("the cap follows the measured cost: the 29.1 table's browser column gives its steps per frame", () => {
  // ms per step in WebAssembly in the browser, from the table in ER 029.
  assert.equal(capFromCost(0.727), 16, "rover");
  assert.equal(capFromCost(1.978), 6, "plane");
  assert.equal(capFromCost(2.866), 4, "rocket in air");
  assert.equal(capFromCost(0.286), 41, "rocket in vacuum");
  assert.equal(capFromCost(0.908), 13, "six parked craft");
  assert.equal(capFromCost(4.306), MIN_CAP, "the large craft fits 2");
  assert.equal(capFromCost(12.626), MIN_CAP, "the giant craft fits none: it still runs 2 a frame");
  assert.equal(capFromCost(0), MAX_CAP, "a step too quick to time");
  assert.equal(capFromCost(0.0001), MAX_CAP);
  assert.equal(stepsInBudget(0.727), 16);
});

test("the cost window sets the cap each second from the steps timed in it, and holds it when none were", () => {
  const w = new CostWindow();
  assert.equal(w.cap, START_CAP, "before any step is timed");
  assert.equal(w.close(), START_CAP, "an empty window changes nothing");
  w.add(14.5, 20);
  w.add(14.6, 20);
  assert.equal(w.close(), 16, "29 ms for 40 steps is 0.73 ms a step");
  assert.equal(w.cap, 16);
  w.add(40, 10);
  assert.equal(w.close(), 3, "a slower scene lowers it");
  assert.equal(w.close(), 3, "and it stays while no steps run");
});

test("the default policy: 4x touching, 4x above the pressure, 4x when falling soon, none otherwise", () => {
  const free = { touching: false, q: 0, altitude: 500, descent: -50 };
  assert.equal(defaultWarpPolicy(free), Infinity, "climbing in vacuum");
  assert.equal(defaultWarpPolicy({ ...free, touching: true }), POLICY_CAP, "touching the ground or water");
  assert.equal(defaultWarpPolicy({ ...free, q: POLICY_Q }), Infinity, "at the pressure, not above it");
  assert.equal(defaultWarpPolicy({ ...free, q: POLICY_Q + 1 }), POLICY_CAP, "above the dynamic pressure");
  assert.equal(defaultWarpPolicy({ ...free, altitude: 400, descent: 30 }), Infinity, "13 s from the ground");
  assert.equal(defaultWarpPolicy({ ...free, altitude: 400, descent: 50 }), POLICY_CAP, "8 s from the ground");
  assert.equal(defaultWarpPolicy({ ...free, altitude: 0.01, descent: 0 }), Infinity, "level and not touching");
});

test("pace: the policy caps it, slow motion at touchdown wins over warp, and nothing is said at 1x", () => {
  assert.deepEqual(warpPace(16, 1, 4), { rate: 4, limit: "policy", policyMax: 4 });
  assert.deepEqual(warpPace(2, 1, 4), { rate: 2, limit: "none", policyMax: 4 });
  assert.deepEqual(warpPace(Infinity, 1, Infinity), { rate: Infinity, limit: "none", policyMax: Infinity });
  assert.deepEqual(warpPace(100, 0.1, 4), { rate: 0.1, limit: "slow-mo", policyMax: 4 });
  assert.equal(warpPace(0.5, 0.1, Infinity).rate, 0.05, "a rate under 1x is slowed as before");
  assert.equal(askedRate("max"), Infinity);
  assert.equal(askedRate("0.25"), 0.25);
  const none = warpPace(1, 1, Infinity);
  assert.equal(warpLine(1, none, 60, false, 8), "");
  assert.equal(warpLine(16, warpPace(16, 1, 4), 240, true, 8), "warp 16× asked, 4× real · limited by policy to 4×");
  assert.equal(warpLine(Infinity, warpPace(Infinity, 1, Infinity), 480, true, 8), "warp Max asked, 8× real · limited by CPU (8 steps a frame)");
  assert.equal(warpLine(8, warpPace(8, 1, Infinity), 480, false, 8), "warp 8× asked, 8× real");
  assert.match(warpLine(100, warpPace(100, 0.1, Infinity), 6, false, 8), /limited by slow motion at touchdown/);
});

/** Measured ceilings of the 29.1 table's browser column; the cap measured here must land near them. */
const CEILING: Partial<Record<WarpSceneId, number>> = { rover: 16, plane: 6, "rocket-vacuum": 41 };
const progress = new Checkpoints(3, "scenes");

/** Runs `scene` to its end: one step a frame, or at Max with the cap measured from the frames themselves. */
async function run(host: SimHost, scene: WarpCostScene, measured: boolean): Promise<{ final: bigint; hashes: bigint[]; cap: number; calls: number[] }> {
  await host.call("reset", []);
  await host.call("apply", [scene.setup]);
  const player = scene.tape ? new ListPlayer(scene.tape) : null;
  const every = 60;
  const tapeEvery = scene.tape?.interval ?? every;
  const win = new CostWindow();
  const hashes: bigint[] = [];
  const calls: number[] = [];
  let final = 0n;
  let steps = 0;
  let frames = 0;
  while (steps < scene.steps) {
    // "Max" asks for infinity: the catch-up takes the whole cap.
    const n = Math.min(catchUp(0, measured ? Infinity : 1, measured ? win.cap : 1, false).n, scene.steps - steps);
    const lists = player ? player.next(n) : Array.from({ length: n }, (_, i) => scene.list(steps + i));
    const t0 = performance.now();
    const r = (await host.call("frame", [{ lists, start: steps, every, events: true }])) as FrameResult;
    const ms = performance.now() - t0;
    if (player) {
      const at = Array.from({ length: n }, (_, i) => steps + i + 1).filter((k) => k % every === 0);
      player.accept(n, r.hashes.filter((_, j) => at[j]! % tapeEvery === 0), r.hash);
    }
    win.add(ms, n);
    // The page closes the window each second (about 80 frames of 12 ms); here every 10 frames.
    if (++frames % 10 === 0) win.close();
    hashes.push(...r.hashes);
    final = r.hash;
    steps += n;
    calls.push(ms);
    heartbeat(steps / 60);
  }
  return { final, hashes, cap: win.cap, calls };
}

for (const id of ["rover", "plane", "rocket-vacuum"] as const) {
  test(`${id}: Max with the cap measured from the step cost ends on the hash of 1x, near its measured ceiling`, async () => {
    const scene = warpCostScene(id, INPUTS);
    const host = new SimHost(await Core.load(new Uint8Array(readFileSync(WASM_URL))));
    const ref = await run(host, scene, false);
    const max = await run(host, scene, true);
    await host.call("reset", []);
    assert.equal(max.final, ref.final, `${id}: final hash`);
    assert.deepEqual(max.hashes, ref.hashes, `${id}: checkpoint hashes`);
    const ceiling = CEILING[id]!;
    // The latter half of the run: the window has had time to settle on the scene's cost.
    const late = max.calls.slice(Math.floor(max.calls.length / 2)).sort((a, b) => a - b);
    const median = late[Math.floor(late.length / 2)]!;
    console.log(`  ${id}: cap ${max.cap} (ceiling ${ceiling}), median frame call ${median.toFixed(1)} ms in ${max.calls.length} frames`);
    assert.ok(max.cap >= Math.ceil(ceiling / 2) && max.cap <= ceiling * 4, `${id}: cap ${max.cap} is not near the measured ceiling ${ceiling}`);
    assert.ok(median <= 16.7, `${id}: a frame call took ${median.toFixed(1)} ms, over the 16.7 ms frame`);
    progress.next(id);
  });
}

/** The hash Node gets from the scripted hop run for `steps` steps. */
async function nodeHash(steps: number): Promise<string> {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_URL)));
  const sc = scenarioFor("hop", text("hopper.craft.json"), { sleeping: true });
  const world = new World(core);
  world.apply(sc.flight.setup);
  sc.bind?.(world);
  for (let s = 0; s < steps; s++) {
    const b = new CommandBatch();
    sc.script!(b, s);
    if (b.count > 0) world.apply(b);
    world.step();
  }
  const hash = world.stateHash;
  world.free();
  return hex(hash);
}

const statusOf = (dom: string): string => (/id="status"[^>]*>([\s\S]*?)<\/div>/.exec(dom)?.[1] ?? "").replace(/<[^>]*>/g, "");

test("the page at Max runs the hop frame by frame to Node's hash, and the menu has the new rates", { skip, timeout: 300_000 }, async () => {
  const q = `scene=hop&pace=max&steps=${HOP_STEPS}&stopat=${HOP_STEPS}&sleep=1`;
  const dom = await pageDom(q, { until: `/paused · hop · step ${HOP_STEPS} /.test(document.querySelector('#status').textContent)`, timeoutMs: 240_000 });
  assert.equal(/hash (0x[0-9a-f]{16})/.exec(dom)?.[1], await nodeHash(HOP_STEPS));
  for (const v of ["max", "100", "50", "16", "8", "4"]) assert.match(dom, new RegExp(`<option value="${v}"`), `the rate menu has ${v}`);
});

test("the page on the rover at Max says the default policy limits it to 4x; with the policy off, it says CPU", { skip, timeout: 300_000 }, async () => {
  const on = statusOf(await pageDom("scene=rover&pace=max&slow=0", { until: `/limited by policy to 4×/.test(document.querySelector('#status').textContent)`, timeoutMs: 120_000 }));
  assert.match(on, /warp Max asked, [\d.]+× real · limited by policy to 4×/);
  const off = statusOf(await pageDom("scene=rover&pace=max&slow=0&policy=off", { until: `/limited by CPU \\(\\d+ steps a frame\\)/.test(document.querySelector('#status').textContent)`, timeoutMs: 120_000 }));
  assert.doesNotMatch(off, /limited by policy/);
  const cap = Number(/limited by CPU \((\d+) steps a frame\)/.exec(off)?.[1]);
  assert.ok(cap >= MIN_CAP && cap < MAX_CAP, `the cap is measured: ${cap}`);
});
