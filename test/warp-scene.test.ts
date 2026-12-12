/**
 * Purpose: plan 025, phase 25.6: the craft page's Warp scene, run headless on a real `World`
 * exactly as the page runs it (the same command lists per step). The hopper arrives off rails,
 * a Warp button packs it, the page's rails carry it along its arc to the 90 km floor, and it
 * unpacks live there.
 * Value: the rails round trip the roadmap asks for, on the scene the video shows: the core holds
 * the packed shape to rounding, the unpacked velocity is the arc's, and unpacking breaks nothing.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN, Core } from '../src/core.ts';
import { GRAVITY } from '../src/design.ts';
import { World } from '../src/world.ts';
import { WARP_FLOOR, WARP_LAUNCH, warpScenario } from '../src/warp-scene.ts';

const hopper = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const wasm = () => new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

const broken = (w: World): number => {
  let n = 0;
  for (const f of w.snapshot().beams.flags) if (f & BEAM_BROKEN) n++;
  return n;
};

test('the Warp scene: arrives off rails, warps at 1000× to the floor, unpacks on its arc', async () => {
  const core = await Core.load(wasm());
  const world = new World(core);
  const s = warpScenario(hopper);
  assert.equal(world.apply(s.flight.setup).rejected, 0);
  s.bind!(world);
  const PRESS = 20;
  let packedSteps = 0;
  let unpackedAt = -1;
  let brokenAtUnpack = 0;
  let lineOnRails = '';
  for (let step = 0; step < 200; step++) {
    const batch = new CommandBatch();
    if (step === PRESS) s.mech!.press(batch, 'warp1000', step);
    const raw = s.raw!(step);
    if (raw) {
      // Every command of the scene's own list is taken (a refused move reports a 0, not a rejection).
      const r = world.apply(CommandBatch.fromBytes(raw));
      assert.equal(r.rejected, 0, `step ${step} refused commands`);
      assert.ok(Object.values(r.results).every((x) => x !== 0), `step ${step}: ${JSON.stringify(r.results)}`);
    }
    if (step === 3) {
      // Off rails: live, rising at the arrival speed less a few steps of gravity (and a little air).
      const p = world.vesselProps(world.vessels().nodeVessel[0]!);
      const vy = p.momentum[1] / p.mass;
      assert.ok(Math.abs(vy - (WARP_LAUNCH[1] - 3 * GRAVITY / 60)) < 2, `arrival speed ${vy}`);
    }
    world.step();
    if (world.packed().length > 0) {
      packedSteps++;
      lineOnRails = s.warp!.line();
    } else if (packedSteps > 0 && unpackedAt < 0) {
      unpackedAt = step;
      brokenAtUnpack = broken(world);
    }
  }
  assert.ok(packedSteps > 5, `packed for ${packedSteps} steps`);
  assert.ok(unpackedAt > 0, 'it unpacked at the floor');
  // The shape on rails: every beam's length held to rounding while the core carried it up 100 km and back.
  const gap = Number(/shape held to ([0-9.e+-]+) m/.exec(lineOnRails)?.[1]);
  assert.ok(gap < 1e-6, `shape gap ${gap} m (${lineOnRails})`);
  // Unpacked on the arc: falling, near the floor, at the arc's speed for that height.
  const line = s.warp!.line();
  const at = Number(/unpacked<\/b> at ([0-9.]+) km/.exec(line)?.[1]);
  assert.ok(Math.abs(at * 1000 - WARP_FLOOR) < 200, `unpacked at ${at} km (${line})`);
  const e = /energy per kg at pack ([0-9.]+) MJ, now ([0-9.]+) MJ/.exec(line);
  assert.ok(e, line);
  // Air takes a little after the unpack; the core must never add any.
  assert.ok(Number(e[2]) <= Number(e[1]) + 1e-3, `energy grew: ${line}`);
  assert.ok(Number(e[1]) - Number(e[2]) < 0.05, `energy lost too fast: ${line}`);
  assert.equal(broken(world) - brokenAtUnpack, 0, 'beams broke after the unpack');
  world.free();
});
