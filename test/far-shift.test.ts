/**
 * Plan 015, phase 15.2: the far-from-origin harness (`src/far-scenes.ts`). Checks that a shift moves
 * every world position and nothing else, that the control perturbation moves each node coordinate by
 * exactly one ulp, and a short head-on crash 1 km out that stays within a millimetre of the origin
 * run (the sweep's numbers are in ER 015, 15.2).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, COMMAND_BYTES } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { control, farShift, nextFloat, perturbList, runLockstep, shifted, shiftList } from "../src/far-scenes.ts";
import { decodeRecording } from "../src/recording.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const f = (b: Uint8Array, rec: number, i: number): number => new DataView(b.buffer, b.byteOffset).getFloat64(rec * COMMAND_BYTES + 16 + 8 * i, true);

test("a shift moves nodes, terrain, water and deform grid, and turns waves only for the x-sea", () => {
  const b = new CommandBatch();
  b.addNode(1, 2, 3, 0.5, 0.05);
  b.setTerrain(4, 4, -8, -8, 4, 0.8);
  b.setWater(-1, 1025);
  b.addWave(0.6, 0.8, 20, 0.3, 0.5);
  b.addForce(0, 7, 8, 9);
  const d = [1000, 10, -2000] as const;
  const plain = shiftList(b.bytes, d);
  assert.deepEqual([f(plain, 0, 0), f(plain, 0, 1), f(plain, 0, 2), f(plain, 0, 3)], [1001, 12, -1997, 0.5]);
  assert.deepEqual([f(plain, 1, 0), f(plain, 1, 1), f(plain, 1, 2)], [992, -2008, 4]);
  assert.equal(f(plain, 2, 0), 9);
  assert.deepEqual([f(plain, 3, 0), f(plain, 3, 1)], [0.6, 0.8]);
  assert.deepEqual([f(plain, 4, 0), f(plain, 4, 1), f(plain, 4, 2)], [7, 8, 9]);
  const sea = shiftList(b.bytes, [0, 0, 0], { xSea: true });
  assert.deepEqual([f(sea, 3, 0), f(sea, 3, 1), f(sea, 3, 2)], [1, 0, 20]);
});

test("the control perturbation moves each node coordinate by one ulp", () => {
  const b = new CommandBatch();
  for (const x of [0.1, -3, 1e3]) b.addNode(x, x * 2, x * 3, 1, 0.05);
  const p = perturbList(b.bytes, 3);
  for (let r = 0; r < 3; r++) for (let i = 0; i < 3; i++) {
    const a = f(b.bytes, r, i);
    const q = f(p, r, i);
    assert.ok(q === nextFloat(a, true) || q === nextFloat(a, false), `record ${r} field ${i}`);
  }
  assert.deepEqual(farShift(1e6, "diag", 2100), [707700, 0, 707700]);
});

test("a head-on crash 1 km out stays within a millimetre of the origin run", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const rec = decodeRecording(new Uint8Array(readFileSync(new URL("./fixtures/collide-head-on.rcrd", import.meta.url))));
  const steps = 120;
  const rows = runLockstep(core, rec.lists, [shifted("far", farShift(1e3, "+x")), control(1)], { steps });
  const far = rows[1]!;
  assert.equal(far.rejected, 0);
  assert.equal(far.nanStep, -1);
  assert.ok(far.posMax < 1e-3, `far run strayed ${far.posMax} m`);
  assert.ok(far.renderMax < 1e-4, `render error ${far.renderMax} m at 1 km`);
  assert.ok(rows[2]!.posMax < 1e-4, `control strayed ${rows[2]!.posMax} m`);
});
