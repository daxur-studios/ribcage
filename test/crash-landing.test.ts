/**
 * Plan 017, phase 17.3: the two crash scenes of the runway plane over a long flat field. A gear-up
 * belly landing (the gear folds on the final, the plane flares on its lowest point and slides to a
 * stop, nothing breaks) and a hard landing (a steep glide with no flare: the main gear's carbon fuse
 * bracket breaks, the leg leaves as its own vessel, and the plane still comes to a stop). The
 * committed recordings `test/fixtures/plane-belly-landing.rcrd` and `plane-hard-landing.rcrd` are what this
 * build flies (`scripts/crash-recordings.mjs` writes them), and each replays to its hash.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { EVENT_BREAK } from "../src/core.ts";
import { decodeRecording, replayRecording } from "../src/recording.ts";
import { BELLY_LANDING, crashField, HARD_LANDING, recordFlight, type FlightPhase, type FlightPlan } from "../src/runway-flight.ts";
import { runwayFlight } from "../src/takeoff.ts";
import { World } from "../src/world.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (n: string): Buffer => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
/** The pilot phases reported as progress milestones. */
const MILESTONES: FlightPhase[] = ["climb", "final", "flare", "rollout", "stopped"];

async function fly(plan: FlightPlan) {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const plane = fixture("plane.craft.json").toString("utf8");
  const cp = new Checkpoints(MILESTONES.length + 1, "phases");
  let seen = 0;
  const f = recordFlight(core, plane, plan, 9000, (s, pilot) => {
    heartbeat(s / 60);
    for (; seen < MILESTONES.length && pilot.phaseSteps[MILESTONES[seen]!] !== undefined; seen++) cp.next(MILESTONES[seen]!);
  }, crashField());
  return { core, plane, cp, f };
}

function checkRecording(core: Core, cp: Checkpoints, f: Awaited<ReturnType<typeof fly>>["f"], name: string): void {
  const rec = decodeRecording(new Uint8Array(fixture(name)));
  assert.equal(f.recording.finalHash, rec.finalHash, "this build flies the committed recording");
  cp.next("recorded");
  const replay = replayRecording(() => new World(core), rec);
  assert.ok(replay.ok, "the recording replays");
  assert.equal(replay.hash, rec.finalHash);
}

test("a gear-up belly landing slides to a stop with nothing broken", async () => {
  const { core, cp, f } = await fly(BELLY_LANDING);
  const m = f.pilot.marks;
  console.log(`belly landing: gear folded step ${m.retractStep}; touchdown step ${m.touchdownStep} at ${m.touchdownSpeed.toFixed(1)} m/s, sink ${m.touchdownSink.toFixed(2)} m/s, z ${m.touchdownZ.toFixed(0)}; stopped step ${m.stopStep} after ${m.stoppingDistance.toFixed(1)} m; breaks ${f.badEvents} (first step ${f.firstBadStep}); vessels ${f.vessels}; hash ${f.recording.finalHash.toString(16)}`);
  assert.ok(m.retractStep > 0 && m.retractStep < m.touchdownStep, "the gear is folded before the touchdown");
  assert.ok(m.touchdownSink >= 1 && m.touchdownSink <= 3, `belly sink rate (${m.touchdownSink.toFixed(2)} m/s)`);
  assert.ok(m.touchdownSpeed > 30, `touchdown speed (${m.touchdownSpeed.toFixed(1)} m/s)`);
  assert.ok(f.pilot.done && m.stopStep > m.touchdownStep, "the plane stops");
  assert.equal(f.vessels, 1, "the craft stays in one piece");
  assert.equal(f.badEvents, 0, "no break, yield or broken joint");
  checkRecording(core, cp, f, "plane-belly-landing.rcrd");
});

test("a hard landing breaks the main gear's fuse bracket off the fuselage and the plane still stops", async () => {
  const { core, plane, cp, f } = await fly(HARD_LANDING);
  const m = f.pilot.marks;
  const craft = runwayFlight(plane, crashField()).flight.craft;
  const owner = (n: number): string => craft.tree.find((t) => t.nodeOf.includes(n))!.id;
  const first = f.badList[0]!;
  const pair = first.kind === EVENT_BREAK ? [owner(craft.beams[first.index]!.a), owner(craft.beams[first.index]!.b)] : [];
  console.log(`hard landing: touchdown step ${m.touchdownStep} at ${m.touchdownSpeed.toFixed(1)} m/s, sink ${m.touchdownSink.toFixed(2)} m/s; first break step ${first.step} (${pair.join("-")}); ${f.badEvents} bad events; vessels ${f.vessels}; stopped step ${m.stopStep} after ${m.stoppingDistance.toFixed(1)} m; hash ${f.recording.finalHash.toString(16)}`);
  assert.ok(m.touchdownSink >= 5, `hard sink rate (${m.touchdownSink.toFixed(2)} m/s)`);
  assert.equal(first.kind, EVENT_BREAK, "the first bad event is a break");
  assert.ok(pair.includes("gABracket") && pair.includes("fuselage"), `the break is the gear bracket off the fuselage (${pair.join("-")})`);
  assert.ok(f.vessels >= 2, "the leg leaves as its own vessel");
  assert.ok(f.pilot.done && m.stopStep > m.touchdownStep && m.stoppingDistance < 400, `the plane stops (${m.stoppingDistance.toFixed(1)} m)`);
  checkRecording(core, cp, f, "plane-hard-landing.rcrd");
});
