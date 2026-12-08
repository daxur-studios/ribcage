import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_IMPACT, EVENT_SPLASH, IMPACT_GROUND } from "../src/core.ts";

// Plan 024, phase 24.1: the impact and splash tables read through WebAssembly. core/tests/
// game_hooks.rs checks the numbers natively; this checks the bindings read the same rows.
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);

test("a dropped node gives ground impacts whose rows match their events", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const h = core.hostNew();
  const b = new CommandBatch();
  b.setTerrain(2, 2, -100, -100, 200, 0.5);
  b.addNode(0, 1.5, 0, 0.5, 0.1);
  assert.equal(core.applyCommands(h, b).rejected, 0);
  let rows = 0;
  for (let s = 0; s < 240; s++) {
    core.step(h);
    const events = core.events(h).filter((e) => e.kind === EVENT_IMPACT);
    const impacts = core.impacts(h);
    assert.equal(events.length, impacts.length);
    events.forEach((e, k) => {
      assert.equal(e.index, k);
      assert.equal(e.value, impacts[k].impulse);
      assert.equal(impacts[k].vesselB, IMPACT_GROUND);
      assert.equal(impacts[k].nodeA, 0);
      assert.ok(impacts[k].speed >= 1 && Math.abs(impacts[k].y) < 0.2);
    });
    rows += impacts.length;
    assert.equal(core.eventOverflow(h), 0);
  }
  assert.ok(rows >= 1 && rows <= 3, `the landing gave ${rows} impacts`);
});

test("a dropped float splashes in, and a high floor silences it", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const run = (floor: number) => {
    const h = core.hostNew();
    const b = new CommandBatch();
    b.setWater(0);
    b.addNode(0, 3, 0, 0.01, 0.1);
    assert.equal(core.applyCommands(h, b).rejected, 0);
    core.setEventFloors(h, -1, -1, floor);
    let entering = 0;
    for (let s = 0; s < 120; s++) {
      core.step(h);
      const events = core.events(h).filter((e) => e.kind === EVENT_SPLASH);
      const splashes = core.splashes(h);
      assert.equal(events.length, splashes.length);
      for (const [k, sp] of splashes.entries()) {
        assert.equal(events[k].value, sp.speed);
        if (sp.entering) entering++;
      }
    }
    return { entering, hash: core.stateHash(h) };
  };
  const loud = run(1);
  const quiet = run(1e9);
  assert.ok(loud.entering >= 1, "the node splashed in");
  assert.equal(quiet.entering, 0);
  assert.equal(loud.hash, quiet.hash, "the floor is not state");
});
