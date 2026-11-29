/**
 * Plan 014, phase 14.2: sliders in the craft file. The rover's craft file with one wheel slid on
 * its axle instead of hinged saves canonically at version 2, sends `CMD_ADD_SLIDER` and its spring,
 * refuses bad sliders with a reason, and a servo action moves the wheel along the axle to the
 * target in metres.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, CMD_ADD_JOINT, CMD_ADD_SLIDER, CMD_SET_SLIDER_SPRING } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { ROVER_CAP, ROVER_PARAMS } from "../src/ground-scenes.ts";
import { sendAction } from "../src/parts/actions.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { CraftFileError, craftVersion, loadCraft, parseCraft, saveCraft, type CraftFile } from "../src/parts/craft-file.ts";
import { roverCraftFile } from "../src/parts/rover.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);

const SLIDE = { min: -0.05, max: 0.05, stiffness: 400, damping: 20 };

/** The rover with wheel 0 on a slider along its axle and a `shift` servo action on it. */
function slid(slider: object = SLIDE): CraftFile {
  const f = roverCraftFile(ROVER_PARAMS, ROVER_CAP);
  const joins = f.joins.map((j, i) => {
    if (i !== 0) return j;
    const { hinge: _hinge, ...rest } = j;
    return { ...rest, slider };
  });
  const wheel = f.joins[0]!.child;
  // The throttle spins the other three wheels: a slider has no rotor.
  const throttle = f.actions!.map((x) => ({ ...x, targets: x.targets.filter((t) => t.joint !== wheel) }));
  return { ...f, joins, actions: [...throttle, { name: "shift", targets: [{ joint: wheel, mode: "servo", scale: 1, rate: 0.1, cap: 500 }] }] } as CraftFile;
}

function refused(f: CraftFile, code: string, message: RegExp): void {
  const source = JSON.stringify({ format: "ribcage-craft", version: 2, ...f });
  assert.throws(() => loadCraft(source), (e: unknown) => e instanceof CraftFileError && e.code === code && message.test(e.message));
}

function records(batch: CommandBatch): number[] {
  const bytes = batch.bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kinds: number[] = [];
  for (let at = 0; at < bytes.byteLength; at += 64) kinds.push(view.getUint32(at, true));
  return kinds;
}

test("a slider join saves canonically at version 2 and assembles axle on axle", () => {
  const out = saveCraft(slid());
  assert.equal(craftVersion(slid()), 2);
  assert.equal(saveCraft(parseCraft(out)), out);
  assert.match(out, /"slider": \{\s*"min": -0.05,\s*"max": 0.05,\s*"stiffness": 400,\s*"damping": 20\s*\}/);
  const { craft } = loadCraft(out);
  assert.equal(craft.joints.length, 4);
  const j = craft.joints[0]!;
  assert.equal(j.kind, "slider");
  assert.deepEqual([j.min, j.max, j.stiffness, j.damping, j.rest], [-0.05, 0.05, 400, 20, 0]);
  assert.equal(craft.joints[1]!.kind, undefined, "the other wheels stay hinges");
  for (const [a, b] of [[j.a0, j.b0], [j.a1, j.b1]] as const) {
    const p = craft.nodes[a]!;
    const q = craft.nodes[b]!;
    assert.ok(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-12, "a slider's axle pair is apart");
  }
  // No limits: infinite in the craft, left out of the file.
  const free = loadCraft(saveCraft(slid({}))).craft.joints[0]!;
  assert.deepEqual([free.min, free.max, free.stiffness, free.damping], [-Infinity, Infinity, 0, 0]);
});

test("compileCraft sends the slider in join order, its spring right after", () => {
  const { craft } = loadCraft(saveCraft(slid()));
  const b = new CommandBatch();
  compileCraft(b, craft, { rigid: true, structDamp: 0, breakGroups: false });
  const kinds = records(b);
  assert.deepEqual(kinds.slice(-5), [CMD_ADD_SLIDER, CMD_SET_SLIDER_SPRING, CMD_ADD_JOINT, CMD_ADD_JOINT, CMD_ADD_JOINT]);
  // With no spring and no damper, no spring record.
  const bare = new CommandBatch();
  compileCraft(bare, loadCraft(saveCraft(slid({ min: -0.05 }))).craft, { rigid: true, structDamp: 0, breakGroups: false });
  assert.ok(!records(bare).includes(CMD_SET_SLIDER_SPRING));
});

test("bad sliders are refused with a reason", () => {
  refused(slid({ min: 0.01 }), "bad-join", /slider's limits/);
  refused(slid({ max: -0.01 }), "bad-join", /slider's limits/);
  refused(slid({ stiffness: -1 }), "bad-join", /slider's stiffness/);
  refused(slid({ damping: -1 }), "bad-join", /slider's damping/);
  refused(slid({ spin: 1 }), "unknown-field", /slider has a field "spin"/);
  const f = slid();
  refused({ ...f, joins: f.joins.map((j, i) => (i === 0 ? { ...j, hinge: {} } : j)) }, "bad-join", /a hinge or a slider, not both/);
  const wheel = f.joins[0]!.child;
  refused({ ...f, actions: [{ name: "spin", targets: [{ joint: wheel, mode: "rotor", scale: 1, rate: 0, cap: 1 }] }] }, "bad-join", /a slider has no rotor mode/);
  const v1 = JSON.stringify({ format: "ribcage-craft", version: 1, ...f });
  assert.throws(() => loadCraft(v1), (e: unknown) => e instanceof CraftFileError);
});

test("a servo action moves the slid wheel to its target in metres", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const run = (): { x: number; hash: bigint } => {
    const { craft } = loadCraft(saveCraft(slid({ min: -0.05, max: 0.05 })));
    const world = new World(core);
    const setup = new CommandBatch();
    compileCraft(setup, craft, { rigid: true, structDamp: 0, breakGroups: false });
    assert.equal(world.apply(setup).rejected, 0);
    const act = new CommandBatch();
    sendAction(act, craft, "shift", 0.03);
    assert.equal(world.apply(act).rejected, 0);
    for (let i = 0; i < 120; i++) world.step(); // 2 s: 0.3 s to get there at 0.1 m/s
    const x = world.joints().angle[0]!;
    const hash = world.stateHash;
    world.free();
    return { x, hash };
  };
  const a = run();
  console.log(`# 14.2 slid wheel after 2 s: ${a.x.toFixed(6)} m (target 0.03)`);
  assert.ok(Math.abs(a.x - 0.03) < 1e-3, `slide ${a.x}`);
  assert.equal(run().hash, a.hash, "deterministic");
});
