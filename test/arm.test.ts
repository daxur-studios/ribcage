/**
 * Plan 014, phase 14.6: the small robotic parts. An arm of three hinge parts lifts a 20 kg block to
 * a target angle and holds it with the joint lock; a rotor hub spins at its commanded speed.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_JOINT_BROKEN } from "../src/core.ts";
import { lockJoint, sendAction } from "../src/parts/actions.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { armCraftFile, type ArmSpec } from "../src/parts/arm.ts";
import { loadCraft, saveCraft, type CraftFile } from "../src/parts/craft-file.ts";
import { flatTerrain, compileTerrain } from "../src/terrain.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

export const ARM: ArmSpec = {
  id: "arm",
  base: { length: 1.2, mass: 1500 },
  links: [
    { length: 0.7, mass: 120 },
    { length: 0.6, mass: 40 },
    { length: 0.4, mass: 15 },
  ],
  width: 0.3,
  height: 0.1,
  baseHeight: 0.1,
  rise: 0.8,
  rate: 3,
  caps: [2000, 1000, 400],
  names: ["shoulder", "elbow", "wrist"],
};
export const BLOCK = { mass: 20, length: 0.2 };

function scene(core: Core, file: CraftFile) {
  const loaded = loadCraft(saveCraft(file));
  const craft = loaded.craft;
  const world = new World(core);
  const setup = new CommandBatch();
  compileTerrain(setup, flatTerrain(9, 9, -4, -4, 1));
  compileCraft(setup, craft, { rigid: true, structDamp: 0, breakGroups: false });
  assert.equal(world.apply(setup).rejected, 0);
  return { craft, world };
}

function nodeOf(craft: ReturnType<typeof scene>["craft"], id: string, k: number): number {
  return craft.tree.find((t) => t.id === id)!.nodeOf[k]!;
}

function arm(core: Core) {
  const { craft, world } = scene(core, armCraftFile(ARM, { x: 0, y: 0.06, z: 0 }, BLOCK));
  const at = (id: string, k: number): [number, number, number] => {
    const p = world.positions();
    const i = nodeOf(craft, id, k);
    return [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];
  };
  return { craft, world, at };
}

const NAMES = ["shoulder", "elbow", "wrist"];
const IDS = ["armLink0", "armLink1", "armLink2"];
const TARGET = [0.6, 0.5, 0.3];

test("an arm of three hinge parts lifts a 20 kg block to its target angles and holds it with the lock", async () => {
  const { craft, world, at } = arm(await loadCore());
  const hold = new CommandBatch();
  for (const n of NAMES) sendAction(hold, craft, n, 0);
  world.apply(hold);
  for (let s = 0; s < 200; s++) world.step();
  const rest = at("armBlock", 3)[1];
  const go = new CommandBatch();
  NAMES.forEach((n, i) => sendAction(go, craft, n, TARGET[i]!));
  assert.equal(world.apply(go).rejected, 0);
  for (let s = 0; s < 400; s++) world.step();
  const angle = (id: string): number => {
    const a = at(id, 0), t = at(id, 2);
    return Math.atan2(t[1] - a[1], t[0] - a[0]);
  };
  const reached = [angle("armLink0"), angle("armLink1") - angle("armLink0"), angle("armLink2") - angle("armLink1")];
  const lift = at("armBlock", 3)[1];
  const lock = new CommandBatch();
  for (const id of IDS) lockJoint(lock, craft, id, true, 5000);
  world.apply(lock);
  const free = new CommandBatch();
  for (const [k, j] of craft.joints.entries()) if (IDS.includes(craft.tree[j.child]!.id)) free.setJointTarget(k, 0, 0, 0, 0);
  world.apply(free);
  let broke = 0;
  for (let s = 0; s < 600; s++) {
    world.step();
    for (const e of world.events()) if (e.kind === EVENT_JOINT_BROKEN) broke++;
  }
  const held = at("armBlock", 3)[1];
  for (const [i, r] of reached.entries()) assert.ok(Math.abs(r - TARGET[i]!) < 0.01, `joint ${i}: ${r} against ${TARGET[i]}`);
  assert.ok(lift - rest > 1, `the block rose ${lift - rest} m`);
  assert.equal(broke, 0);
  assert.ok(Math.abs(held - lift) < 0.01, `the lock let the block sink ${lift - held} m`);
  console.log(`arm: angles ${reached.map((v) => v.toFixed(4)).join(" ")} rad, block up ${(lift - rest).toFixed(3)} m, sank ${((lift - held) * 1000).toFixed(2)} mm in 600 steps locked`);
});

test("a rotor hub on an arm's tip spins at its commanded speed", async () => {
  const core = await loadCore();
  const f = armCraftFile(ARM, { x: 0, y: 0.06, z: 0 }, BLOCK);
  const file: CraftFile = {
    ...f,
    parts: [...f.parts.filter((p) => p.id !== "armBlock"), { id: "hub", type: "rotorhub", params: { radius: 0.3, width: 0.3, material: "aluminium", memberArea: 1e-4, mass: 4 } }],
    joins: [...f.joins.filter((j) => j.child !== "armBlock"), { child: "hub", childPort: "shaft", parent: "armLink2", parentPort: "tip", clock: 0, hinge: {} }],
    actions: [...(f.actions ?? []), { name: "spin", targets: [{ joint: "hub", mode: "rotor", scale: 1, rate: 0, cap: 200 }] }],
  };
  const { craft, world } = scene(core, file);
  const hold = new CommandBatch();
  for (const n of NAMES) sendAction(hold, craft, n, 0);
  sendAction(hold, craft, "spin", 6);
  world.apply(hold);
  for (let s = 0; s < 300; s++) world.step();
  const k = craft.joints.findIndex((j) => craft.tree[j.child]!.id === "hub");
  const a0 = world.joints().angle[k]!;
  const steps = 20;
  for (let s = 0; s < steps; s++) world.step();
  const turned = world.joints().angle[k]! - a0;
  const speed = (((turned + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  const rate = speed / (steps / 60);
  console.log(`rotor: ${rate.toFixed(3)} rad/s against 6`);
  assert.ok(Math.abs(rate - 6) < 0.3, `${rate} rad/s`);
});
