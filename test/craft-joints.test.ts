/**
 * Plan 014, phase 14.0: hinges and actions in the craft file. The rover written as a craft file (a
 * chassis, four wheels hinged on its axles, a `throttle` action) saves canonically and assembles
 * axle on axle; bad hinges and actions are refused with a reason; and on the mud scene it drives
 * like the hand-wired rover (J1: mean sinkage and speed within 4%).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, CMD_ADD_JOINT, CMD_SET_JOINT_TARGET, JOINT_ROTOR } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { GROUNDS, ROVER_CAP, ROVER_DRIVE_STEPS, ROVER_PARAMS, ROVER_ROTOR, ROVER_SETTLE_STEPS, runRover, type RoverRun } from "../src/ground-scenes.ts";
import { sendAction } from "../src/parts/actions.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { CraftFileError, craftVersion, loadCraft, parseCraft, saveCraft, type CraftFile } from "../src/parts/craft-file.ts";
import { partMass } from "../src/parts/part.ts";
import { rover, roverCraftFile } from "../src/parts/rover.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const FIXTURE = new URL("./fixtures/rover.craft.json", import.meta.url);

const file = (): CraftFile => roverCraftFile(ROVER_PARAMS, ROVER_CAP);
const text = (): string => saveCraft(file());

function refused(f: CraftFile | string, code: string, message: RegExp): void {
  const source = typeof f === "string" ? f : JSON.stringify({ format: "ribcage-craft", version: 2, ...f });
  assert.throws(() => loadCraft(source), (e: unknown) => e instanceof CraftFileError && e.code === code && message.test(e.message));
}

test("the rover's craft file is version 2, canonical, and the committed fixture", () => {
  const out = text();
  assert.equal(craftVersion(file()), 2);
  assert.match(out, /"version": 2,/);
  assert.equal(saveCraft(parseCraft(out)), out);
  assert.equal(readFileSync(FIXTURE, "utf8"), out, "regenerate test/fixtures/rover.craft.json from roverCraftFile when the rover changes");
});

test("hinged wheels sit axle on axle, merge nothing and add no seam", () => {
  const { craft } = loadCraft(text());
  const hand = rover(ROVER_PARAMS);
  assert.equal(craft.nodes.length, hand.craft.nodes.length);
  assert.equal(craft.beams.length, hand.craft.beams.length);
  assert.equal(craft.seams.length, 0);
  assert.equal(craft.joints.length, 4);
  assert.equal(partMass(craft), partMass(hand.craft));
  for (const [k, j] of craft.joints.entries()) {
    assert.equal(craft.tree[j.child]!.seam, null);
    assert.equal(craft.tree[j.child]!.seamBeams.length, 0);
    for (const [a, b] of [[j.a0, j.b0], [j.a1, j.b1]] as const) {
      const p = craft.nodes[a]!;
      const q = craft.nodes[b]!;
      assert.ok(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-12, `joint ${k}: a pinned pair is apart`);
    }
    // The same hinge nodes as the hand-wired rover's, the wheel's reference excepted (its rim runs the other way on -z).
    const [a0, a1, ra, b0, b1] = hand.wheels[k]!.hinge;
    assert.deepEqual([j.a0, j.a1, j.refA, j.b0, j.b1], [a0, a1, ra, b0, b1]);
  }
  // Each wheel is its own body: the mass ratio is the chassis's or a wheel's, not chassis to rim.
  assert.ok(craft.budget.massRatio <= 20, `ratio ${craft.budget.massRatio}`);
  // The chassis is the hand-wired chassis node for node. Each rim is on the hand-wired rim's circle
  // in the same plane, turned by half a rim step: the hinge's zero angle points rim node 0 at the
  // chassis's reference (straight up), where the hand-wired wheel's node 0 sits 7.5 degrees off.
  for (let i = 0; i < 12; i++) {
    const p = craft.nodes[i]!;
    const q = hand.craft.nodes[i]!;
    assert.ok(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-12, `chassis node ${i} moved`);
  }
  for (const [k, w] of hand.wheels.entries()) {
    const hub = craft.nodes[w.hinge[3]]!;
    const handRim = hand.craft.nodes[w.nodes[0]!]!;
    const radius = Math.hypot(handRim.x - hub.x, handRim.y - hub.y);
    for (const n of w.nodes.slice(0, ROVER_PARAMS.wheel.rimNodes)) {
      const p = craft.nodes[n]!;
      assert.ok(Math.abs(Math.hypot(p.x - hub.x, p.y - hub.y) - radius) < 1e-9 && Math.abs(p.z - handRim.z) < 1e-9, `wheel ${k} node ${n} is off the rim`);
    }
  }
});

function records(batch: CommandBatch): number[] {
  const bytes = batch.bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kinds: number[] = [];
  for (let at = 0; at < bytes.byteLength; at += 64) kinds.push(view.getUint32(at, true));
  return kinds;
}

test("compileCraft sends the hinges after the bodies, and the throttle action the hand-wired drive", () => {
  const { craft } = loadCraft(text());
  const b = new CommandBatch();
  compileCraft(b, craft, { rigid: true, structDamp: 0, breakGroups: false });
  const kinds = records(b);
  assert.equal(kinds.filter((k) => k === CMD_ADD_JOINT).length, 4);
  assert.ok(kinds.slice(-4).every((k) => k === CMD_ADD_JOINT), "the hinges are the last records");
  const act = new CommandBatch();
  sendAction(act, craft, "throttle", 2);
  const hand = new CommandBatch();
  for (const [k, w] of rover(ROVER_PARAMS).wheels.entries()) hand.setJointTarget(k, JOINT_ROTOR, w.side > 0 ? -2 : 2, 0, ROVER_CAP);
  assert.deepEqual(act.bytes, hand.bytes);
  assert.ok(records(act).every((k) => k === CMD_SET_JOINT_TARGET));
  assert.throws(() => sendAction(new CommandBatch(), craft, "deploy", 1), /no action "deploy"; it has throttle/);
});

test("old craft files still load and save as version 1", () => {
  // The raft fixture predates canonical saving (it loads, but is not written byte for byte).
  for (const name of ["hopper", "plane", "tall-rocket"]) {
    const source = readFileSync(new URL(`./fixtures/${name}.craft.json`, import.meta.url), "utf8");
    const loaded = loadCraft(source);
    assert.equal(loaded.craft.joints.length, 0);
    assert.equal(saveCraft(loaded.file), source, `${name} saves byte for byte`);
  }
});

test("bad hinges and actions are refused with a reason", () => {
  const f = file();
  // Version 1 does not know hinges, wheels or actions.
  const v1 = JSON.stringify({ format: "ribcage-craft", version: 1, ...f });
  assert.throws(() => loadCraft(v1), (e: unknown) => e instanceof CraftFileError);
  refused({ ...f, joins: f.joins.map((j, i) => (i === 0 ? { ...j, childPort: "rim" } : j)) }, "bad-join", /wheel0 has no axle rim/);
  refused({ ...f, joins: f.joins.map((j, i) => (i === 0 ? { ...j, hinge: { min: 1, max: -1 } } : j)) }, "bad-join", /limits/);
  refused({ ...f, joins: f.joins.map((j, i) => (i === 1 ? { ...j, parentPort: "axle0" } : j)) }, "bad-join", /already used/);
  const longer = { ...f, parts: f.parts.map((p, i) => (i === 1 ? { ...p, params: { ...p.params, axleLength: 0.4 } } : p)) } as CraftFile;
  refused(longer, "bad-join", /axles differ in length/);
  const stray = { ...f, actions: [{ name: "throttle", targets: [{ joint: "chassis", mode: "rotor" as const, scale: 1, rate: 0, cap: 1 }] }] };
  refused(stray, "bad-join", /chassis is not a part hinged on/);
  const twice = { ...f, actions: [...f.actions!, ...f.actions!] };
  refused(twice, "bad-join", /two actions are called throttle/);
  const mode = JSON.parse(text());
  mode.actions[0].targets[0].mode = "spin";
  refused(JSON.stringify(mode), "bad-value", /mode must be one of free, servo, rotor/);
});

// J1: the file-built rover on mud, against the hand-wired one. Sinkage is measured against the same
// rover's run on rock, as in the 7.3 scenes.
const mean = (a: Float64Array): number => a.reduce((s, v) => s + v, 0) / a.length;
const driveHeight = (r: RoverRun): number => mean(r.y.subarray(ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS - 600, ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS));

test("J1: the rover from its craft file drives the mud scene within 4% of the hand-wired rover", { timeout: 600_000 }, async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const ground = (n: string) => GROUNDS.find((g) => g.name === n)!;
  // One mud run scatters by 1 to 2% with the least change (ER 014, 2026-12-24), so each rover is
  // the mean of five drive speeds within 0.2%.
  const nudges = [0, -0.002, -0.001, 0.001, 0.002];
  const average = (v: number[]): number => v.reduce((s, x) => s + x, 0) / v.length;
  const drive = (options?: { file: boolean }) => {
    const rock = runRover(core, ground("rock"), undefined, options);
    const muds = nudges.map((e) => runRover(core, ground("mud"), ROVER_ROTOR * (1 + e), options));
    return {
      rock, muds, mud: muds[0]!,
      sink: average(muds.map((m) => driveHeight(rock) - driveHeight(m))),
      speed: average(muds.map((m, i) => m.speed / (1 + nudges[i]!))),
    };
  };
  const [hand, built] = [drive(), drive({ file: true })];
  const hex = (h: bigint): string => h.toString(16).padStart(16, "0");
  console.log(`# J1 mud, mean of ${nudges.length}: hand-wired sinkage ${hand.sink.toFixed(4)} m, speed ${hand.speed.toFixed(4)} m/s; first run's hash ${hex(hand.mud.hash)}`);
  console.log(`# J1 mud, mean of ${nudges.length}: craft file sinkage ${built.sink.toFixed(4)} m, speed ${built.speed.toFixed(4)} m/s; first run's hash ${hex(built.mud.hash)}`);
  console.log(`# J1 rock: hand-wired speed ${hand.rock.speed.toFixed(4)} m/s, craft file ${built.rock.speed.toFixed(4)} m/s`);
  assert.ok(Math.abs(built.sink / hand.sink - 1) < 0.04, `sinkage ${built.sink} against ${hand.sink}`);
  assert.ok(Math.abs(built.speed / hand.speed - 1) < 0.04, `speed ${built.speed} against ${hand.speed}`);
  for (const r of [built.rock, ...built.muds]) assert.deepEqual(r.trouble, { freezes: 0, breaks: 0, yields: 0 });
  // Deterministic: the same file twice gives the same hash.
  assert.equal(runRover(core, ground("mud"), undefined, { file: true }).hash, built.mud.hash);
});

