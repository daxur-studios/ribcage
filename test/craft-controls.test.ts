/**
 * Plan 023, phase 23.8: control parts and their actions in the craft file (version 5). Every scene
 * file with control parts round trips byte for byte; a plane with an airbrake and a flap builds,
 * takes its flap's area off the wing strips it names, and moves both by action; and what the format
 * cannot say is refused where it is.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { airbrakeCraftFile } from "../src/airbrake-scene.ts";
import { CHUTE_LANDING, CHUTE_TORN, chuteCraftFile } from "../src/chute-scene.ts";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { gimbalCraftFile } from "../src/gimbal-scene.ts";
import { GRID_DROP, gridFinBooster } from "../src/grid-fin-scene.ts";
import { craftVersion, CraftFileError, loadCraft, parseCraft, saveCraft, type CraftFile, type CraftFileRefusal } from "../src/parts/craft-file.ts";
import { buildControls, sendControlAction } from "../src/parts/controls.ts";
import { preparePlaneFlight } from "../src/plane-flight.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const HOPPER = fixture("hopper.craft.json");
const PLANE = fixture("plane.craft.json");
const TALL = fixture("tall-rocket.craft.json");

/** The plane with the scene's airbrake and a flap on the right wing's inner two bays (ribs 0 to 2), and an action for each. */
function planeWithFlap(): CraftFile {
  const file = airbrakeCraftFile(PLANE);
  // Rib r's top leading node is 4r, its top trailing node 4r + 1, its bottom trailing node 4r + 2.
  file.controls!.push({ id: "flapR", type: "panel", part: "wingR", hinge: [1, 9], ref: 2, aft: [0, 1], cuts: [0, 1], spec: { chord: 0.4, nodeMass: 4, rate: 2, cap: 20000, limit: 0.5, aspect: 6 } });
  file.controlActions!.push({ name: "flaps", targets: [{ control: "flapR", scale: 0.3 }] });
  return file;
}

test("every scene file with control parts saves at version 5 and round trips byte for byte", () => {
  const files: [string, string][] = [
    ["gimbal", gimbalCraftFile(TALL)],
    ["chute landing", saveCraft(chuteCraftFile(HOPPER, CHUTE_LANDING))],
    ["chute torn", saveCraft(chuteCraftFile(HOPPER, CHUTE_TORN))],
    ["airbrake", saveCraft(airbrakeCraftFile(PLANE))],
    ["grid fins", saveCraft(gridFinBooster(HOPPER, GRID_DROP.height))],
    ["plane with a flap", saveCraft(planeWithFlap())],
  ];
  for (const [name, text] of files) {
    const file = parseCraft(text);
    assert.match(text, /"version": 5,/, name);
    assert.equal(craftVersion(file), 5, name);
    assert.ok((file.controls ?? []).length > 0, name);
    assert.equal(saveCraft(file), text, `${name}: load then save is the same text`);
    assert.equal(saveCraft(parseCraft(saveCraft(file))), text, name);
  }
  // A file with no control part is still written at its own version.
  const plain = parseCraft(PLANE);
  assert.equal(saveCraft(plain), PLANE);
  assert.equal(craftVersion(plain), 1);
});

test("a panel's cuts take its area off the wing strips it names, shared evenly", () => {
  const before = loadCraft(PLANE).craft;
  const file = planeWithFlap();
  const after = loadCraft(saveCraft(file)).craft;
  const wing = before.tree.find((t) => t.id === "wingR")!;
  const [a, b] = [wing.nodeOf[1]!, wing.nodeOf[9]!].map((i) => before.nodes[i]!);
  const share = (Math.hypot(b!.x - a!.x, b!.y - a!.y, b!.z - a!.z) * 0.4) / 2;
  const strips = before.aero.map((e, k) => [e, after.aero[k]!] as const).filter(([x, y]) => x.coef[0] !== y.coef[0]);
  assert.equal(strips.length, 2, "two strips changed");
  for (const [x, y] of strips) assert.ok(Math.abs(x.coef[0]! - y.coef[0]! - share) < 1e-12, `each gives ${share} m²`);
});

