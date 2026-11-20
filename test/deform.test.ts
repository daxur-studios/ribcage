/**
 * Plan 007, phase 7.2: the deformable grid through WebAssembly. The two commands pack as the core
 * reads them, a bad placement is rejected, and the same sinking run twice gives the same hash,
 * which differs from the run without a grid.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CMD_MOVE_DEFORM_GRID,
  CMD_SET_DEFORM_GRID,
  CommandBatch,
  DEFORM_GRID_CELL,
  DEFORM_GRID_N,
} from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

test('the grid commands pack as the core reads them', () => {
  assert.equal(DEFORM_GRID_N, 128);
  assert.equal(DEFORM_GRID_CELL, 0.25);
  const b = new CommandBatch();
  b.setDeformGrid(-16, 7.75);
  b.moveDeformGrid(8, -5);
  const v = new DataView(b.bytes.buffer, b.bytes.byteOffset, b.bytes.byteLength);
  assert.equal(b.count, 2);
  assert.equal(v.getUint32(0, true), CMD_SET_DEFORM_GRID);
  assert.equal(v.getFloat64(16, true), -16);
  assert.equal(v.getFloat64(24, true), 7.75);
  assert.equal(v.getUint32(64, true), CMD_MOVE_DEFORM_GRID);
  assert.equal(v.getFloat64(80, true), 8);
  assert.equal(v.getFloat64(88, true), -5);
});

/** Snow on one 200 m cell, a 2 t ball of 0.4 m dropped from 0.3 m, 4 s. Returns the hash. */
function sink(core: Core, withGrid: boolean): { hash: bigint; rejected: number } {
  const world = new World(core);
  const setup = new CommandBatch();
  setup.setTerrain(2, 2, -100, -100, 200, 0.8);
  setup.setSurface(1, 5e5, 1e4, 0.15, 20e3, 1.5);
  setup.surfaceCells(0, [1]);
  if (withGrid) setup.setDeformGrid(-16, -16);
  setup.addNode(0, 0.7, 0, 1 / 2000, 0.4);
  const rejected = world.apply(setup).rejected;
  for (let s = 0; s < 240; s++) world.step();
  const hash = world.stateHash;
  world.free();
  return { hash, rejected };
}

test('the sinking run repeats its hash, and differs from the run without a grid', async () => {
  const core = await loadCore();
  const a = sink(core, true);
  assert.equal(a.rejected, 0);
  assert.equal(sink(core, true).hash, a.hash);
  assert.notEqual(sink(core, false).hash, a.hash);
});

test('a grid off the lattice or outside the terrain is rejected', async () => {
  const core = await loadCore();
  const world = new World(core);
  const b = new CommandBatch();
  b.setTerrain(2, 2, -100, -100, 200, 0.8);
  b.setDeformGrid(-16.1, 0); // off the 0.25 m lattice
  b.setDeformGrid(80, 0); // runs off the terrain
  b.setDeformGrid(-16, -16);
  b.moveDeformGrid(0.5, 0); // not whole cells
  b.moveDeformGrid(2, 3);
  assert.equal(world.apply(b).rejected, 3);
  world.free();
});
