/**
 * Plan 021, phase 21.5: the two-stage flight. The rocket lifts off and stages at a stated
 * altitude (one Stage press: the lower engine off, the decoupler fired, the upper engine lit). The
 * spent stage coasts up, falls, hits the ground and breaks; the upper stage climbs until its own
 * burnout. Run twice: the scene replays to one hash.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { FLIGHT_FEEDS, FLIGHT_TANKS, runTwoStageFlight, STAGE_ALTITUDE } from "../src/two-stage-flight.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);

test("the two-stage rocket stages at its stated altitude, the spent stage crashes and breaks, the upper stage climbs to burnout, and it replays to one hash", async () => {
  const core = await Core.load(readFileSync(WASM_PATH));
  const a = runTwoStageFlight(core);
  const b = runTwoStageFlight(core);
  const { samples, ...summary } = a;
  console.log(JSON.stringify(summary, (_, v) => (typeof v === "bigint" ? v.toString(16) : v)));

  // Staging: one press, once the decoupler is up at the stated altitude (it climbs under 2 m a step there).
  assert.ok(a.staged > 0, "it staged");
  assert.ok(a.stageAltitude >= STAGE_ALTITUDE && a.stageAltitude < STAGE_ALTITUDE + 2, `staged at ${a.stageAltitude} m`);
  assert.deepEqual(a.stagedEvents, [a.staged], "one staged event, on the press's step");
  assert.equal(a.flameout[0], -1, "the lower engine was cut with fuel left, not burnt out");

  // The spent stage: coasts up, falls, hits the ground fast, and breaks there and not before.
  assert.ok(a.lowerApex > STAGE_ALTITUDE + 100, `the spent stage coasted up to ${a.lowerApex} m`);
  assert.ok(a.impact > a.staged, "the spent stage hit the ground");
  assert.ok(a.impactSpeed > 50, `it hit at ${a.impactSpeed} m/s`);
  assert.ok(a.lowerBreaks > 0, "the spent stage broke");
  assert.ok(a.firstLowerBreak >= a.impact - 1, `its first break (step ${a.firstLowerBreak}) came with the impact (step ${a.impact})`);
  assert.ok(a.vessels >= 3, `the wreck is in pieces: ${a.vessels} vessels in all`);

  // The upper stage: whole, climbing every second until its own burnout, which comes when its fuel is spent.
  assert.equal(a.upperBreaks, 0, "nothing on the upper stage broke");
  const burn = Math.round((60 * FLIGHT_TANKS[1]!.fuel) / FLIGHT_FEEDS[1]!.flow);
  assert.ok(Math.abs(a.flameout[1] - (a.staged + burn)) <= 2, `upper flameout at step ${a.flameout[1]}, ${burn} steps of fuel after staging at ${a.staged}`);
  const climbing = samples.filter((s) => s.step <= a.flameout[1]);
  for (let i = 1; i < climbing.length; i++) assert.ok(climbing[i]!.upper > climbing[i - 1]!.upper, `the upper stage climbs through second ${i}`);
  assert.ok(a.burnoutAltitude > climbing.at(-1)!.upper, `burnout at ${a.burnoutAltitude} m`);
  assert.ok(a.burnoutTilt < 0.05, `the upper stage flies straight: ${a.burnoutTilt} rad off vertical at burnout`);

  // Replay.
  assert.equal(b.hash, a.hash, "the flight replays to one hash");
  assert.deepEqual({ ...b, samples: b.samples.length }, { ...a, samples: a.samples.length });
});
