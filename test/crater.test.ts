/**
 * Plan 022, phase 22.3b: craters (ABI 59) through the packaged TypeScript API, in WebAssembly.
 *
 * - `setCraterRow` with the sand preset, then a 100 kg blast on flat sand: the grid's centre goes
 *   down by the law's depth (0.710 m), the step reports what moved, and the erosion rows carry the
 *   dug soil (the bowl, `π R² D / 2` = 2.25 m³, times 1600 kg/m³) with the `ground-changed` event
 *   holding their count and kilograms.
 * - The same blast with no crater row leaves the ground as it was.
 * - Bad rows are rejected.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, REJECTED } from '../src/commands.ts';
import { Core, EVENT_GROUND_CHANGED } from '../src/core.ts';
import { CRATER_PRESETS, setCraterRow } from '../src/surface.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

/** 100 kg at the surface in dry ground: radius 0.3568·100^0.3, depth half of it. */
const R = 0.3568 * Math.exp(0.3 * Math.log(100));
const D = 0.5 * R;
const CENTRE = 64 + 64 * 128;

/** Flat sand, 65 × 65 heights at 0.5 m from (-16, -16), the deform grid at that corner. */
function sandWorld(crater: boolean): World {
  const w = new World(core);
  const b = new CommandBatch();
  b.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  b.setSurface(1, 5.0e6, 2.0e4, 0.55, 150e3, 0.5);
  b.allSurfaceCells(new Array<number>(64 * 64).fill(1));
  b.setDeformGrid(-16, -16);
  if (crater) setCraterRow(b, 1, CRATER_PRESETS.sand);
  assert.equal(w.apply(b).rejected, 0);
  return w;
}

function blastAtOrigin(w: World): void {
  const b = new CommandBatch();
  b.blast(0, 0, 0, 100, 30);
  assert.equal(w.apply(b).rejected, 0);
  w.step();
}

test('a 100 kg blast on sand digs the stated bowl', () => {
  const w = sandWorld(true);
  blastAtOrigin(w);
  const g = w.deformGrid()!;
  assert.ok(Math.abs(g.heights[CENTRE]! + D) < 1e-3, `the centre is at ${g.heights[CENTRE]} m, the law gives ${-D}`);
  assert.ok(w.groundChanged() !== null);
  const rows = w.erosion();
  const volume = rows.reduce((s, r) => s + r.volume, 0);
  const mass = rows.reduce((s, r) => s + r.mass, 0);
  const bowl = (Math.PI * R * R * D) / 2;
  assert.ok(Math.abs(volume / bowl - 1) < 0.05, `${volume} m³ dug, the bowl holds ${bowl}`);
  assert.ok(Math.abs(mass - 1600 * volume) < 1e-6 * mass);
  const ev = w.events().filter((e) => e.kind === EVENT_GROUND_CHANGED);
  assert.equal(ev.length, 1);
  assert.equal(ev[0]!.index, rows.length);
  assert.ok(Math.abs(ev[0]!.value - mass) < 1e-6 * mass);
  w.free();
});

test('no crater row, no crater', () => {
  const w = sandWorld(false);
  blastAtOrigin(w);
  assert.equal(w.deformGrid()!.heights[CENTRE], 0);
  assert.equal(w.erosion().length, 0);
  assert.equal(w.groundChanged(), null);
  w.free();
});

test('bad crater rows are rejected', () => {
  const w = sandWorld(false);
  const b = new CommandBatch();
  b.setCrater(0, 0.36, 0.5, 100, 1600);
  b.setCrater(8, 0.36, 0.5, 100, 1600);
  b.setCrater(1, Number.NaN, 0.5, 100, 1600);
  b.setCrater(1, 0.36, -1, 100, 1600);
  b.setCrater(7, 0.36, 0.5, 100, 1600);
  const r = w.apply(b);
  assert.deepEqual([...r.results].map((x) => x === REJECTED), [true, true, true, true, false]);
  w.free();
});
