import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { roverFixture } from "../src/ground-scenes.ts";
import { hopperScene, HOPPER_STEPS, HOPPERS_HASH, JOIN_BACK, JOIN_HASH, JOIN_SETTLE, JOIN_STEPS, joinScene } from "../src/thread-scenes.ts";
import { World } from "../src/world.ts";

// Plan 008, phase 8.1. The 16-hopper scene of core/tests/threads.rs, built from the same bytes
// (src/thread-scenes.ts): natively it gives this hash on 1, 2 and 8 threads and with the island
// tasks reversed and permuted; here (WebAssembly, one thread) it must give the same.
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const RIGID_FIXTURE = new URL("./fixtures/hard-landing-rigid.rcrd", import.meta.url);

test("the 16-hopper scene gives the native hash for every thread count in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  const scene = CommandBatch.fromBytes(hopperScene(new Uint8Array(readFileSync(RIGID_FIXTURE))));
  assert.equal(world.apply(scene).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < HOPPER_STEPS; s++) world.step();
  assert.equal(world.stateHash, HOPPERS_HASH);
});

// Phase 8.2. core/tests/threads.rs drives two copies of the milestone 7 rover through one patch of
// mud from this file; it must stay the rover the ground scenes build.
test("the rover fixture is the ground scenes' rover", () => {
  const file = readFileSync(new URL("./fixtures/rover.cmds", import.meta.url));
  assert.deepEqual(Buffer.from(roverFixture()), file, "run node scripts/rover-fixture.mjs");
});

// Phase 8.6. The join-and-separate scene of core/tests/threads.rs: four rovers on flat rock, every
// node and beam flagged for craft contact, driven into each other in pairs from step 120 and backed
// apart from step 360. Natively it gives this hash on 1, 2 and 8 threads and every task order.
test("rovers that join and separate give the native hash in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  const { setup, go, back } = joinScene();
  assert.equal(world.apply(CommandBatch.fromBytes(setup)).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < JOIN_STEPS; s++) {
    if (s === JOIN_SETTLE) assert.equal(world.apply(CommandBatch.fromBytes(go)).rejected, 0);
    if (s === JOIN_BACK) assert.equal(world.apply(CommandBatch.fromBytes(back)).rejected, 0);
    world.step();
  }
  assert.equal(world.stateHash, JOIN_HASH);
});
