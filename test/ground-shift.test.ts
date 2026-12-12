/**
 * Plan 015, phase 15.9: the ground shift (`CMD_SHIFT_GROUND` 48, ABI 33), the rebase after landing,
 * in WebAssembly.
 *
 * The rigid hopper lands on soft snow with a deform grid and rests in its dents. One batch then
 * rebases the scene with `sendRebase`: the ground shifted (its dents kept), the same shift staged,
 * every vessel moved with world velocities kept. Run on, it tells the same story as the run with no
 * rebase: nodes and grid within 1e-6 m. The rebase is recorded (`rebase-landed.rcrd`) and replays
 * to its hash here; `core/tests/ground_shift.rs` replays the same bytes on 1, 2 and 8 threads.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, COMMAND_BYTES } from "../src/commands.ts";
import { ABI_VERSION, Core, NODE_ALIVE } from "../src/core.ts";
import { decodeRecording, encodeRecording, Recorder, replayRecording } from "../src/recording.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const fixture = (n: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));

const CORNER = [-16, -16] as const;
/** Whole grid cells along x and z, no vertical part (as core/tests/ground_shift.rs). */
const REBASE = [-40, 0, 30] as const;
const LAND_STEPS = 600;
const AFTER_STEPS = 300;

/** The rigid hard-landing hopper's setup without its ground and sleep commands (kinds 7, 8, 17). */
function hopper(): Uint8Array {
  const setup = decodeRecording(fixture("hard-landing-rigid.rcrd")).lists[0]!;
  const out: number[] = [];
  for (let o = 0; o < setup.length; o += COMMAND_BYTES) {
    const kind = new DataView(setup.buffer, setup.byteOffset + o).getUint32(0, true);
    if (kind !== 7 && kind !== 8 && kind !== 17) out.push(...setup.subarray(o, o + COMMAND_BYTES));
  }
  return new Uint8Array(out);
}

/** Flat soft snow, 65 × 65 heights at 0.5 m, the deform grid at the corner (as the Rust test). */
function setup(): CommandBatch {
  const b = new CommandBatch();
  b.setTerrain(65, 65, CORNER[0], CORNER[1], 0.5, 0.8);
  b.setSurface(1, 5.0e5, 1.0e4, 0.15, 5e3, 1.0);
  b.allSurfaceCells(new Array<number>(64 * 64).fill(1));
  b.setDeformGrid(CORNER[0], CORNER[1]);
  const h = hopper();
  const all = new Uint8Array(b.bytes.length + h.length);
  all.set(b.bytes, 0);
  all.set(h, b.bytes.length);
  return CommandBatch.fromBytes(all);
}

function live(w: World): number[] {
  const flags = w.snapshot().nodeFlags;
  const out: number[] = [];
  for (let i = 0; i < flags.length; i++) if ((flags[i]! & NODE_ALIVE) !== 0) out.push(i);
  return out;
}

/** One live node of each vessel, in vessel order. */
function vesselNodes(w: World): number[] {
  const v = w.vessels().nodeVessel;
  const first = new Map<number, number>();
  for (const i of live(w)) if (!first.has(v[i]!)) first.set(v[i]!, i);
  return [...first.entries()].sort((a, b) => a[0] - b[0]).map(([, i]) => i);
}

function world(): World {
  const w = new World(core);
  const r = w.apply(setup());
  assert.equal(r.rejected, 0, "the setup");
  return w;
}

test("15.9: a rebase after landing keeps the dents and tells the same story", () => {
  const home = world();
  const there = world();
  for (let s = 0; s < LAND_STEPS; s++) {
    home.step();
    there.step();
  }
  assert.ok(home.deformGrid()!.heights.some((h) => h < -1e-3), "the hopper rests in dents");
  const b = new CommandBatch();
  b.sendRebase(REBASE, vesselNodes(there));
  const r = there.apply(b);
  assert.equal(r.rejected, 0);
  assert.deepEqual(there.deformGrid()!.heights, home.deformGrid()!.heights, "the dents are kept");
  let worst = 0;
  let dent = 0;
  for (let s = 0; s < AFTER_STEPS; s++) {
    home.step();
    there.step();
    const [a, c] = [home.positions(), there.positions()];
    for (const i of live(home)) {
      worst = Math.max(worst, Math.hypot(c[3 * i]! - REBASE[0] - a[3 * i]!, c[3 * i + 1]! - REBASE[1] - a[3 * i + 1]!, c[3 * i + 2]! - REBASE[2] - a[3 * i + 2]!));
    }
    const [ga, gc] = [home.deformGrid()!, there.deformGrid()!];
    for (let k = 0; k < ga.heights.length; k++) dent = Math.max(dent, Math.abs(ga.heights[k]! - gc.heights[k]!));
  }
  assert.equal(there.deformGrid()!.x0, home.deformGrid()!.x0 + REBASE[0]);
  assert.equal(there.deformGrid()!.z0, home.deformGrid()!.z0 + REBASE[2]);
  console.log(`15.9 rebase after landing (wasm): worst node ${worst.toExponential(2)} m, worst grid ${dent.toExponential(2)} m`);
  assert.ok(worst < 1e-6, `the rebased craft differs by ${worst} m`);
  assert.ok(dent < 1e-6, `the dents differ by ${dent} m`);
  home.free();
  there.free();
});

const REBASE_FIXTURE = new URL("./fixtures/rebase-landed.rcrd", import.meta.url);

function recordRebase(): Uint8Array {
  const w = new World(core);
  const rec = new Recorder(w, 30);
  assert.equal(rec.setup(setup()).rejected, 0);
  for (let s = 0; s < LAND_STEPS + AFTER_STEPS; s++) {
    const b = new CommandBatch();
    // Preserve the original multi-command recording for backward replay. The live test above
    // uses the atomic rebase, which has a different encoding from ABI 51 onwards.
    if (s === LAND_STEPS) {
      b.shiftGround(REBASE);
      b.sendMove(REBASE, [0, 0, 0], vesselNodes(w).map(node => ({ node, mode: 2 })));
    }
    rec.step(b);
  }
  const bytes = encodeRecording(rec.finish());
  w.free();
  return bytes;
}

// WebAssembly runs one thread; the native replay on 1, 2 and 8 threads in any task order is
// core/tests/ground_shift.rs, on these same bytes, so one hash covers both.
test("15.9: the landed rebase recording replays to its hash in WebAssembly", () => {
  const made = recordRebase();
  if (process.env.REBASE_RECORD === "1" || !existsSync(REBASE_FIXTURE)) writeFileSync(REBASE_FIXTURE, made);
  const fixed = new Uint8Array(readFileSync(REBASE_FIXTURE));
  assert.deepEqual(made, fixed, "recording the rebase again gives the committed bytes");
  assert.equal(new DataView(fixed.buffer, fixed.byteOffset).getUint32(8, true), ABI_VERSION);
  const rec = decodeRecording(fixed);
  const r = replayRecording(() => new World(core), rec);
  assert.ok(r.ok, JSON.stringify(r.mismatch));
  assert.equal(r.hash, rec.finalHash);
});

test("15.9: a bad ground shift is rejected and changes nothing", () => {
  const w = world();
  for (let s = 0; s < 30; s++) w.step();
  const before = w.stateHash;
  for (const s of [[0.1, 0, 0], [0, 0, 0.3], [NaN, 0, 0], [2e9, 0, 0]] as const) {
    const b = new CommandBatch();
    b.shiftGround(s);
    assert.equal(w.apply(b).rejected, 1, `${s}`);
  }
  assert.equal(w.stateHash, before);
  w.free();
});
