import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { World } from "../src/world.ts";

// Plan 020, phase 20.1. The falling-planet scene of core/tests/planet.rs (`fall_scene`): natively
// it gives this hash on 1, 2 and 8 threads; the WebAssembly build must give the same.
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const FALL_SCENE_HASH = 0xd4e773403c89bf40n;
const FALL_SCENE_STEPS = 600;

const DIRS: readonly (readonly [number, number])[] = [
  [1, 0], [0.6, 0.8], [0, 1], [-0.8, 0.6], [-1, 0], [-0.6, -0.8],
  [0, -1], [0.8, -0.6], [0.28, 0.96], [-0.96, 0.28], [-0.28, -0.96], [0.96, -0.28],
];

function fallScene(): CommandBatch {
  const b = new CommandBatch();
  b.setPlanet({ centre: [0, -100, 0], radius: 100, g0: 9.81 });
  for (let k = 0; k < 12; k++) {
    const h = 120 + 10 * k;
    const [c, s] = DIRS[k];
    b.addNode(h * c, -100 + h * s, 0.1 * k, 1, 0.1);
  }
  b.addNode(-1, 20, 0, 0.5, 0.1);
  b.addNode(1, 20.5, 0, 0.5, 0.1);
  b.addBeam(12, 13, { rest: Math.sqrt(4.25), compliance: 1e-6, damping: 5, yieldStrain: 5, breakStrain: 10 });
  return b;
}

test("the falling-planet scene gives the native hash in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  assert.equal(world.apply(fallScene()).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < FALL_SCENE_STEPS; s++) world.step();
  assert.equal(world.stateHash, FALL_SCENE_HASH);
});

test("a bad planet is rejected", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  const b = new CommandBatch();
  b.setPlanet({ centre: [0, 0, 0], radius: 0, g0: 9.81 });
  b.setPlanet({ centre: [0, 0, 0], radius: 100, g0: -1 });
  b.setPlanet({ centre: [0, -100, 0], radius: 100, g0: 9.81 });
  b.setPlanet(null);
  assert.equal(world.apply(b).rejected, 2);
});
