/**
 * Purpose: plan 009, phase 9.0, the visual-only wall as a tripwire. Every committed recording is
 * replayed with the layer off and with a stub effect on, and both must end on the recorded hash and
 * pass every checkpoint. The stub also reads the frame input on every step, so a read that moved
 * the core would show as a changed hash.
 * Value: a hash that differs here is a stop-and-log, never a fix. It also checks the stub's own
 * fold is the same on a second run (effect state is a function of the recording).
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

test("there are committed recordings to guard", () => {
  assert.ok(NAMES.length >= 9, `found ${NAMES.join(", ")}`);
});

test("every committed recording ends on its hash with the layer off and with a stub effect on", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const cp = new Checkpoints(NAMES.length, "recordings");
  for (const name of NAMES) {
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
    const again = replayWithLayer(core, name, true);
    assert.equal(again.stub.digest, on.stub.digest, `${name}: the stub's fold is the same twice`);
    assert.deepEqual(again.stub.pool, on.stub.pool, `${name}: the stub's pool is the same twice`);
    cp.next(name);
  }
});

test("a layer that is off does no work and counts no frame", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const off = replayWithLayer(core, NAMES[0]!, false);
  assert.equal(off.stub.frames, 0);
  assert.equal(off.layer.frames, 0);
});
