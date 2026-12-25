import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, Core, EVENT_COMPARTMENT_BREACHED, EVENT_BREAK, PressureHull, World, planetAir, assemble, compileCraft, pressureTank, tank } from '../src/index.ts';
import { RING_COUNTS } from '../src/parts/shared.ts';
import { hullProblems } from '../src/parts/hull.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

test('pressure tank walls have no tangential load at any rim point', () => {
  for (const ringNodes of RING_COUNTS) {
    const params = { radius: 1, length: 3, ringNodes, rings: 4, material: 'aluminium' as const,
      wallArea: 0.0001, mass: 500, nodeRadius: 0.05, turn: 6 };
    const part = pressureTank(params);
    assert.deepEqual(hullProblems(part), []);
    const stock = tank(params);
    assert.deepEqual(part.nodes, stock.nodes);
    assert.deepEqual(part.beams.map(({ surface, ...b }) => b), stock.beams.map(({ surface, ...b }) => b));
    // The whole hull can have zero net torque even when opposite ends
    // twist against one another. Sum each node's share of unit pressure.
    const twist = new Float64Array(part.nodes.length);
    for (const { nodes } of part.hull) {
      const [a, b, c] = nodes.map(i => part.nodes[i]);
      const fx = ((b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y)) / 6;
      const fz = ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 6;
      for (const i of nodes) twist[i] += part.nodes[i].z * fx - part.nodes[i].x * fz;
    }
    assert.ok(twist.every(t => Math.abs(t) < 1e-12));
  }
});

function rig(insidePa: number, liquid = false) {
  const part = tank({ radius: 0.5, length: 1.4, ringNodes: 8, rings: 4, material: 'aluminium', wallArea: 0.0001, mass: 120 });
  const craft = assemble({ root: 'body', parts: [{ id: 'body', part }], joins: [] });
  const batch = new CommandBatch();
  batch.setPlanet({ centre: [0, -10000, 0], radius: 1000, g0: 0 });
  compileCraft(batch, craft, { hull: true });
  if (liquid) {
    batch.addTank(1, 1);
    batch.addTankNodes(0, [[0, 1]]);
    batch.addThruster(0, 8, 1);
    batch.addFeed(0, 3, [0]);
    batch.setThrottle(0, 1);
  }
  const w = new World(core);
  assert.equal(w.apply(batch).rejected, 0);
  const gas = new PressureHull(w, 0, insidePa, liquid ? { tank: 0, densityKgM3: 2 } : undefined);
  function tick(outsidePa: number, ventM2 = 0) {
    const r = gas.apply(outsidePa, ventM2);
    assert.ok(r);
    w.step();
    return r;
  }
  return { w, gas, tick };
}

test('a sealed tank expands its gas space through burnout and replays from a part-full save', () => {
  const { w, gas, tick } = rig(100000, true);
  try {
    for (const [tank, densityKgM3] of [[1, 2], [0, 0], [0, NaN], [0, 0.1]]) {
      assert.throws(() => new PressureHull(w, 0, 100000, { tank, densityKgM3 }), RangeError);
    }
    const start = tick(70000);
    assert.ok(Math.abs(start.insidePa - 100000) < 1e-7);
    const bytes = w.save(), kg = gas.kg;
    function run() {
      const readings = [];
      for (let i = 0; i < 24; i++) {
        const fuel = w.tankFuel()[0];
        const r = tick(70000);
        assert.equal(r.volumeM3 - fuel / 2, r.gasVolumeM3);
        assert.equal(gas.kg, kg);
        assert.ok(Math.abs(r.insidePa * r.gasVolumeM3 - start.insidePa * start.gasVolumeM3) < 1e-7);
        readings.push(r);
      }
      assert.equal(w.tankFuel()[0], 0);
      assert.ok(readings.at(-1)!.insidePa < 55000);
      return { readings, points: w.positions() };
    }
    const first = run();
    w.load(bytes);
    gas.restore(kg);
    assert.deepEqual(run(), first);
  } finally { w.free(); }
});

test('the regulator respects its mass budget and reports vented gas separately', () => {
  const { w, gas } = rig(100000, true);
  try {
    const kg = gas.kg;
    assert.throws(() => gas.apply(100000, 0, { targetPa: 120000, maxKg: -1 }), RangeError);
    const r = gas.apply(100000, 0.005, { targetPa: 120000, maxKg: 0.01 })!;
    assert.equal(r.addedKg, 0.01);
    assert.ok(r.outKg > 0 && r.insidePa < 120000);
    assert.equal(kg + r.addedKg - r.outKg, gas.kg);
    w.step();
    const sweep = gas.apply(100000, 0, { targetPa: 120000, maxKg: 5 })!;
    assert.ok(Math.abs(sweep.insidePa - 120000) < 1e-7 && sweep.addedKg < 5);
    w.step();
  } finally { w.free(); }
});

test('a free stock tank carries static pressure in both directions without net thrust or torque', () => {
  for (const delta of [-100000, -10000, 0, 10000]) {
    const { w, gas, tick } = rig(100000 + delta);
    try {
      const kg = gas.kg;
      const start = tick(100000);
      assert.ok(Math.abs(start.loadPa - delta) < 1e-8);
      for (const n of [...w.vesselProps(0).momentum, ...w.vesselProps(0).spin]) assert.ok(Math.abs(n) < 1e-6);
      let r = start;
      for (let i = 0; i < 120; i++) {
        r = tick(100000);
        const { momentum, spin } = w.vesselProps(0);
        assert.ok(Math.hypot(...momentum, ...spin) < 1e-6);
      }
      assert.equal(r.breachM2, 0);
      assert.equal(gas.kg, kg);
      if (delta) {
        assert.ok((r.volumeM3 - start.volumeM3) * delta > 0);
        if (kg > 0) assert.ok((r.insidePa - start.insidePa) * delta < 0);
        else assert.equal(r.insidePa, 0);
      } else {
        assert.ok(Math.abs(r.volumeM3 - start.volumeM3) < 1e-10);
      }
    } finally { w.free(); }
  }
});

