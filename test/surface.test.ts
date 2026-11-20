/**
 * Plan 007, phase 7.1: ground materials through WebAssembly. The ids pack as the core reads them,
 * the hopper dropped on each ground uses the substeps it uses on rock, and the same drop twice
 * gives the same hash.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CELLS_PER_RECORD, CMD_SURFACE_CELLS, CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { PAD, prepareDrop } from '../src/landing.ts';
import { coverWith, SOFT_GROUNDS } from '../src/surface.ts';
import { landingField } from '../src/terrain.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

test('cell ids pack as base-8 digits, 16 to a number', () => {
  const ids = Array.from({ length: 40 }, (_, k) => (k * 5) % 8);
  const b = new CommandBatch();
  b.surfaceCells(3, ids);
  const v = new DataView(b.bytes.buffer, b.bytes.byteOffset, b.bytes.byteLength);
  assert.equal(v.getUint32(0, true), CMD_SURFACE_CELLS);
  assert.equal(v.getUint32(4, true), 3);
  assert.equal(v.getUint32(8, true), 40);
  for (let n = 0; n < 6; n++) {
    let x = v.getFloat64(16 + n * 8, true);
    assert.ok(Number.isInteger(x) && x < 2 ** 48);
    for (let d = 0; d < 16; d++) {
      const k = n * 16 + d;
      assert.equal(x % 8, k < ids.length ? ids[k] : 0, `id ${k}`);
      x = Math.floor(x / 8);
    }
  }
  assert.throws(() => b.surfaceCells(0, [8]), RangeError);
  assert.throws(() => b.surfaceCells(0, [1.5]), RangeError);
  const all = new CommandBatch();
  all.allSurfaceCells(new Uint8Array(2 * CELLS_PER_RECORD + 1));
  assert.equal(all.count, 3);
});

/**
 * Drops the hopper at 4 m/s onto the landing field, its cells all `row` (0: rock), for 3 s.
 * `sleeping` off compares the substep rule alone: a sleeping island steps at the minimum, and
 * soft ground lets the hopper settle, and so sleep, on its own schedule.
 */
function drop(core: Core, row: number, sleeping = true): { substeps: number[]; hash: bigint; rejected: number } {
  const field = landingField();
  const flight = prepareDrop(HOPPER, PAD, 4, field, { sleeping });
  const world = new World(core);
  world.apply(flight.setup);
  const ground = new CommandBatch();
  if (row > 0) coverWith(ground, field, row, SOFT_GROUNDS[row - 1]!);
  const rejected = world.apply(ground).rejected;
  const substeps: number[] = [];
  for (let s = 0; s < 180; s++) substeps.push(world.step());
  const hash = world.stateHash;
  world.free();
  return { substeps, hash, rejected };
}

test('the hopper uses the same substeps on every ground, and repeats its hash', async () => {
  const core = await loadCore();
  const rock = drop(core, 0, false);
  for (let row = 1; row <= SOFT_GROUNDS.length; row++) {
    const name = SOFT_GROUNDS[row - 1]!.name;
    const awake = drop(core, row, false);
    assert.equal(awake.rejected, 0);
    assert.deepEqual(awake.substeps, rock.substeps, name);
    const a = drop(core, row);
    assert.equal(drop(core, row).hash, a.hash, name);
    assert.notEqual(a.hash, rock.hash, name);
  }
});
