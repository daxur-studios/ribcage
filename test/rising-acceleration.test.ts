/**
 * Plan 021, phase 21.2: rising acceleration. The tall rocket, fuelled (five tanks feeding its
 * engine), burns 2 s on its clamp and then flies free with the air off. At five times in the free
 * burn the vessel's centre of mass speeds up as thrust over its current mass minus gravity says,
 * within 0.5%, and the acceleration rises as the tanks drain.
 *
 * The measured acceleration is the change of the vessel's centre-of-mass velocity (momentum over
 * mass, as the core reads it) over half a second; the prediction is the mean, over the same steps,
 * of the thrust along the engine's line over that step's mass, plus gravity.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { BURN_SECONDS, PAD_STEPS, runRocketBurn, type BurnSample } from "../src/tall-rocket.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const ROCKET = readFileSync(new URL("./fixtures/tall-rocket.craft.json", import.meta.url), "utf8");

/** The plan's tolerance: measured against predicted acceleration, relative. */
const TOLERANCE = 0.005;
/** The five checks, seconds after the clamp lets go, each over half a second (30 steps). */
const TIMES = [1, 3, 5, 7, 9];
const WINDOW = 30;

function window(samples: BurnSample[], k: number) {
  const a = samples[k]!;
  const b = samples[k + WINDOW]!;
  const dt = WINDOW / 60;
  const measured = [0, 1, 2].map((i) => (b.vel[i]! - a.vel[i]!) / dt);
  const predicted = [0, 0, 0];
  for (let j = k + 1; j <= k + WINDOW; j++) for (let i = 0; i < 3; i++) predicted[i]! += samples[j]!.predicted[i]! / WINDOW;
  const err = Math.hypot(...measured.map((m, i) => m - predicted[i]!)) / Math.hypot(...predicted);
  return { measured, predicted, err, mass: b.mass };
}

test("the tall rocket's acceleration rises as thrust over its current mass minus gravity", async () => {
  const core = await Core.load(readFileSync(WASM_PATH));
  const run = runRocketBurn(core, ROCKET);
  const flow = run.fuel.fuel / BURN_SECONDS;
  // On the clamp the vessel (its pinned ring aside) loses the pad burn's fuel.
  const padLoss = run.padMass[0] - run.padMass[1];
  assert.ok(Math.abs(padLoss - flow * (PAD_STEPS - 1) / 60) < 1e-6 * run.padMass[0], `pad burn took ${padLoss} kg`);
  assert.equal(run.breaks, 0, "no beam broke");
  assert.equal(run.vessels, 1, "the rocket stays one vessel");
  assert.ok(run.flameout > 0, "the engine flamed out");
  const rows = TIMES.map((t) => ({ t, ...window(run.samples, 60 * t) }));
  for (const r of rows) {
    console.log(`t+${r.t}s mass ${r.mass.toFixed(1)} kg, up ${r.measured[1]!.toFixed(4)} m/s^2 against ${r.predicted[1]!.toFixed(4)}, off ${(100 * r.err).toFixed(3)}%`);
  }
  for (const r of rows) assert.ok(r.err < TOLERANCE, `t+${r.t} s: ${(100 * r.err).toFixed(3)}% off`);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i]!.measured[1]! > rows[i - 1]!.measured[1]!, `acceleration did not rise between t+${rows[i - 1]!.t} and t+${rows[i]!.t} s`);
});
