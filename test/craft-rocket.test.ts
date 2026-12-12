/**
 * Plan 021, phase 21.4: the craft file carries rockets (version 3): the decoupler part, tanks,
 * feeds and the staging list. The two-stage file loads and saves back byte for byte, compiles to
 * the same commands as the rocket built in code, and splits on its Stage press in a world; every
 * older committed file still loads and saves unchanged, at its own version.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, NO_VESSEL } from "../src/core.ts";
import { assemble } from "../src/parts/assemble.ts";
import { CraftFileError, craftVersion, loadCraft, parseCraft, saveCraft, type CraftFileRefusal } from "../src/parts/craft-file.ts";
import { compileFuel, compileTwoStage, ownNodes, Staging, stagingList, TWO_STAGE_FEEDS, TWO_STAGE_LIST, TWO_STAGE_TANKS, twoStageAssembly } from "../src/staging.ts";
import { compileTerrain, landingField } from "../src/terrain.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const FIXTURES = new URL("./fixtures/", import.meta.url);
const TEXT = readFileSync(new URL("two-stage.craft.json", FIXTURES), "utf8");

function setupBytes(compile: (b: CommandBatch) => void): Uint8Array {
  const b = new CommandBatch();
  compileTerrain(b, landingField());
  compile(b);
  return b.bytes.slice();
}

function broken(change: (o: any) => void): string {
  const o = JSON.parse(TEXT);
  change(o);
  return JSON.stringify(o);
}

function refused(source: string, code: CraftFileRefusal, reason: RegExp): void {
  let e: unknown;
  try {
    loadCraft(source);
  } catch (err) {
    e = err;
  }
  assert.ok(e instanceof CraftFileError, `not refused with a craft file error: ${String(e)}`);
  assert.equal(e.code, code, e.message);
  assert.match(e.message, reason);
}

test("the two-stage file loads and saves back byte for byte, as version 3", () => {
  const { file, craft } = loadCraft(TEXT);
  assert.equal(saveCraft(file), TEXT);
  assert.ok(TEXT.endsWith("}\n") && !TEXT.includes("\r"));
  assert.equal(craftVersion(file), 3);
  assert.match(TEXT, /"version": 3,/);
  assert.deepEqual(file.tanks, TWO_STAGE_TANKS);
  assert.deepEqual(file.feeds, TWO_STAGE_FEEDS);
  assert.equal(craft.decouplers?.length, 1);
  // Keys in any order save back to the canonical text.
  const reverse = (v: any): any => (Array.isArray(v) ? v.map(reverse) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reverse(x)])) : v);
  assert.equal(saveCraft(parseCraft(JSON.stringify(reverse(JSON.parse(TEXT)), null, 4))), TEXT);
});

test("the two-stage file compiles to the same commands as the rocket built in code, and stages the same", async () => {
  const loaded = loadCraft(TEXT);
  const code = assemble(twoStageAssembly());
  assert.equal(JSON.stringify(loaded.craft), JSON.stringify(code));
  const fromFile = setupBytes((b) => compileTwoStage(b, loaded.craft, loaded.file.tanks, loaded.file.feeds));
  const fromCode = setupBytes((b) => compileTwoStage(b, code));
  assert.deepEqual(fromFile, fromCode);
  const list = stagingList(loaded.craft, loaded.file.staging!);
  assert.deepEqual(list, TWO_STAGE_LIST);

  // In a world: the tanks are taken, each holds its part's own nodes, and the Stage press splits it.
  const core = await Core.load(readFileSync(WASM_PATH));
  const world = new World(core);
  const setup = new CommandBatch();
  compileTerrain(setup, landingField());
  compileTwoStage(setup, loaded.craft, loaded.file.tanks, loaded.file.feeds);
  assert.equal(world.apply(setup).rejected, 0, "every command taken, the tanks and feed included");
  const pod = loaded.craft.tree.find((t) => t.id === "pod")!.nodeOf[0]!;
  const dry = loaded.craft.nodes.reduce((a, n) => a + n.mass, 0);
  for (let s = 0; s < 60; s++) world.step();
  const whole = world.vesselProps(world.vessels().nodeVessel[pod]!).mass;
  assert.ok(Math.abs(whole - (dry + 3000)) < 1e-9 * whole, `the rocket weighs its dry mass and 3000 kg of fuel: ${whole} against ${dry + 3000}`);
  const staging = new Staging(loaded.craft, list);
  const b = new CommandBatch();
  assert.equal(staging.stage(b, world.positions()), 0);
  world.apply(b);
  world.step();
  const v = world.vessels().nodeVessel;
  assert.equal(new Set([...v].filter((x) => x !== NO_VESSEL)).size, 2, "one Stage press, two vessels");
  world.free();
});

test("a tank holds only the nodes its part made, shared by node mass", () => {
  const craft = assemble(twoStageAssembly());
  const t0 = ownNodes(craft, "tank0");
  const t1 = ownNodes(craft, "tank1");
  const engine = new Set(ownNodes(craft, "engine"));
  const dec = new Set(ownNodes(craft, "decoupler"));
  assert.ok(t0.every((n) => !engine.has(n)) && t1.every((n) => !dec.has(n)), "a merged ring stays with the part it merged into");
  assert.ok(t0.every((n) => !t1.includes(n)));
  // Tank 0 keeps its top ring (the decoupler merged into it); tank 1 lost its bottom ring to the decoupler.
  assert.equal(t0.length, craft.tree.find((t) => t.id === "tank0")!.nodeOf.length - 8);
  assert.equal(t1.length, craft.tree.find((t) => t.id === "tank1")!.nodeOf.length - 8);
  const b = new CommandBatch();
  assert.deepEqual(compileFuel(b, craft, TWO_STAGE_TANKS, TWO_STAGE_FEEDS, { tank: 3, thruster: 2 }), [3, 4]);
  assert.throws(() => compileFuel(new CommandBatch(), craft, [], [{ engine: "engine", flow: 1, tanks: ["tank0"] }]), /has no tank/);
});

test("every older committed craft file still loads unchanged, and saves at its own version", () => {
  // Only the version 1 and 2 files: the newer ones (two-stage at 3, grid-fin-rocket at 4) have their own tests.
  const older = (f: string) => JSON.parse(readFileSync(new URL(f, FIXTURES), "utf8")).version <= 2;
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".craft.json") && older(f));
  assert.ok(files.length >= 6, files.join(", "));
  for (const f of files) {
    // The older files are laid out by hand, so the test is the content, not the bytes: the file
    // read is the JSON written, and its canonical save reads back to the same file and craft.
    const text = readFileSync(new URL(f, FIXTURES), "utf8");
    const { file, craft } = loadCraft(text);
    const { format: _f, version: _v, ...content } = JSON.parse(text);
    assert.deepEqual(JSON.parse(JSON.stringify(file)), content, f);
    const saved = saveCraft(file);
    assert.equal(JSON.parse(saved).version, JSON.parse(text).version, `${f} keeps its version`);
    assert.ok(craftVersion(file) <= 2, f);
    const again = loadCraft(saved);
    assert.equal(saveCraft(again.file), saved, f);
    assert.equal(JSON.stringify(again.craft), JSON.stringify(craft), f);
  }
});

test("the rocket fields are refused before version 3, and a bad tank, feed or stage is refused with a reason", () => {
  refused(broken((o) => { o.version = 2; delete o.tanks; delete o.feeds; delete o.staging; }), "unknown-part-type", /decoupler, which needs version 3/);
  refused(broken((o) => (o.version = 2)), "unknown-field", /the craft file has a field "tanks"/);
  // Plan 021, 21.5: an engine with a nozzle port says version 3 on its own.
  const engineOnly = (version: number, nozzlePort: boolean) => {
    const o = JSON.parse(TEXT);
    o.version = version;
    for (const k of ["tanks", "feeds", "staging"]) delete o[k];
    o.parts = [o.parts[0]];
    o.joins = [];
    if (nozzlePort) o.parts[0].params.nozzlePort = true;
    return JSON.stringify(o);
  };
  assert.equal(craftVersion(parseCraft(engineOnly(1, false))), 1);
  assert.equal(craftVersion(parseCraft(engineOnly(3, true))), 3);
  assert.equal(assemble(loadCraft(engineOnly(3, true)).assembly).rings.map((r) => r.id).join(), "engine.top,engine.bottom");
  refused(engineOnly(2, true), "shape", /an engine with a nozzle port, which needs version 3/);
  refused(broken((o) => (o.tanks[0].part = "nothing")), "bad-value", /tanks\[0\]\.part names "nothing", which is not a part/);
  refused(broken((o) => (o.tanks[1].part = "tank0")), "bad-value", /already has a tank/);
  refused(broken((o) => (o.tanks[0].fuel = 1501)), "bad-value", /from 0 to the capacity 1500/);
  refused(broken((o) => (o.tanks[0].capacity = 0)), "bad-value", /capacity must be above 0/);
  refused(broken((o) => (o.tanks[0].level = 1)), "unknown-field", /tanks\[0\] has a field "level"/);
  refused(broken((o) => (o.feeds[0].engine = "pod")), "bad-value", /a pod, not a engine/);
  refused(broken((o) => (o.feeds[0].tanks = ["pod"])), "bad-value", /pod, which has no tank/);
  refused(broken((o) => (o.feeds[0].tanks = [])), "bad-value", /at least one tank/);
  refused(broken((o) => (o.feeds[0].tanks = ["tank0", "tank0"])), "bad-value", /a tank twice/);
  refused(broken((o) => (o.feeds[0].flow = -1)), "bad-value", /flow must be above 0/);
  refused(broken((o) => (o.staging[0][0].decouple = "tank0")), "bad-value", /a tank, not a decoupler/);
  refused(broken((o) => (o.staging[0] = [{ engine: "engine", throttle: 2 }])), "bad-value", /throttle must be from 0 to 1/);
  refused(broken((o) => (o.staging = {})), "shape", /staging must be a list/);
  refused(broken((o) => (o.parts[2].params.impulse = -1)), "bad-part", /decoupler/);
  // An engine throttle stage maps to the engine's thruster.
  const withThrottle = loadCraft(broken((o) => (o.staging = [[{ engine: "engine", throttle: 1 }], [{ decouple: "decoupler" }]])));
  assert.deepEqual(stagingList(withThrottle.craft, withThrottle.file.staging!), [[{ throttle: 1, thruster: 0 }], [{ decouple: "decoupler" }]]);
});
