/**
 * Plan 023, phase 23.8: the control-part scenes' recordings are what this build makes, and replay in
 * WebAssembly with no controller to the same hash. One hash on 1, 2 and 8 threads in any task order
 * is `core/tests/control_scenes.rs`, which replays the same fixtures natively.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CONTROL_RECORDINGS } from "../src/control-recordings.ts";
import { Core } from "../src/core.ts";
import { decodeRecording, encodeRecording, replayRecording } from "../src/recording.ts";
import { World } from "../src/world.ts";
import { Checkpoints } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const text = (n: string): string => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const bytes = (n: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));

test("the control scenes' fixtures are what this build records, and replay in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const fixtures = { hopper: text("hopper.craft.json"), plane: text("plane.craft.json"), tall: text("tall-rocket.craft.json") };
  const progress = new Checkpoints(CONTROL_RECORDINGS.length, "scenes");
  for (const r of CONTROL_RECORDINGS) {
    progress.next(r.file);
    const fixture = bytes(r.file);
    const rec = r.record(core, fixtures);
    assert.deepEqual(encodeRecording(rec), fixture, `${r.file} is what this build records (run scripts/control-recordings.mjs after a change)`);
    assert.ok(fixture.length < 250_000, `${r.file}: ${fixture.length} bytes`);
    const replay = replayRecording(() => new World(core), decodeRecording(fixture));
    assert.ok(replay.ok, `${r.file} replays`);
    assert.equal(replay.hash, rec.finalHash);
  }
});
