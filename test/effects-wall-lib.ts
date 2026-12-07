/**
 * Purpose: plan 009, phase 9.0, the visual-only wall as a tripwire, shared by the four
 * `effects-wall*.test.ts` files (Plan 027 phase 23.4). Every committed recording is replayed with the
 * layer off and with a stub effect on, and both must end on the recorded hash and pass every
 * checkpoint. The stub also reads the frame input on every step, so a read that moved the core
 * would show as a changed hash. The stub's fold is compared on a second run for every 8th recording.
 * Value: a hash that differs here is a stop-and-log, never a fix. Node runs files side by side but the
 * tests inside one file one after another, so the recordings are dealt over four files.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { readFrameInput } from "../src/effect-feed.ts";
import { EffectLayer, StubEffect } from "../src/effects/index.ts";
import { decodeRecording, Player, replayRecording } from "../src/recording.ts";
import { World } from "../src/world.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const FIXTURES = new URL("./fixtures/", import.meta.url);
const NAMES = readdirSync(FIXTURES).filter((f) => f.endsWith(".rcrd")).sort();
export const SHARDS = 4;
/** Every committed recording, dealt, longest in steps first, to the lightest shard so the four files finish together. */
function shardOf(shard: number): string[] {
  const load = new Array<number>(SHARDS).fill(0);
  const out: string[][] = Array.from({ length: SHARDS }, () => []);
  const sized = NAMES.map((n) => [n, decodeRecording(new Uint8Array(readFileSync(new URL(n, FIXTURES)))).steps] as const).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const [n, size] of sized) {
    const k = load.indexOf(Math.min(...load));
    load[k] += size;
    out[k]!.push(n);
  }
  return out[shard]!.sort();
}
/** The stub's own determinism (same fold twice) is checked on every 8th recording by name, not on all. */
const TWICE = new Set(NAMES.filter((_, i) => i % 8 === 0));

/** Replays with the layer fed after every step; returns the player's verdict, the hash and the stub. */
function replayWithLayer(core: Core, name: string, on: boolean) {
  const rec = decodeRecording(new Uint8Array(readFileSync(new URL(name, FIXTURES))));
  const world = new World(core);
  try {
    const stub = new StubEffect();
    const layer = new EffectLayer([stub]);
    layer.enabled = on;
    const player = new Player(world, rec);
    player.start();
    while (!player.done) {
      player.advance();
      // The page's side of the wall reads the world every frame, with the layer on or off.
      if (on) layer.frame(readFrameInput(world));
      heartbeat();
    }
    return { rec, hash: world.stateHash, mismatch: player.mismatch, rejected: player.rejected, stub, layer };
  } finally {
    world.free();
  }
}

/** Registers the wall tests for one shard of the recordings. */
export function wallTests(shard: number) {
  const mine = shardOf(shard);
  test(`shard ${shard + 1} of ${SHARDS}: every committed recording ends on its hash with the layer off and with a stub effect on`, async () => {
    const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
    const cp = new Checkpoints(mine.length, "recordings");
    for (const name of mine) {
      heartbeat();
      const off = replayRecording(() => new World(core), decodeRecording(new Uint8Array(readFileSync(new URL(name, FIXTURES)))));
      assert.equal(off.ok, true, `${name} layer off: ${JSON.stringify(off.mismatch)}`);
      const on = replayWithLayer(core, name, true);
      assert.equal(on.mismatch, null, `${name} layer on differs at ${JSON.stringify(on.mismatch)}`);
      assert.equal(on.rejected, 0, `${name}: records refused with the layer on`);
      assert.equal(on.hash, on.rec.finalHash, `${name} layer on`);
      assert.equal(on.hash, off.hash, `${name}: layer on and off end on different hashes`);
      assert.equal(on.stub.frames, on.rec.steps, `${name}: the stub saw every step`);
      assert.equal(on.layer.frames, on.rec.steps);
      if (TWICE.has(name)) {
        const again = replayWithLayer(core, name, true);
        assert.equal(again.stub.digest, on.stub.digest, `${name}: the stub's fold is the same twice`);
        assert.deepEqual(again.stub.pool, on.stub.pool, `${name}: the stub's pool is the same twice`);
      }
      cp.next(name);
    }
  });
}

export function wallGuards() {
  test("there are committed recordings to guard", () => {
    assert.ok(NAMES.length >= 9, `found ${NAMES.join(", ")}`);
    assert.deepEqual(Array.from({ length: SHARDS }, (_, k) => shardOf(k)).flat().sort(), NAMES, "the shards cover every recording once");
  });

  test("a layer that is off does no work and counts no frame", async () => {
    const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
    const off = replayWithLayer(core, NAMES[0]!, false);
    assert.equal(off.stub.frames, 0);
    assert.equal(off.layer.frames, 0);
  });
}
