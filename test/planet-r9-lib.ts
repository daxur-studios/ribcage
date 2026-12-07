/**
 * Purpose: Plan 020, phase 20.7, R9 in WebAssembly, shared by the four `planet-r9*.test.ts` files
 * (Plan 027 phase 23.4). Every saved planet tape (written by the native tests with RC_TAPE_DIR set,
 * see core/tests/support/tape.rs) replays to its native hash. The tapes are regenerable and stay
 * local, so with none present the tests skip; scripts/run-20-7-checks.sh writes them first.
 * Value: node runs the tests inside one file one after another, so the tapes are dealt over four
 * files, longest in steps first to the lightest shard, and the files run side by side.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Core } from "../src/core.ts";
import { decodeRecording, replayRecording } from "../src/recording.ts";
import { World } from "../src/world.ts";
import { Checkpoints } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const DIR = process.env.RC_TAPE_DIR ?? "artifacts/planet-r9";
const FILES = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith(".rcrd")).sort() : [];
const SKIP = FILES.length === 0 ? `no tapes in ${DIR}` : false;
export const SHARDS = 4;

/** The tapes of one shard: dealt, longest in steps first, to the lightest shard. */
function shardOf(shard: number): string[] {
  const load = new Array<number>(SHARDS).fill(0);
  const out: string[][] = Array.from({ length: SHARDS }, () => []);
  const sized = FILES.map((f) => [f, decodeRecording(new Uint8Array(readFileSync(join(DIR, f)))).steps] as const).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const [f, steps] of sized) {
    const k = load.indexOf(Math.min(...load));
    load[k] += steps;
    out[k]!.push(f);
  }
  return out[shard]!.sort();
}

/** Registers the replay test for one shard of the tapes. */
export function tapeTests(shard: number) {
  const mine = SKIP ? [] : shardOf(shard);
  test(`shard ${shard + 1} of ${SHARDS}: every saved planet tape replays to its native hash in WebAssembly`, { skip: SKIP }, async () => {
    const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
    const failed: string[] = [];
    const cp = new Checkpoints(mine.length, "tapes");
    for (const f of mine) {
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
}

export function tapeGuards() {
  test("the planet tape shards cover every tape exactly once", { skip: SKIP }, () => {
    assert.deepEqual(Array.from({ length: SHARDS }, (_, k) => shardOf(k)).flat().sort(), FILES);
  });
}
