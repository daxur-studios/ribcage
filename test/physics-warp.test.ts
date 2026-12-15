/**
 * Plan 029, 29.1: physics warp runs more 1/60 s steps per frame, never longer ones, so a run at N
 * steps per frame must give the hash of the run at 1x. Each cost-sweep scene is driven
 * through the craft page's catch-up (`catchUp`: the `owed` debt and the steps-per-frame cap, with
 * frames skipped while a call is pending) into the simulation host's `frame` call, the call the
 * page's worker answers. Scripted scenes build each step's list as the page's `commandLists` does;
 * taped ones go through the page's player (`ListPlayer.next` / `accept`).
 * Slow (about two minutes): reports progress through `test/progress.ts`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { Core } from "../src/core.ts";
import { catchUp, FRAME_BUDGET_MS, stepsInBudget } from "../src/physics-warp.ts";
import { ListPlayer } from "../src/recording.ts";
import { SimHost, type FrameResult } from "../src/sim-host.ts";
import { WARP_SCENES, warpCostScene, type WarpCostInputs, type WarpCostScene } from "../src/warp-cost-scenes.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM = new Uint8Array(readFileSync(new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url)));
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const text = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const INPUTS: WarpCostInputs = {
  rocket: text("tall-rocket.craft.json"),
  hopper: text("hopper.craft.json"),
  planeCircuit: fixture("plane-circuit.rcrd"),
  parked: new Uint8Array(gunzipSync(fixture("planet-parked.rcrd.gz"))),
};

/** The craft page's cap on steps per frame today (`MAX_STEPS_PER_FRAME` in `web/craft3d.ts`). */
const PAGE_CAP = 8;

/** A way of driving the page's clock: a warp rate, a cap, each frame's length, and frames that find a call still pending. */
interface Drive {
  name: string;
  rate: number;
  max: number;
  dt(frame: number): number;
  pending?(frame: number): boolean;
}

/** A frame of 8 to 34 ms, the same sequence every run. */
const jitter = (frame: number): number => 0.008 + (0.026 * ((Math.imul(frame + 1, 2654435761) >>> 0) % 1000)) / 1000;

const DRIVES: Drive[] = [
  { name: "1x", rate: 1, max: PAGE_CAP, dt: () => 1 / 60 },
  { name: "4x", rate: 4, max: PAGE_CAP, dt: () => 1 / 60 },
  { name: "16x, capped at 8", rate: 16, max: PAGE_CAP, dt: () => 1 / 60 },
  { name: "100x, cap 100", rate: 100, max: 100, dt: () => 1 / 60 },
  { name: "8x, jittered frames, every 5th pending", rate: 8, max: PAGE_CAP, dt: jitter, pending: (f) => f % 5 === 4 },
];

interface Run {
  drive: Drive;
  steps: number;
  /** Steps of each frame call. */
  sizes: number[];
  capped: number;
  hashes: bigint[];
  final: bigint;
  rejected: number;
  mismatch: unknown;
}

/** One run of `scene` on a fresh world, the frames timed by `d` as the page times them. */
async function drive(host: SimHost, scene: WarpCostScene, d: Drive): Promise<Run> {
  await host.call("reset", []);
  const setup = (await host.call("apply", [scene.setup])) as { rejected: number };
  const player = scene.tape ? new ListPlayer(scene.tape) : null;
  // Hashes every 60 steps for the comparison; the player checks those at its tape's own interval
  // (the parked tape's is longer than the tape, so it has none).
  const every = 60;
  const tapeEvery = scene.tape?.interval ?? every;
  if (tapeEvery % every !== 0 && tapeEvery <= scene.steps) throw new Error(`${scene.id}: the tape's checkpoint interval ${tapeEvery} is not a multiple of ${every}`);
  const run: Run = { drive: d, steps: 0, sizes: [], capped: 0, hashes: [], final: 0n, rejected: setup.rejected, mismatch: null };
  let owed = 0;
  for (let frame = 0; run.steps < scene.steps; frame++) {
    const pending = d.pending?.(frame) ?? false;
    const due = catchUp(owed, d.dt(frame) * d.rate * 1 * 60, d.max, pending);
    owed = due.owed;
    if (pending) continue;
    if (due.capped) run.capped++;
    // The page's clamp to the end of a run (`run.until`, `stopAt`, a tape's `total`).
    const n = Math.min(due.n, scene.steps - run.steps);
    if (n === 0) continue;
    const lists = player ? player.next(n) : Array.from({ length: n }, (_, i) => scene.list(run.steps + i));
    const r = (await host.call("frame", [{ lists, start: run.steps, every, events: true }])) as FrameResult;
    if (player) {
      const at = Array.from({ length: n }, (_, i) => run.steps + i + 1).filter((k) => k % every === 0);
      player.accept(n, r.hashes.filter((_, j) => at[j]! % tapeEvery === 0), r.hash);
    }
    run.hashes.push(...r.hashes);
    run.rejected += r.rejected;
    run.final = r.hash;
    run.steps += n;
    run.sizes.push(n);
    heartbeat(run.steps / 60);
  }
  run.mismatch = player?.mismatch ?? null;
  return run;
}

