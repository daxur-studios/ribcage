/**
 * Plan 030, phases 30.1 to 30.3: surface loads (ABI 53), erosion and site restore (ABI 54) through
 * the packaged TypeScript API, in WebAssembly.
 *
 * - `CommandBatch.surfaceLoad` takes metres and rounds the radius to whole millimetres; a radius
 *   that rounds outside 1 mm to 1 km is rejected. A 1 m disk on the flat grid reaches 49 vertices.
 * - After the step, `World.groundChanged()` gives the moved vertices and the step's events hold one
 *   `ground-changed` (kind 29).
 * - Timing: 36 engines of 12 samples each, 432 loads a step, on the deform grid, against the same
 *   world stepping with none. Printed for the engineering record; the check only catches a
 *   runaway (over 10 ms a step for the loads).
 * - Erosion: `World.erosion()` reads the step's rows (the 80-byte layout), the `ground-changed`
 *   event carries the row count and the kilograms, and the scene of
 *   `core/tests/surface_load.rs::the_wasm_scene_hashes_as_native` hashes here as it does natively.
 * - Restore: `World.groundPatch()` then `World.restorePatch` onto a fresh grid gives the same bits.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, REJECTED } from "../src/commands.ts";
import { Core, EROSION_ROW_BYTES, EVENT_GROUND_CHANGED } from "../src/core.ts";
import { EVENT_NAMES } from "../src/events.ts";
import { EROSION_PRESETS, setErosionRow } from "../src/surface.ts";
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

/** `core/tests/surface_load.rs`: `WASM_SCENE_HASH`. */
const WASM_SCENE_HASH = 0xbbe5_19ed_0631_e90an;

/** `sand_world` of the Rust tests: one 200 m sand cell, the grid at (-16, -16), sand eroding. */
function erodingWorld(): World {
  const w = new World(core);
  const b = new CommandBatch();
  b.setTerrain(2, 2, -100, -100, 200, 0.8);
  b.setSurface(1, 5.0e6, 2.0e4, 0.55, 150e3, 0.5);
  b.surfaceCells(0, [1]);
  b.setDeformGrid(-16, -16);
  b.setErosion(1, 0.02, 1600, 5, 1e-6, 0.2);
  assert.equal(w.apply(b).rejected, 0);
  return w;
}

function sceneLoads(): CommandBatch {
  const b = new CommandBatch();
  b.surfaceLoad({ x: 0.3, y: 0, z: -0.2 }, { x: 2.0e5, y: -180e3 * Math.PI, z: -1.0e5 }, 1);
  b.surfaceLoad({ x: -1.1, y: 0, z: 0.6 }, { x: -3.0e5, y: 0, z: 0 }, 0.75);
  return b;
}

test("erosion rows, the event's kilograms and the native hash", () => {
  assert.equal(EROSION_ROW_BYTES, 80);
  const w = erodingWorld();
  let mass = 0;
  let rows = 0;
  for (let k = 0; k < 120; k++) {
    assert.equal(w.apply(sceneLoads()).rejected, 0);
    w.step();
    const table = w.erosion();
    const kg = table.reduce((s, r) => s + r.mass, 0);
    const ground = w.events().filter((e) => e.kind === EVENT_GROUND_CHANGED);
    if (table.length > 0) {
      assert.equal(ground.length, 1);
      assert.equal(ground[0]!.index, table.length);
      assert.equal(ground[0]!.value, kg);
    }
    for (let i = 1; i < table.length; i++) {
      const a = table[i - 1]!;
      const c = table[i]!;
      assert.ok(a.tileJ < c.tileJ || (a.tileJ === c.tileJ && (a.tileI < c.tileI || (a.tileI === c.tileI && a.material < c.material))), "rows in tile order");
    }
    for (const r of table) {
      assert.equal(r.material, 1);
      assert.ok(r.vertices >= 1 && r.vertices <= 16);
      assert.equal(r.mass, r.volume * 1600);
      const len = Math.hypot(r.throw.x, r.throw.y, r.throw.z);
      assert.ok(len === 0 || Math.abs(len - 1) < 1e-12);
    }
    mass += kg;
    rows += table.length;
  }
  const site = w.groundPatch()!;
  const gone = site.removed.reduce((s, x) => s + x * 0.0625 * 1600, 0);
  assert.ok(rows > 0 && mass > 0);
  assert.ok(Math.abs(mass - gone) <= 1e-9 * gone, `${mass} kg in the tables, ${gone} kg gone`);
  assert.equal(w.stateHash, WASM_SCENE_HASH);
  w.free();
});

test("a landing site comes back bit for bit through the package", () => {
  const w = erodingWorld();
  for (let k = 0; k < 15; k++) {
    w.apply(sceneLoads());
    w.step();
  }
  const site = w.groundPatch()!;
  assert.deepEqual([site.corner0, site.corner1, site.spacing, site.face], [-16, -16, 0.25, -1]);
  assert.ok(site.removed.some((x) => x > 0) && site.compaction.some((x) => x > 0));
  for (let v = 0; v < site.heights.length; v++) {
    assert.equal(site.heights[v], 0 - site.removed[v]! - site.compaction[v]!);
  }
  const hash = w.stateHash;
  const move = new CommandBatch();
  move.setDeformGrid(40, 40);
  move.setDeformGrid(-16, -16);
  assert.equal(w.apply(move).rejected, 0);
  assert.ok(w.groundPatch()!.heights.every((h) => h === 0));
  assert.equal(w.restorePatch(site), 0);
  const back = w.groundPatch()!;
  assert.deepEqual(back.heights, site.heights);
  assert.deepEqual(back.removed, site.removed);
  assert.deepEqual(back.compaction, site.compaction);
  assert.equal(w.stateHash, hash);
  // A depth past its material's limit is rejected and counted.
  const tooDeep = { removed: new Float64Array(128 * 128), compaction: new Float64Array(128 * 128) };
  tooDeep.removed[5] = 0.5;
  assert.equal(w.restorePatch(tooDeep), 1);
  w.free();
});

test("erosion presets and the bad rows", () => {
  const w = erodingWorld();
  const b = new CommandBatch();
  setErosionRow(b, 2, EROSION_PRESETS.regolith);
  setErosionRow(b, 3, EROSION_PRESETS.pad);
  b.setErosion(0, 0.1, 1500, 2, 1e-6, 0.3);
  b.setErosion(2, 0.1, 1500, 2, 1e-6, 1.5);
  b.patchCompaction(0, [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]);
  const r = w.apply(b);
  assert.deepEqual([...r.results].map((x) => x === REJECTED), [false, false, true, true, true]);
  w.free();
});
