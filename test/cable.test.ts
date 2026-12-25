/**
 * Plan 034: a cable (src/parts/cable.ts) is one physical thing. Wind bows it by the textbook
 * amount, and gusts, engine streams, water and blasts push it with no code of their own.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN, Core } from '../src/core.ts';
import { addCable, addLineDrag, CABLE_CD, CABLE_MATERIALS, cableSpec, type CableMaterialId, type CableParts, type CableStringing } from '../src/parts/cable.ts';
import { World } from '../src/world.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const G = 9.81, RHO = 1.225;

/** A cable along x between two fixed ends at height 50, with `air` set before it settles. */
function strung(lengthM: number, options: CableStringing, material: CableMaterialId = 'steel', air?: (b: CommandBatch, firstFree: number) => void) {
  const world = new World(core), batch = new CommandBatch(), spec = cableSpec(material, 0.05);
  const ends = [[0, 50, 0], [lengthM, 50, 0]] as const;
  for (const [x, y, z] of ends) batch.addNode(x, y, z, 0, 0);
  const cable = addCable(batch, { nodes: 2, beams: 0, elements: 0 }, { node: 0, at: ends[0] }, { node: 1, at: ends[1] }, spec, options);
  air?.(batch, cable.next.nodes);
  assert.equal(world.apply(batch).rejected, 0);
  assert.equal(world.beamCount, cable.next.beams);
  return { world, cable, spec };
}
const middle = (world: World, cable: CableParts) => {
  const n = 3 * cable.nodes[cable.segments / 2]!;
  return [...world.positions().slice(n, n + 3)] as [number, number, number];
};

test('a crosswind bows a cable by w L² / 8 T, so a long or loose one far more', () => {
  const wind = 20;
  // A stiff rope reads about a tenth over theory, in sag as in bow: the solver leaves a light, stiff
  // chain that much under its full pull. It is a trait of rope beams, not of the wind.
  const cases = [['nylon', 100, 0.95, 0.05], ['nylon', 200, 0.95, 0.05], ['steel', 100, 0.999, 0.15]] as const;
  const bows = cases.map(([material, length, slack, within]) => {
    const { world, cable, spec } = strung(length, { segments: 20, slack, damping: 1e4 }, material, (b) => b.setAir(RHO, 0, [0, 0, wind], 340));
    let y = 0, bow = 0, run = 0;
    const steps = 1800, last = 1200;
    for (let i = 0; i < steps; i++) {
      world.step();
      if (i < steps - last) continue;
      const p = world.positions(), m = 3 * cable.nodes[cable.segments / 2]!;
      y += p[m + 1]! / last;
      bow += p[m + 2]! / last;
      for (let k = 0; k < cable.segments; k++) {
        const a = 3 * cable.nodes[k]!, b = 3 * cable.nodes[k + 1]!;
        run += Math.hypot(p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!) / last;
      }
    }
    world.free();
    const tension = (run / (length * slack) - 1) * spec.stiffnessN;
    const side = 0.5 * RHO * CABLE_CD * spec.diameterM * wind * wind;
    const expected = side * length ** 2 / (8 * tension);
    console.log(`${material} ${length} m: bow ${bow.toFixed(3)} m, theory ${expected.toFixed(3)} m, sag ${(50 - y).toFixed(3)} m, tension ${(tension / 1000).toFixed(0)} kN`);
    assert.ok(Math.abs(bow / expected - 1) < within, `bow ${bow} against ${expected}`);
    // Weight and wind load the same line, so sag and bow keep the ratio of the two loads.
    assert.ok(Math.abs((50 - y) / bow / (spec.kgPerM * G / side) - 1) < 0.02);
    return bow;
  });
  assert.ok(Math.abs(bows[1]! / bows[0]! - 4) < 0.2, `${bows}`);
});

test('wind along a cable does not push it', () => {
  const force = (wind: [number, number, number]) => {
    const { world } = strung(100, { segments: 10 }, 'steel', (b) => b.setAir(RHO, 0, wind, 340));
    world.step();
    const f = Math.hypot(...world.aero().force.slice(0, 3));
    world.free();
    return f;
  };
  const full = 0.5 * RHO * CABLE_CD * 0.05 * 10;
  assert.ok(force([1, 0, 0]) < 0.001 * full);
  assert.ok(Math.abs(force([0, 0, 1]) / full - 1) < 0.01);
});

