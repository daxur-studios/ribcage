/**
 * Plan 017, phase 17.2: the runway plane's whole flight, standstill to standstill: take-off, a
 * circuit, a glide path, a flare, a touchdown on the runway and a braked rollout to a stop, with
 * no break or yield (G4). The gear stays down for the whole circuit: with the gear cycle the
 * circuit is not yet stable (ER 017, 17.2). The committed recording `test/fixtures/flight.rcrd` is
 * what this build flies (`scripts/flight-recording.mjs` writes it), and it replays to its hash.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { decodeRecording, replayRecording } from "../src/recording.ts";
import { RUNWAY_LENGTH } from "../src/runway.ts";
import { FLIGHT, recordFlight, type FlightPhase } from "../src/runway-flight.ts";
import { World } from "../src/world.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (n: string): Buffer => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
/** The phases reported as progress milestones. */
const MILESTONES: FlightPhase[] = ["climb", "turn1", "turn2", "final", "rollout", "stopped"];

test("the runway plane flies a circuit, lands on the runway and brakes to a stop with nothing broken", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const cp = new Checkpoints(MILESTONES.length + 1, "phases");
  let seen = 0;
  const f = recordFlight(core, fixture("plane.craft.json").toString("utf8"), FLIGHT, 20000, (s, pilot) => {
    heartbeat(s / 60);
    for (; seen < MILESTONES.length && pilot.phaseSteps[MILESTONES[seen]!] !== undefined; seen++) cp.next(MILESTONES[seen]!);
  });
  const m = f.pilot.marks;
  console.log(`lift-off step ${m.liftoffStep} after ${m.rollLength.toFixed(1)} m; touchdown step ${m.touchdownStep} at z ${m.touchdownZ.toFixed(1)} x ${m.touchdownX.toFixed(1)}, sink ${m.touchdownSink.toFixed(2)} m/s, ${m.touchdownSpeed.toFixed(1)} m/s; stroke ${f.touchdownStroke.toFixed(3)} m (${f.restStroke.toFixed(3)} at rest); stopped step ${m.stopStep} after ${m.stoppingDistance.toFixed(1)} m at z ${m.stopZ.toFixed(1)} x ${m.stopX.toFixed(1)}; ${f.maxSubsteps} substeps at most; hash ${f.recording.finalHash.toString(16)}`);
  assert.ok(m.liftoffStep > 0 && m.rollLength < RUNWAY_LENGTH, `lifts off inside ${RUNWAY_LENGTH} m`);
  assert.ok(f.pilot.done && m.stopStep > m.touchdownStep && m.touchdownStep > m.liftoffStep, "lands and stops");
  // Wheels down on the runway (its threshold is at z 0; a short undershoot of the centre of mass is allowed).
  assert.ok(m.touchdownZ > -20 && m.touchdownZ < RUNWAY_LENGTH / 2, `touches down on the runway (z ${m.touchdownZ.toFixed(1)})`);
  assert.ok(m.touchdownSink > 0 && m.touchdownSink <= 1.2, `touchdown sink inside the gear's clean limit (${m.touchdownSink.toFixed(2)} m/s)`);
  assert.ok(f.touchdownStroke > 0 && f.touchdownStroke < 0.3, `stroke inside the shock's travel (${f.touchdownStroke.toFixed(3)} m)`);
  assert.ok(m.stopZ < RUNWAY_LENGTH && Math.abs(m.stopX) < 20, `stops on the runway (z ${m.stopZ.toFixed(1)}, x ${m.stopX.toFixed(1)})`);
  assert.equal(f.badEvents, 0, "no break, yield or broken joint");
  assert.ok(f.maxSubsteps <= 24, "inside the substep budget");
  const rec = decodeRecording(new Uint8Array(fixture("flight.rcrd")));
  assert.equal(f.recording.finalHash, rec.finalHash, "this build flies the committed recording");
  cp.next("recorded");
  const replay = replayRecording(() => new World(core), rec);
  assert.ok(replay.ok, "the recording replays");
  assert.equal(replay.hash, rec.finalHash);
});
