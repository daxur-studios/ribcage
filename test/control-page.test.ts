/**
 * Purpose: Plan 023, phase 23.9. The craft page's seven control scenes run, in Node, through the
 * page's own loop (the scene's script, one command list a step, the world bound) and end on the
 * final hashes of the 23.8 fixtures, cut to the same length (RCS turn and grid fins re-recorded after
 * 23.9 with the host's own atan2 and acos, `src/det-math.ts`, so Chrome ends on them too). A press of each scene's buttons runs
 * without error and changes the run.
 * Value: what the page shows is what the tests checked, with the same controllers sending the same
 * commands.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CHUTE_LANDING, CHUTE_TORN } from "../src/chute-scene.ts";
import { CommandBatch } from "../src/commands.ts";
import { chute, CONTROL_KINDS, controlScenario, gridFin, type ControlKind } from "../src/control-page.ts";
import { Core } from "../src/core.ts";
import { scenarioFor, type Scenario } from "../src/craft-page.ts";
import { World } from "../src/world.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const text = (n: string): string => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const TEXTS = { hopperText: text("hopper.craft.json"), planeText: text("plane.craft.json"), rocketText: text("tall-rocket.craft.json") };

/** Runs a scene `steps` steps as the page does, pressing `press[1]` before step `press[0]` (if given). */
function runPage(core: Core, s: Scenario, steps: number, press?: [number, string]): bigint {
  const w = new World(core);
  try {
    const applied = w.apply(s.flight.setup);
    assert.equal(applied.rejected, 0, `${s.kind}: setup records refused`);
    s.bind?.(w);
    for (let k = 0; k < steps; k++) {
      const b = new CommandBatch();
      s.script?.(b, k);
      if (press && k === press[0]) s.mech!.press(b, press[1], k);
      w.apply(b);
      w.step();
      if (k % 120 === 119) heartbeat((k + 1) / 60);
    }
    assert.ok(s.line?.() !== undefined);
    return w.stateHash;
  } finally {
    w.free();
  }
}

const hex = (h: bigint) => h.toString(16).padStart(16, "0");

/** Each scene as its fixture cut it, its step count, its fixture's final hash and one button to press. */
const RUNS: readonly { kind: ControlKind; make: (core: Core) => Scenario; steps: number; hash: string; press: [number, string] }[] = [
  { kind: "gimbalhold", make: (c) => controlScenario("gimbalhold", c, TEXTS), steps: 360, hash: "6403a366b11efcd1", press: [120, "gimbal"] },
  { kind: "rcsturn", make: (c) => controlScenario("rcsturn", c, TEXTS), steps: 360, hash: "197a5bb4aeb838e7", press: [60, "right"] },
  { kind: "chuteland", make: (c) => chute(c, "chuteland", TEXTS.hopperText, { ...CHUTE_LANDING, height: 60, steps: 960 }), steps: 221, hash: "450fe7322f9c8c9c", press: [30, "stage0"] },
  { kind: "chutetorn", make: (c) => chute(c, "chutetorn", TEXTS.hopperText, CHUTE_TORN), steps: 721, hash: "8618610b37cf074f", press: [240, "stage0"] },
  { kind: "airbrake", make: (c) => controlScenario("airbrake", c, TEXTS), steps: 240, hash: "c6209e8dd8c23904", press: [30, "open"] },
  { kind: "surfaces", make: (c) => controlScenario("surfaces", c, TEXTS), steps: 600, hash: "3019a0ab92e2207c", press: [60, "flapdown"] },
  { kind: "gridfin", make: (c) => gridFin(c, TEXTS.hopperText, { height: 200 }), steps: 240, hash: "32c77ef3c3c1c6f9", press: [60, "up"] },
];

test("the control scenes run through the page's loop to their fixtures' hashes, and their buttons work", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  assert.deepEqual(RUNS.map((r) => r.kind).sort(), [...CONTROL_KINDS].sort());
  const cp = new Checkpoints(RUNS.length, "scenes");
  for (const r of RUNS) {
    cp.next(r.kind);
    // The page builds the scene through `scenarioFor`; it needs the core.
    assert.equal(scenarioFor(r.kind, "", { ...TEXTS, core }).kind, r.kind);
    const plain = hex(runPage(core, r.make(core), r.steps));
    const pressed = hex(runPage(core, r.make(core), r.steps, r.press));
    console.log(`23.9 ${r.kind}: page ${plain} (fixture ${r.hash}), with ${r.press[1]} at step ${r.press[0]}: ${pressed}`);
    assert.equal(plain, r.hash, `${r.kind} lands on its fixture's hash`);
    assert.notEqual(pressed, plain, `${r.kind}: pressing ${r.press[1]} changes the run`);
  }
});