test('an actual beam break opens the same area for gas and water, in either direction', () => {
  for (const outside of [0, 150000]) {
    const { w, gas, tick } = rig(100000);
    try {
      const cut = new CommandBatch();
      cut.breakBeam(0);
      assert.equal(w.apply(cut).rejected, 0);
      tick(100000);
      const hits = w.events().filter(e => e.kind === EVENT_COMPARTMENT_BREACHED);
      assert.equal(hits.length, 1);
      const initial = gas.kg;
      let r = tick(outside);
      assert.ok(r.breachM2 > 0);
      assert.equal(r.breachM2, hits[0].value);
      assert.ok((100000 - outside) * r.outKg > 0);
      assert.equal(initial - r.outKg, gas.kg);
      for (let i = 0; i < 60; i++) {
        r = tick(outside);
        assert.ok(!w.events().some(e => e.kind === EVENT_COMPARTMENT_BREACHED));
      }
      assert.ok(Math.abs(r.insidePa - outside) < 1);
    } finally { w.free(); }
  }
});

test('a valve can relieve an intact compartment and resume mid-flow from world and gas saves', () => {
  const { w, gas, tick } = rig(125000);
  try {
    for (let i = 0; i < 15; i++) tick(100000, 0.001);
    const bytes = w.save(), kg = gas.kg;
    const run = () => Array.from({ length: 45 }, () => {
      const r = tick(100000, 0.001);
      assert.equal(r.breachM2, 0);
      return [r, w.stateHash, gas.kg];
    });
    const first = run();
    assert.ok(gas.kg < kg);
    w.load(bytes);
    gas.restore(kg);
    assert.deepEqual(run(), first);
  } finally { w.free(); }
});

test('overpressure alone can burst a stock tank, venting through its broken faces', () => {
  const { w, tick } = rig(500000);
  try {
    const r = tick(100000);
    assert.equal(r.breachM2, 0);
    const breach = w.events().find(e => e.kind === EVENT_COMPARTMENT_BREACHED);
    assert.ok(breach && w.events().some(e => e.kind === EVENT_BREAK));
    const open = tick(100000);
    assert.equal(open.breachM2, breach.value);
    assert.ok(open.outKg > 0 && Math.abs(open.insidePa - 100000) < 1);
  } finally { w.free(); }
});

test('a pressure collapse opens an inlet and the gas equalises without a scripted cut', () => {
  const { w, tick } = rig(100000);
  try {
    const initial = tick(300000);
    const breach = w.events().find(e => e.kind === EVENT_COMPARTMENT_BREACHED);
    assert.ok(breach);
    let r = tick(300000);
    assert.equal(r.breachM2, breach.value);
    assert.ok(r.volumeM3 < initial.volumeM3 && r.outKg < 0);
    for (let i = 0; i < 20; i++) r = tick(300000);
    assert.ok(Math.abs(r.insidePa - 300000) < 1);
  } finally { w.free(); }
});

test('a rising planet pressure breaks a sealed hull while a vent admits gas', () => {
  const column = planetAir({ radiusM: 70000000, gravityMS2: 25, pressurePa: 100000, gasConstant: 3600,
    gamma: 1.4, layers: [[-60000, 345], [0, 160], [50000, 120]] });
  for (const vent of [0, 0.1]) {
    const { w, gas, tick } = rig(100000);
    try {
      const initial = gas.kg;
      let failed = false;
      for (let i = 0; i <= 240; i++) {
        const ambient = column([0, 70000000 - i * 200, 0], () => ({ x: 0, y: 0, z: 0 }));
        const r = tick(ambient.pressurePa, vent);
        if (w.events().some(e => e.kind === EVENT_COMPARTMENT_BREACHED)) {
          assert.ok(r.loadPa < 0 && r.volumeM3 < 0.989 && w.events().some(e => e.kind === EVENT_BREAK));
          console.log('First inward failure at', ambient.pressurePa, 'Pa, volume', r.volumeM3);
          failed = true;
          break;
        }
      }
      assert.equal(failed, vent === 0);
      if (vent) assert.ok(gas.kg > initial);
      else assert.equal(gas.kg, initial);
    } finally { w.free(); }
  }
});

test('no duplicate load, no gas forces across a split or a recycled node', () => {
  for (const split of [false, true]) {
    const { w, gas } = rig(100000);
    try {
      const b = new CommandBatch();
      assert.throws(() => new PressureHull(w, 1, 0));
      assert.throws(() => gas.apply(-1));
      gas.apply(100000);
      assert.throws(() => w.save());
      assert.throws(() => gas.apply(100000));
      w.step();
      if (split) {
        for (let i = 0; i < w.beamCount; i++) b.breakBeam(i);
      } else {
        b.deleteNode(0);
        b.addNode(0, 0, 0, 1, 0.1);
      }
      assert.equal(w.apply(b).rejected, 0);
      assert.equal(gas.apply(0), null);
    } finally { w.free(); }
  }
});
