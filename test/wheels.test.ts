import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { World } from "../src/world.ts";

// Plan 014, phase 14.3. The three-cart scene of core/tests/wheel.rs, from the bytes it writes
// (test/fixtures/wheel-carts.cmds): three four-wheeled carts on flat rock, wheel contact on every
// wheel, one at 10 m/s, one at 4 m/s on a softer tyre, one braking. Natively it gives this hash on
// 1, 2 and 8 threads and every task order; here (WebAssembly, one thread) it must give the same.
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const SCENE = new URL("./fixtures/wheel-carts.cmds", import.meta.url);
const SCENE_STEPS = 300;
const WHEEL_CARTS_HASH = 0x2705bd9478aca8a0n;

test("the three wheeled carts give the native hash in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  const scene = CommandBatch.fromBytes(new Uint8Array(readFileSync(SCENE)));
  assert.equal(world.apply(scene).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < SCENE_STEPS; s++) world.step();
  assert.equal(world.stateHash, WHEEL_CARTS_HASH);
});
