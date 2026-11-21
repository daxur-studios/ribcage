import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { scenarioFor } from "../src/craft-page.ts";
import { MUD } from "../src/surface.ts";
import { ROVER_DRIVE_STEPS, ROVER_REST_STEPS, ROVER_SETTLE_STEPS, runRover } from "../src/ground-scenes.ts";
import { atSurface, RECORDED_BREACH_STEP, RECORDED_STEPS, recordRaft, SEA } from "../src/water-scenes.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
const RAFT = readFileSync(new URL("./fixtures/raft.craft.json", import.meta.url), "utf8");

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

/** Steps a page scenario exactly as the page does: its setup, then its script before each step. */
function stepScenario(core: Core, scenario: ReturnType<typeof scenarioFor>, steps: number): { world: World; hash: bigint } {
  const world = new World(core);
  assert.equal(world.apply(scenario.flight.setup).rejected, 0);
  for (let s = 0; s < steps; s++) {
    const batch = new CommandBatch();
    scenario.script?.(batch, s);
    world.apply(batch);
    world.step();
  }
  return { world, hash: world.stateHash };
}

test("the page's rover-on-mud scene ends on the hash runRover ends on", async () => {
  const core = await loadCore();
  const scenario = scenarioFor("mud", HOPPER, { ground: { name: "mud", material: MUD } });
  assert.equal(scenario.ground?.name, "mud");
  const { world, hash } = stepScenario(core, scenario, ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS + ROVER_REST_STEPS);
  const grid = world.deformGrid();
  world.free();
  assert.ok(grid, "the mud scene has a deform grid for the page to draw");
  assert.equal(grid.heights.length, 128 * 128);
  assert.equal(hash, runRover(core, { name: "mud", material: MUD }).hash);
});

test("the page's raft scene, breached at the recorded step, ends on the recorded hash", async () => {
  const core = await loadCore();
  const scenario = scenarioFor("raft", HOPPER, { raftText: atSurface(core, RAFT, SEA), breachAt: RECORDED_BREACH_STEP });
  assert.ok(scenario.sea && scenario.breach);
  const { world, hash } = stepScenario(core, scenario, RECORDED_STEPS);
  const flooded = [0, 1, 2, 3, 4].map((i) => world.compartmentFlooded(i));
  world.free();
  assert.equal(hash, recordRaft(core, RAFT).finalHash);
  assert.ok(flooded[3]! > 0.9, `the holed tank floods (${flooded.join(", ")})`);
});

test("the breach button's command is the recorded one: pressing it at the recorded step gives the same hash", async () => {
  const core = await loadCore();
  const scenario = scenarioFor("raft", HOPPER, { raftText: atSurface(core, RAFT, SEA) });
  const world = new World(core);
  world.apply(scenario.flight.setup);
  for (let s = 0; s < RECORDED_STEPS; s++) {
    const batch = new CommandBatch();
    if (s === RECORDED_BREACH_STEP) scenario.breach!(batch);
    world.apply(batch);
    world.step();
  }
  const hash = world.stateHash;
  world.free();
  assert.equal(hash, recordRaft(core, RAFT).finalHash);
});