test("a plane built from its file opens its airbrake and turns its flap by action", async () => {
  const core = await Core.load(readFileSync(WASM_PATH));
  const flight = preparePlaneFlight(saveCraft(planeWithFlap()), { speed: 0 });
  const setup = flight.setup;
  const built = buildControls(core, setup, flight.loaded.file, flight.craft);
  assert.deepEqual([...built.airbrakes.keys()], ["brake"]);
  assert.deepEqual([...built.panels.keys()], ["flapR"]);
  assert.equal(built.nodes.length, 8);
  const world = new World(core);
  try {
    const applied = world.apply(setup);
    assert.equal(applied.rejected, 0);
    assert.equal(world.nodeCount, flight.craft.nodes.length + 8);
    const go = new CommandBatch();
    sendControlAction(go, built, "airbrake", 1);
    sendControlAction(go, built, "flaps", 1);
    world.apply(go);
    for (let s = 0; s < 60; s++) world.step();
    const angle = world.joints().angle;
    const brake = built.airbrakes.get("brake")!.joint;
    const [f0, f1] = built.panels.get("flapR")!.joints;
    assert.ok(angle[brake]! > 0.8, `airbrake opens towards 60°: ${angle[brake]}`);
    assert.ok(angle[f0]! > 0.2 && angle[f1]! > 0.2, `flap turns towards 0.3 rad: ${angle[f0]}, ${angle[f1]}`);
    assert.throws(() => sendControlAction(new CommandBatch(), built, "gear", 1), /no control action "gear"; it has airbrake, flaps/);
  } finally {
    world.free();
  }
});

function refused(change: (o: any) => void, code: CraftFileRefusal, reason: RegExp, base: string = saveCraft(planeWithFlap())): void {
  const o = JSON.parse(base);
  change(o);
  let e: unknown;
  try {
    loadCraft(JSON.stringify(o));
  } catch (err) {
    e = err;
  }
  assert.ok(e instanceof CraftFileError, `refused: ${reason}`);
  assert.equal(e.code, code, e.message);
  assert.match(e.message, reason);
}

test("what the format cannot say is refused where it is", () => {
  const tall = gimbalCraftFile(TALL);
  refused((o) => (o.version = 4), "unknown-field", /has a field "controls"/);
  refused((o) => (o.controls[0].type = "rotor"), "bad-value", /controls\[0\]\.type is "rotor"; the control types are/);
  refused((o) => (o.controls[1].id = "brake"), "bad-value", /two controls are called brake/);
  refused((o) => (o.controls[1].part = "wingX"), "bad-value", /controls\[1\]\.part names "wingX", which is not a part/);
  refused((o) => (o.controls[1].hinge = [1, 1]), "bad-value", /hinge names point 1 twice/);
  refused((o) => (o.controls[1].ref = 9), "bad-value", /ref is on the hinge/);
  refused((o) => (o.controls[1].hinge = [1, 900]), "bad-value", /names point 900 of wingR, which has/);
  refused((o) => (o.controls[1].cuts = [0, 0]), "bad-value", /cuts must name at least one strip, each once/);
  refused((o) => (o.controls[1].cuts = [0, 999]), "bad-value", /cuts: element 999 is not a wing strip/);
  refused((o) => (o.controls[1].spec.chord = 0), "bad-value", /spec\.chord must be above 0/);
  refused((o) => (o.controls[1].spec.gain = 1), "unknown-field", /spec has a field "gain"/);
  refused((o) => (o.controls[0].cuts = [0]), "unknown-field", /controls\[0\] has a field "cuts"/);
  refused((o) => (o.controlActions[0].targets[0].control = "nope"), "bad-value", /names "nope", which is not a control/);
  refused((o) => (o.controlActions[1].name = "airbrake"), "bad-value", /two actions are called airbrake/);
  refused((o) => (o.controlActions[0].targets[0].seconds = 1), "unknown-field", /drives a airbrake, which takes no "seconds"/);
  refused((o) => (o.controls[0].engine = "pod"), "bad-value", /engine names pod, a pod, not an engine/, tall);
  refused((o) => o.controls.push({ ...o.controls[0], id: "g2" }), "bad-value", /engine already has a gimbal/, tall);
  refused((o) => (o.controlActions = [{ name: "steer", targets: [{ control: "gimbal", scale: 1 }] }]), "bad-value", /a gimbal, which the host steers itself/, tall);
  const chute = saveCraft(chuteCraftFile(HOPPER, CHUTE_LANDING));
  refused((o) => delete o.controlActions[0].targets[0].seconds, "missing-field", /drives a chute and is missing "seconds"/, chute);
  refused((o) => (o.controls[0].spec.packed = 2), "bad-value", /packed must be at most 1/, chute);
  refused((o) => (o.controls[0].at.point = 1.5), "bad-value", /at\.point must be a whole number from 0/, chute);
});
