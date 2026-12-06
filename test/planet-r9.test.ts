import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Core } from "../src/core.ts";
import { Checkpoints } from "./progress.ts";
import { decodeRecording, replayRecording } from "../src/recording.ts";
import { World } from "../src/world.ts";

// Plan 020, phase 20.7, R9 in WebAssembly: the planet scenes' saved command streams (written by
// the native tests with RC_TAPE_DIR set, see core/tests/support/tape.rs) replay to their native
// hashes. The tapes are regenerable and stay local, so with none present the test skips;
// scripts/run-20-7-checks.sh writes them first.
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const DIR = process.env.RC_TAPE_DIR ?? "artifacts/planet-r9";

const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith(".rcrd")).sort() : [];

test("every saved planet tape replays to its native hash in WebAssembly", { skip: files.length === 0 ? `no tapes in ${DIR}` : false }, async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const failed: string[] = [];
  const cp = new Checkpoints(files.length, "tapes");
  for (const f of files) {
    const rec = decodeRecording(new Uint8Array(readFileSync(join(DIR, f))));
    const t0 = performance.now();
    const r = replayRecording(() => new World(core), rec);
    const ok = r.ok && r.hash === rec.finalHash;
    console.log(`R9 wasm ${f}: ${r.steps} steps, ${r.hash.toString(16).padStart(16, "0")} ${ok ? "ok" : "DIFFERS"} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    if (!ok) failed.push(f);
    cp.next(f);
  }
  assert.deepEqual(failed, []);
});