test('gusts, storms, engine streams, water and blasts all push it', () => {
  const still = (b: CommandBatch) => b.setAir(RHO, 0, [0, 0, 0], 340);
  const sources: Record<string, (b: CommandBatch, firstFree: number) => void> = {
    nothing: still,
    gusts: (b) => { still(b); b.setWeather({ east: 0, north: -20, gust: 0.5, seed: 7 }); },
    storm: (b) => { still(b); b.setVortex({ base: [50, 0, 20], radius: 60, speed: 60 }); },
    stream: (b, n) => {
      still(b);
      // The engine pushes away from the cable, so its stream blows toward it.
      b.addNode(50, 50, -10, 0, 0);
      b.addNode(50, 50, -11, 0, 0);
      b.addThruster(n, n + 1, 20000);
      b.setThrottle(0, 1);
      b.setStream(0, { radius: 3, reach: 8, craft: { first: n, count: 2 } });
    },
    water: (b) => { b.setWater(60); b.addWave(0, 1, 60, 1.5, 0.5); },
    blast: (b) => { b.blast(50, 50, -30, 50, 200); },
  };
  // Each length feels the flow at its own middle, so a jet a few metres wide needs lengths shorter than it.
  for (const [name, set] of Object.entries(sources)) {
    const { world, cable } = strung(100, { segments: 40 }, 'steel', set);
    let most = 0;
    for (let i = 0; i < 180; i++) {
      world.step();
      most = Math.max(most, Math.abs(middle(world, cable)[2]));
    }
    console.log(`${name}: ${most.toFixed(3)} m sideways`);
    if (name === 'nothing') assert.ok(most < 1e-9, `${most}`);
    else assert.ok(most > 0.02, `${name} moved it ${most} m`);
    world.free();
  }
});

/** Hangs `kg` on ten metres of 20 mm cable. */
function hang(material: CableMaterialId, kg: number) {
  const world = new World(core), batch = new CommandBatch(), spec = cableSpec(material, 0.02);
  const length = 10, stretch = kg * G * length / spec.stiffnessN;
  batch.addNode(0, 50, 0, 0, 0);
  batch.addNode(0, 50 - length, 0, 1 / kg, 0);
  const cable = addCable(batch, { nodes: 2, beams: 0, elements: 0 }, { node: 0, at: [0, 50, 0] }, { node: 1, at: [0, 50 - length, 0] }, spec,
    { segments: 1, damping: 2 * Math.sqrt(kg * spec.stiffnessN / length) });
  assert.equal(world.apply(batch).rejected, 0);
  for (let i = 0; i < 600; i++) world.step();
  const got = 50 - length - world.positions()[4]!;
  const broken = (world.snapshot().beams.flags[cable.firstBeam]! & BEAM_BROKEN) !== 0;
  world.free();
  return { got, stretch, broken };
}

test('nylon stretches, steel barely, and each snaps at its own strength', () => {
  for (const id of Object.keys(CABLE_MATERIALS) as CableMaterialId[]) {
    const s = cableSpec(id, 0.02), strengthKg = s.breakStrain * s.stiffnessN / G;
    const held = hang(id, 0.5 * strengthKg);
    console.log(`${id} 20 mm: ${s.kgPerM.toFixed(2)} kg/m, holds ${(strengthKg / 1000).toFixed(1)} t, stretches ${(held.got * 100).toFixed(1)} cm in 10 m at half load`);
    assert.ok(!held.broken && Math.abs(held.got / held.stretch - 1) < 0.02, `${id}: ${held.got} against ${held.stretch}`);
    assert.ok(hang(id, 1.2 * strengthKg).broken, `${id} snaps at 1.2 times its strength`);
  }
  assert.ok(hang('nylon', 1000).got > 20 * hang('steel', 1000).got);
});

test('a bare strut takes the same wind through addLineDrag', () => {
  const world = new World(core), batch = new CommandBatch();
  batch.setAir(RHO, 0, [0, 0, 10], 340);
  batch.addNode(0, 10, 0, 0, 0);
  batch.addNode(4, 10, 0, 0, 0);
  addLineDrag(batch, 0, 0, 1, 0.1, 4);
  assert.equal(world.apply(batch).rejected, 0);
  world.step();
  assert.ok(Math.abs(world.aero().force[2]! / (0.5 * RHO * CABLE_CD * 0.1 * 4 * 100) - 1) < 0.01);
  world.free();
});

test('bad input is refused with a reason', () => {
  assert.throws(() => cableSpec('steel', 0), /diameter/);
  assert.throws(() => strung(10, { segments: 0 }), /segments/);
});
