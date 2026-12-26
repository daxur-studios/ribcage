/**
 * Plan 012, phase 12.0: the package entry is enough for a host. Everything here is imported from
 * `src/index.ts` only: a Node script (this test) loads the wasm, builds the reference plane from its
 * craft file, and replays the plane circuit recording to the recorded hash (5999 steps, final hash
 * 0x1470922cd8285d73). The same scene is stepped from an installed tarball in 12.1.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as ribcage from "../src/index.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

test("the entry exports what a host needs", () => {
  for (const name of [
    "Core", "World", "CommandBatch", "Recorder", "Player", "decodeRecording", "replayRecording",
    "RegionalAir", "planetAir", "giantWind", "stormEyes", "stormTimeline",
    "MATERIALS", "wing", "tank", "pressureTank", "PressureHull", "PressureFeed", "truss", "pod", "engine", "leg", "wheel", "rover", "assemble",
    "AssemblyError", "loadCraft", "compileCraft", "parseCraft", "saveCraft", "placeBeam", "newPlacement",
    "lerpPositions", "terrainTriangles", "SimClient", "PoolFailure", "Wreckage", "WreckageFeed", "fadeAfter", "capPieces", "trimWhenBusy", "STEP_SECONDS",
    "sendAction", "lockJoint", "unitRoverCraftFile", "armCraftFile", "withCompactLegs", "withGear", "renderOriginFor", "RenderOrigin", "MOVE_ROTATE", "MOVE_ZERO", "MOVE_KEEP",
    "addCapsule", "addHuman", "addRobot", "addCat", "CAT_BLAST_AREA", "SEG_BLAST_OWN_RADIUS", "restArms", "addDamage", "HUMAN_DAMAGE", "ROBOT_DAMAGE", "GooglyEyes", "walkerEyes", "catEyes",
  ]) {
    assert.notEqual((ribcage as Record<string, unknown>)[name], undefined, `${name} is exported`);
  }
});

test("the entry alone builds the plane and replays the circuit to the recorded hash", async () => {
  const core = await ribcage.Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const loaded = ribcage.loadCraft(readFileSync(fixture("plane.craft.json"), "utf8"));
  assert.ok(loaded.craft.nodes.length > 0, "the plane has nodes");
  const rec = ribcage.decodeRecording(new Uint8Array(readFileSync(fixture("plane-circuit.rcrd"))));
  const result = ribcage.replayRecording(() => new ribcage.World(core), rec);
  assert.equal(result.ok, true);
  assert.equal(result.steps, 5999);
  assert.equal(result.hash, 0x1470922cd8285d73n);
});
