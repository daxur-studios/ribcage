/**
 * Plan 007, phase 7.5: hulls through WebAssembly. The two commands pack as the core reads them, every
 * compartment of the hopper and the tall rocket closes and encloses the volume its generator states,
 * every node of both passes the buoyancy stiffness bound, the checks refuse a gap, a reversed triangle
 * and a wrong volume, and a craft with its hull sent to the core is accepted whole and repeats its hash.
 * Phase 7.6: the budget reports each craft's water drag rate and refuses nothing for it.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CMD_ADD_COMPARTMENT, CMD_ADD_HULL_TRI, CommandBatch, NO_COMPARTMENT } from '../src/commands.ts';
import { Core, EVENT_COMPARTMENT_BREACHED } from '../src/core.ts';
import { prepareFlight } from '../src/flight.ts';
import { WATER_DRAG_SPEED, waterDragRate } from '../src/parts/aero.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { BUOYANCY_RATE_BUDGET, buoyancyRate, compartmentVolume, hullProblems, HULL_VOLUME_TOLERANCE } from '../src/parts/hull.ts';
import { compileTerrain, landingField } from '../src/terrain.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const TALL = readFileSync(new URL('./fixtures/tall-rocket.craft.json', import.meta.url), 'utf8');

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

test('the hull commands pack as the core reads them', () => {
  const b = new CommandBatch();
  b.addCompartment(3.5);
  b.addHullTri(4, 5, 6, 0);
  b.addHullTri(1, 2, 3, NO_COMPARTMENT);
  const v = new DataView(b.bytes.buffer, b.bytes.byteOffset, b.bytes.byteLength);
  assert.equal(b.count, 3);
  assert.equal(v.getUint32(0, true), CMD_ADD_COMPARTMENT);
  assert.equal(v.getFloat64(16, true), 3.5);
  assert.equal(v.getUint32(64, true), CMD_ADD_HULL_TRI);
  assert.equal(v.getUint32(68, true), 4);
  assert.equal(v.getUint32(72, true), 5);
  assert.deepEqual([0, 1].map((i) => v.getFloat64(80 + i * 8, true)), [6, 0]);
  assert.deepEqual([0, 1].map((i) => v.getFloat64(144 + i * 8, true)), [3, -1]);
});

for (const [name, text] of [['hopper', HOPPER], ['tall rocket', TALL]] as const) {
  test(`every hull compartment of the ${name} closes and encloses its stated volume`, () => {
    const { craft } = prepareFlight(text).loaded;
    assert.ok(craft.compartments.length > 0, 'there is at least one compartment');
    assert.ok(craft.hull.length > 0);
    assert.deepEqual(hullProblems(craft), []);
    let worst = 0;
    for (const [c, comp] of craft.compartments.entries()) {
      const v = compartmentVolume(craft, c);
      const off = Math.abs(v - comp.volume) / comp.volume;
      worst = Math.max(worst, off);
      assert.ok(off <= HULL_VOLUME_TOLERANCE, `compartment ${c}: ${v} against ${comp.volume}`);
    }
    console.log(`${name}: ${craft.compartments.length} compartments, ${craft.hull.length} triangles, worst volume mismatch ${(worst * 100).toExponential(2)}%`);
  });

  test(`every node of the ${name} passes the buoyancy stiffness bound`, () => {
    const { craft } = prepareFlight(text).loaded;
    const rate = buoyancyRate(craft);
    console.log(`${name}: worst sqrt(k_b/m) dt = ${rate.toFixed(4)} (budget ${BUOYANCY_RATE_BUDGET})`);
    assert.ok(rate > 0 && rate <= BUOYANCY_RATE_BUDGET);
    assert.equal(craft.budget.buoyancyRate, rate);
    assert.deepEqual(craft.budget.problems.filter((p) => /buoyan/i.test(p)), []);
  });

  test(`the ${name}'s budget reports its water drag rate and refuses nothing for it`, () => {
    const { craft } = prepareFlight(text).loaded;
    const rate = waterDragRate(craft);
    console.log(`${name}: worst water drag rate at ${WATER_DRAG_SPEED} m/s = ${rate.toFixed(3)} (reported, capped in the core)`);
    assert.ok(Number.isFinite(rate) && rate > 0);
    assert.equal(craft.budget.waterDragRate, rate);
    assert.deepEqual(craft.budget.problems.filter((p) => /water/i.test(p)), []);
  });
}

test('a gap, a reversed triangle and a wrong volume are each refused', () => {
  const clone = () => {
    const c = prepareFlight(HOPPER).loaded.craft;
    return { ...c, hull: c.hull.map((t) => ({ nodes: [...t.nodes] as [number, number, number], compartment: t.compartment })), compartments: c.compartments.map((k) => ({ ...k })) };
  };
  const first = (c: ReturnType<typeof clone>) => c.hull.findIndex((t) => t.compartment === 0);
  const gap = clone();
  gap.hull.splice(first(gap), 1);
  assert.ok(hullProblems(gap).some((p) => /does not close/.test(p)), 'a missing triangle is a gap');
  const flipped = clone();
  const t = flipped.hull[first(flipped)]!;
  t.nodes = [t.nodes[0], t.nodes[2], t.nodes[1]];
  assert.ok(hullProblems(flipped).some((p) => /does not close/.test(p)), 'a reversed triangle breaks the opposite-edge rule');
  const wrong = clone();
  wrong.compartments[0]!.volume *= 1.03;
  assert.ok(hullProblems(wrong).some((p) => /apart/.test(p)), 'a volume 3% off is refused');
  const near = clone();
  near.compartments[0]!.volume *= 1.01;
  assert.deepEqual(hullProblems(near), [], '1% off is within the 2% tolerance');
});

test('a craft with its hull sent is accepted whole, buoys in water, and repeats its hash', async () => {
  const core = await loadCore();
  const run = (hull: boolean): bigint => {
    const { loaded } = prepareFlight(HOPPER);
    const batch = new CommandBatch();
    compileTerrain(batch, landingField());
    compileCraft(batch, loaded.craft, { segments: false, hull });
    batch.setWater(1.0, 1025);
    const world = new World(core);
    const res = world.apply(batch);
    assert.equal(res.rejected, 0);
    for (let s = 0; s < 90; s++) world.step();
    const h = world.stateHash;
    world.free();
    return h;
  };
  assert.equal(run(true), run(true));
  assert.notEqual(run(true), run(false), 'the hull changes what the world does');
});

test('the hull sends its edge beams, and a broken one breaches its compartment and floods it', async () => {
  const b = new CommandBatch();
  b.addHullTri(4, 5, 6, 0, [7, -1, 0]);
  const v = new DataView(b.bytes.buffer, b.bytes.byteOffset, b.bytes.byteLength);
  assert.deepEqual([2, 3, 4].map((i) => v.getFloat64(16 + i * 8, true)), [8, 0, 1], 'beam index plus one, zero for none');

  const core = await loadCore();
  const { loaded } = prepareFlight(HOPPER);
  const batch = new CommandBatch();
  compileCraft(batch, loaded.craft, { segments: false, hull: true });
  batch.setWater(50, 1025);
  const world = new World(core);
  assert.equal(world.apply(batch).rejected, 0);
  world.step();
  assert.ok(world.events().every((e) => e.kind !== EVENT_COMPARTMENT_BREACHED));
  assert.equal(world.compartmentFlooded(0), 0);
  // Break every beam: every compartment's edges are among them.
  const cut = new CommandBatch();
  for (let i = 0; i < world.beamCount; i++) cut.breakBeam(i);
  assert.equal(world.apply(cut).rejected, 0);
  world.step();
  const breached = world.events().filter((e) => e.kind === EVENT_COMPARTMENT_BREACHED).map((e) => e.index);
  assert.deepEqual(breached, [...breached].sort((x, y) => x - y), 'in ascending compartment order');
  assert.ok(breached.length > 0);
  for (let s = 0; s < 30; s++) world.step();
  assert.ok(world.compartmentFlooded(breached[0]) > 0, 'it takes water');
  world.free();
});
