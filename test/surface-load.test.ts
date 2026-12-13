/**
 * Plan 030, phase 30.1: surface loads through the packaged TypeScript API (ABI 53), in WebAssembly.
 *
 * - `CommandBatch.surfaceLoad` takes metres and rounds the radius to whole millimetres; a radius
 *   that rounds outside 1 mm to 1 km is rejected. A 1 m disk on the flat grid reaches 49 vertices.
 * - After the step, `World.groundChanged()` gives the moved vertices and the step's events hold one
 *   `ground-changed` (kind 29).
 * - Timing: 36 engines of 12 samples each, 432 loads a step, on the deform grid, against the same
 *   world stepping with none. Printed for the engineering record; the check only catches a
 *   runaway (over 10 ms a step for the loads).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, REJECTED } from "../src/commands.ts";
import { Core, EVENT_GROUND_CHANGED } from "../src/core.ts";
import { EVENT_NAMES } from "../src/events.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

/** Flat sand, 65 × 65 heights at 0.5 m from (-16, -16), the deform grid at that corner. */
function sandWorld(): World {
  const w = new World(core);
  const b = new CommandBatch();
  b.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  b.setSurface(1, 5.0e6, 2.0e4, 0.55, 150e3, 0.5);
  b.allSurfaceCells(new Array<number>(64 * 64).fill(1));
  b.setDeformGrid(-16, -16);
  assert.equal(w.apply(b).rejected, 0);
  return w;
}

const down = (n: number) => ({ x: 0, y: -n, z: 0 });
const ORIGIN = { x: 0, y: 0, z: 0 };

test("a load presses the grid and the world reports what moved", () => {
  const w = sandWorld();
  const b = new CommandBatch();
  b.surfaceLoad(ORIGIN, down(180e3 * Math.PI), 1);
  const r = w.apply(b);
  assert.equal(r.rejected, 0);
  assert.equal(r.results[0], 49);
  assert.equal(w.groundChanged(), null);
  w.step();
  assert.deepEqual(w.groundChanged(), { i0: 60, j0: 60, i1: 68, j1: 68 });
  const ground = w.events().filter((e) => e.kind === EVENT_GROUND_CHANGED);
  assert.equal(ground.length, 1);
  assert.equal(EVENT_NAMES[EVENT_GROUND_CHANGED], "ground-changed");
  const g = w.deformGrid()!;
  assert.ok(g.heights[64 + 64 * 128]! < -0.04);
  w.step();
  assert.equal(w.groundChanged(), null);
  w.free();
});

test("the radius is rounded to whole millimetres and checked", () => {
  const w = sandWorld();
  const b = new CommandBatch();
  b.surfaceLoad(ORIGIN, down(1e5), 0.0004); // rounds to 0
  b.surfaceLoad(ORIGIN, down(1e5), 1000.0004); // rounds to 1 km: accepted
  b.surfaceLoad(ORIGIN, down(1e5), 1000.001);
  b.surfaceLoad(ORIGIN, down(1e5), Number.NaN);
  b.surfaceLoad({ x: Number.NaN, y: 0, z: 0 }, down(1e5), 1);
  const r = w.apply(b);
  assert.deepEqual([...r.results].map((x) => x === REJECTED), [true, false, true, true, true]);
  w.free();
});

test("432 loads a step (36 engines × 12 samples) in WebAssembly", () => {
  const STEPS = 120;
  const batchFor = (): CommandBatch => {
    const b = new CommandBatch();
    for (let e = 0; e < 36; e++) {
      const cx = -12.5 + 5 * (e % 6);
      const cz = -12.5 + 5 * Math.floor(e / 6);
      for (let s = 0; s < 12; s++) {
        const a = (2 * Math.PI * s) / 12;
        b.surfaceLoad({ x: cx + 0.8 * Math.cos(a), y: 0, z: cz + 0.8 * Math.sin(a) }, { x: 0.05 * Math.cos(a) * 1e5, y: -1e5, z: 0 }, 0.5);
      }
    }
    return b;
  };
  const time = (loads: boolean): number => {
    const w = sandWorld();
    const t0 = performance.now();
    for (let k = 0; k < STEPS; k++) {
      if (loads) assert.equal(w.apply(batchFor()).rejected, 0);
      w.step();
    }
    const ms = (performance.now() - t0) / STEPS;
    if (loads) assert.ok(w.deformGrid()!.heights.some((h) => h < 0), "the loads should have pressed");
    w.free();
    return ms;
  };
  time(true); // warm up
  const none = time(false);
  const with432 = time(true);
  const extra = with432 - none;
  console.log(`surface loads: ${with432.toFixed(3)} ms a step with 432 loads, ${none.toFixed(3)} ms with none, ${extra.toFixed(3)} ms for the loads (batch building included)`);
  assert.ok(extra < 10, `432 loads cost ${extra} ms a step`);
});