test("the catch-up takes the steps due, holds the debt while pending, and drops it when capped", () => {
  assert.deepEqual(catchUp(0.5, 1, 8, false), { n: 1, owed: 0.5, capped: false });
  assert.deepEqual(catchUp(0.5, 20, 8, true), { n: 0, owed: 8, capped: false });
  assert.deepEqual(catchUp(3, 20, 8, false), { n: 8, owed: 0, capped: true });
  assert.equal(stepsInBudget(1.5), 8);
  assert.equal(stepsInBudget(0.1), 120);
  assert.equal(stepsInBudget(FRAME_BUDGET_MS * 2), 0);
});

const progress = new Checkpoints(WARP_SCENES.length * DRIVES.length, "runs");

for (const id of WARP_SCENES) {
  test(`${id}: N steps per frame through the page's catch-up hash as 1x`, async () => {
    const scene = warpCostScene(id, INPUTS);
    const host = new SimHost(await Core.load(WASM));
    const runs: Run[] = [];
    const t0 = performance.now();
    for (const d of DRIVES) {
      runs.push(await drive(host, scene, d));
      progress.next(`${id} ${d.name}`);
    }
    await host.call("reset", []);
    const ref = runs[0]!;
    console.log(`  ${id}: ${scene.steps} steps x ${DRIVES.length} drives in ${((performance.now() - t0) / 1000).toFixed(1)} s; frames ${runs.map((r) => r.sizes.length).join(" / ")}; hash ${ref.final.toString(16)}`);
    assert.ok(ref.sizes.every((n) => n === 1), "the 1x run takes one step a frame");
    assert.ok(ref.hashes.length > 0, "checkpoint hashes were taken");
    for (const r of runs) {
      const what = `${id} at ${r.drive.name}`;
      assert.equal(r.steps, scene.steps, `${what}: steps`);
      assert.equal(r.mismatch, null, `${what}: the tape's own checkpoints`);
      assert.equal(r.rejected, ref.rejected, `${what}: refused commands`);
      assert.deepEqual(r.hashes, ref.hashes, `${what}: checkpoint hashes differ from 1x`);
      assert.equal(r.final, ref.final, `${what}: final hash differs from 1x`);
      assert.ok(Math.max(...r.sizes) <= r.drive.max, `${what}: a frame ran more than the cap`);
    }
    // The runs did warp: whole frames of 4, of the cap 8, of 100, and frames of many sizes.
    const most = (r: Run): number => Math.max(...r.sizes);
    assert.equal(most(runs[1]!), 4);
    assert.equal(runs[1]!.capped, 0);
    assert.equal(most(runs[2]!), PAGE_CAP);
    assert.ok(runs[2]!.capped > 0);
    assert.equal(most(runs[3]!), Math.min(100, scene.steps));
    assert.ok(new Set(runs[4]!.sizes).size > 2, "jittered frames ran different step counts");
    assert.ok(runs[4]!.capped > 0, "jittered frames reached the cap");
  });
}
