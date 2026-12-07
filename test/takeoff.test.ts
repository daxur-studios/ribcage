/**
 * Plan 017, phase 17.1: the runway plane takes off from rest inside the runway, climbs, folds its
 * gear and climbs on, with no break or yield (G2 and the retract half of G3). The committed
 * recording `test/fixtures/takeoff.rcrd` is what this build flies (`scripts/takeoff-recording.mjs`
 * writes it), and it replays to its hash.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { decodeRecording, replayRecording } from "../src/recording.ts";
import { RUNWAY_LENGTH } from "../src/runway.ts";
import { recordTakeoff, TAKEOFF } from "../src/takeoff.ts";
import { World } from "../src/world.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (n: string): Buffer => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));

test("the runway plane lifts off inside the runway, folds its gear and climbs with nothing broken", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const cp = new Checkpoints(4, "phases");
  let phase = 0;
  const f = recordTakeoff(core, fixture("plane.craft.json").toString("utf8"), TAKEOFF, 4000, (s, pilot) => {
    heartbeat(s / 60);
    const now = pilot.done ? 3 : pilot.retractStep >= 0 ? 2 : pilot.liftoffStep >= 0 ? 1 : 0;
    for (; phase < now; phase++) cp.next(["lift-off", "retract", "climb height"][phase]!);
  });
  const p = f.pilot;
  console.log(`stance ${f.stanceDegrees.toFixed(2)} deg; lift-off step ${p.liftoffStep} after ${p.rollLength.toFixed(1)} m at ${p.liftoffSpeed.toFixed(1)} m/s; retract step ${p.retractStep}; end step ${f.steps} at ${f.endHeight.toFixed(1)} m, ${f.endSpeed.toFixed(1)} m/s, climbing ${f.endClimb.toFixed(1)} deg; fold clearance ${f.foldClearance.toFixed(3)} m; pitch shift in the swing ${f.retractPitchShift.toFixed(2)} deg; ${f.maxSubsteps} substeps at most; hash ${f.recording.finalHash.toString(16)}`);
  assert.ok(p.liftoffStep > 0 && p.rollLength < RUNWAY_LENGTH, `lifts off inside ${RUNWAY_LENGTH} m (rolled ${p.rollLength.toFixed(1)} m)`);
  assert.ok(p.retractStep > p.liftoffStep, "the gear retracts after lift-off");
  assert.ok(p.done && f.endHeight >= TAKEOFF.climbHeight, `climbs to ${TAKEOFF.climbHeight} m`);
  assert.ok(f.endClimb > 5, "still climbing at the end");
  assert.equal(f.badEvents, 0, "no break, yield or broken joint");
  assert.ok(f.foldClearance > 0, "the folded gear clears the fuselage");
  assert.ok(f.maxSubsteps <= 24, "inside the substep budget");
  const rec = decodeRecording(new Uint8Array(fixture("takeoff.rcrd")));
  assert.equal(f.recording.finalHash, rec.finalHash, "this build flies the committed recording");
  cp.next("recorded");
  const replay = replayRecording(() => new World(core), rec);
  assert.ok(replay.ok, "the recording replays");
  assert.equal(replay.hash, rec.finalHash);
});
