/**
 * Plan 007, phase 7.4: the water surface through WebAssembly. The two commands pack as the core
 * reads them, the core and the TypeScript mirror (`src/water.ts`) agree to 1e-12 m on height and
 * to the same order on normal and velocity, refusals match, and a world with water repeats its hash.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CMD_ADD_WAVE, CMD_SET_WATER, CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { Water } from '../src/water.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

const LENGTHS = [20, 35, 60, 100];
const DIRS = [0, 0.7, 1.9, 3.0];

/** The four reference waves of `core/tests/water.rs`, with summed steepness * wavenumber * amplitude `sum`. */
function refWaves(sum: number): [number, number, number, number, number][] {
  return LENGTHS.map((l, i) => [Math.cos(DIRS[i]!), Math.sin(DIRS[i]!), l, sum / 4 / ((2 * Math.PI) / l), 1]);
}

function build(level: number, waves: [number, number, number, number, number][]): { batch: CommandBatch; mirror: Water } {
  const batch = new CommandBatch();
  const mirror = new Water();
  batch.setWater(level, 1025);
  mirror.set(level, 1025);
  for (const w of waves) {
    batch.addWave(...w);
    mirror.addWave(...w);
  }
  return { batch, mirror };
}

test('the water commands pack as the core reads them', () => {
  const b = new CommandBatch();
  b.setWater(2.5, 1000);
  b.addWave(1, 0, 30, 0.4, 0.8);
  const v = new DataView(b.bytes.buffer, b.bytes.byteOffset, b.bytes.byteLength);
  assert.equal(b.count, 2);
  assert.equal(v.getUint32(0, true), CMD_SET_WATER);
  assert.equal(v.getFloat64(16, true), 2.5);
  assert.equal(v.getFloat64(24, true), 1000);
  assert.equal(v.getUint32(64, true), CMD_ADD_WAVE);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => v.getFloat64(80 + i * 8, true)), [1, 0, 30, 0.4, 0.8]);
});

test('the core and the TypeScript mirror agree on the surface', async () => {
  const core = await loadCore();
  for (const sum of [0.3, 0.6, 0.9]) {
    const { batch, mirror } = build(1.5, refWaves(sum));
    const world = new World(core);
    const res = world.apply(batch);
    assert.equal(res.rejected, 0);
    // Step the world so the step count is not zero, then compare at that step.
    for (let s = 0; s < 123; s++) world.step();
    for (const [x, z, depth] of [[0, 0, 0], [13.7, -4.2, 0], [-80, 55.5, 2], [250, 30, 40]] as const) {
      const c = world.waterSample(x, z, depth);
      const t = mirror.sample(x, z, depth, 123);
      assert.ok(Math.abs(c.height - t.height) < 1e-12, `height ${c.height} vs ${t.height}`);
      for (let i = 0; i < 3; i++) {
        assert.ok(Math.abs(c.normal[i]! - t.normal[i]!) < 1e-12);
        assert.ok(Math.abs(c.velocity[i]! - t.velocity[i]!) < 1e-12);
      }
    }
    world.free();
  }
});

test('far from the origin the core and the mirror agree and stay finite (phase 15.5)', async () => {
  const core = await loadCore();
  const { batch, mirror } = build(0, refWaves(0.9));
  const world = new World(core);
  assert.equal(world.apply(batch).rejected, 0);
  for (let s = 0; s < 37; s++) world.step();
  for (const d of [4e6, 1e7, -1e7, 1e9]) {
    for (const [x, z] of [[d + 0.31, -0.17], [13.7, d], [d, d]] as const) {
      const c = world.waterSample(x, z, 1);
      const t = mirror.sample(x, z, 1, 37);
      assert.ok(Number.isFinite(c.height), `core height at ${x}, ${z}`);
      assert.ok(Math.abs(c.height - t.height) < 1e-12, `height ${c.height} vs ${t.height} at ${x}, ${z}`);
    }
  }
  world.free();
});

test('the mirror refuses what the core refuses', async () => {
  const core = await loadCore();
  const k = (2 * Math.PI) / 30;
  const waves: [number, number, number, number, number][] = [
    [1, 0, 30, 0.2 / k, 1],
    [0, 0, 30, 0.1, 1], // no direction
    [1, 0, -5, 0.1, 1], // negative wavelength
    [1, 0, 30, -0.1, 1], // negative amplitude
    [1, 0, 0.001, 0, 1], // period under two steps
    [1, 0, 30, 0.8 / k, 1], // fold sum over 0.9
    [0, 1, 30, 0.7 / k, 1], // exactly fills the limit
    [0, 1, 40, 0, 0],
    [0, 1, 40, 0, 0],
    [0, 1, 40, 0, 0], // fifth wave
  ];
  const { batch, mirror } = build(0, waves);
  const world = new World(core);
  const res = world.apply(batch);
  assert.equal(res.rejected, 6); // the five bad ones and the fifth wave
  assert.equal(mirror.waves.length, 4);
  world.free();
  // A wave before any water is refused by both.
  const early = new CommandBatch();
  early.addWave(1, 0, 30, 0.1, 1);
  const w2 = new World(core);
  assert.equal(w2.apply(early).rejected, 1);
  assert.equal(new Water().addWave(1, 0, 30, 0.1, 1), false);
  assert.ok(Number.isNaN(w2.waterSample(0, 0, 0).height));
  w2.free();
});

test('a world with water repeats its hash and differs from one without', async () => {
  const core = await loadCore();
  const run = (withWater: boolean): bigint => {
    const world = new World(core);
    if (withWater) world.apply(build(0, refWaves(0.6)).batch);
    for (let s = 0; s < 30; s++) world.step();
    const h = world.stateHash;
    world.free();
    return h;
  };
  assert.equal(run(true), run(true));
  assert.notEqual(run(true), run(false));
});
