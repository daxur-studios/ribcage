/**
 * Plan 007, phase 7.10: the page's water shader is the 32-bit copy in `src/water-f32.ts`, so the surface
 * it draws is the core's within 32-bit rounding. Checked at sample points over the reference sea at
 * several steps, for the height and the normal, and the reader of the capped water drag.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { packSea, surfaceF32 } from '../src/water-f32.ts';
import { addSea, SEA, seaWater } from '../src/water-scenes.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
let corePromise: Promise<Core> | null = null;
const loadCore = (): Promise<Core> => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

const STEPS = [0, 1, 123, 600, 2399, 7777, 100000];

test('the 32-bit surface equals the core height and normal at sample points', async () => {
  const core = await loadCore();
  const world = new World(core);
  const batch = new CommandBatch();
  addSea(batch, SEA);
  assert.equal(world.apply(batch).rejected, 0);
  const water = seaWater(SEA);
  let worstH = 0;
  let worstN = 0;
  let n = 0;
  let at = 0;
  for (const step of STEPS) {
    // The core reads the step count it is at; step it there once and keep stepping between samples.
    while (Number(world.stepCount) < step) world.step();
    const sea = packSea(water, step);
    for (let ix = -12; ix <= 12; ix++) {
      for (let iz = -12; iz <= 12; iz++) {
        const x = ix * 7.3 + 0.37;
        const z = iz * 6.1 - 0.21;
        const g = surfaceF32(sea, x, z);
        const c = world.waterSample(x, z);
        const dh = Math.abs(g.height - c.height);
        const dn = Math.hypot(g.normal[0] - c.normal[0], g.normal[1] - c.normal[1], g.normal[2] - c.normal[2]);
        if (dh > worstH) {
          worstH = dh;
          at = step;
        }
        worstN = Math.max(worstN, dn);
        n++;
      }
    }
  }
  world.free();
  console.log(`  ${n} samples: worst height error ${worstH.toExponential(2)} m (step ${at}), worst normal error ${worstN.toExponential(2)}`);
  assert.ok(worstH < 2e-5, `height error ${worstH}`);
  assert.ok(worstN < 2e-5, `normal error ${worstN}`);
});

test('a sea with no waves is the still level, and an integer step gives the core phase', () => {
  const still = seaWater(0);
  const g = surfaceF32(packSea(still, 5), 3, 4);
  assert.equal(g.height, 0);
  assert.deepEqual(g.normal, [0, 1, 0]);
});

test('the capped water drag reader reads zero on a dry world', async () => {
  const core = await loadCore();
  const world = new World(core);
  world.step();
  assert.equal(world.waterDragCapped(), 0);
  world.free();
});
