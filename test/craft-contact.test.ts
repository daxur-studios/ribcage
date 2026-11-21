import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";

// Plan 008, phase 8.5. core/tests/craft_contact.rs builds this scene from the same commands (two
// spheres meeting off-centre in one test-joined island, the contact settings sent) and pins the
// hash after 60 steps natively; WebAssembly must give the same.
const CONTACT_HASH = 0xa6d51ed7e2c98dc7n;
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);

test("the craft contact scene gives the native hash in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const h = core.hostNew();
  core.setTestJoin(h, true);
  const b = new CommandBatch();
  b.addNode(0, 5, 0, 1, 0.3);
  b.addNode(1.2, 5.3, 0.1, 0.4, 0.25);
  b.setCollide("nodes", 0, [true, true]);
  b.setContact(0.3, 1.5);
  b.addForce(0, 180, 0, 0);
  b.addForce(1, -150, 0, 0);
  assert.equal(core.applyCommands(h, b).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < 60; s++) core.step(h);
  assert.equal(core.stateHash(h), CONTACT_HASH);
});

test("the contact settings command checks its numbers", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const h = core.hostNew();
  const b = new CommandBatch();
  b.setContact(-0.1, 2);
  b.setContact(0.5, 0);
  b.setContact(Number.NaN, 2);
  b.setContact(0, 2);
  assert.equal(core.applyCommands(h, b).rejected, 3);
});
