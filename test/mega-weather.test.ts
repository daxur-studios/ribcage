/** Wind and water on the shared crash module: the push is the full-size one, a bridge rides out a hurricane, and an impossible wind takes it down. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BridgeCrash, BRIDGE_RUBBLE } from '../src/bridge-crash.ts';
import { Core } from '../src/core.ts';
import { MegaCrash, strut } from '../src/mega-crash.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

/** One 100 m bar across the wind, weightless, 10 m wide and 200 t. */
const bar = (model: number, sail = true): MegaCrash => {
  const nodes = Float64Array.of(-50, 5, 0, 50, 5, 0), mass = Float64Array.of(1e5, 1e5);
  const beams = [strut(nodes, mass, 0, 1, 0.1, model, { young: 2e11, yield: 0.005, break: 0.03, weak: 1 })];
  return new MegaCrash(core, { nodes, mass, beams }, { model, rest: () => 1, armOn: 'touch', rubble: BRIDGE_RUBBLE, ...(sail ? { sail: () => 10 } : {}) });
};
/** Speed along z, m/s. */
const speed = (c: MegaCrash): number => (c.pos[2]! - c.was[2]!) / c.dt;

for (const model of [0.25, 1, 4]) test(`at 1/${model} size, wind and water push as they would at full size`, () => {
  const blown = bar(model), dragged = bar(model);
  try {
    blown.wind(0, 60, 0, 0.01);
    for (let i = 0; i < 20 / blown.dt; i++) blown.step();
    // dv/dt = k (V - v)^2 from rest, k = density * area / (2 * mass).
    const k = 1.225 * 1000 / (2 * 2e5), t = 60 * k * 20, wind = 60 * t / (1 + t);
    assert.ok(Math.abs(speed(blown) / wind - 1) < 0.05, `${speed(blown)} m/s, not ${wind}`);

    dragged.flood(40, [], 0.01);
    for (let i = 0; i < 4; i++) dragged.step();
    dragged.push(0, 0, 0.5);
    for (let i = 0; i < 2 / dragged.dt; i++) dragged.step();
    const water = 0.5 / (1 + 0.5 * 1025 * 1000 / (2 * 2e5) * 2);
    assert.ok(Math.abs(speed(dragged) / water - 1) < 0.05, `${speed(dragged)} m/s, not ${water}`);
    assert.ok(Math.abs(dragged.seaLevel! - 40) < 1e-9);
  } finally { blown.dispose(); dragged.dispose(); }
});

test('a structure with no surfaces refuses weather', () => {
  const c = bar(4, false);
  try { assert.equal(c.exposed, false); assert.throws(() => c.wind(0, 10)); } finally { c.dispose(); }
});

const storm = (wind: number, seconds: number, flood = false): [bigint, number, number, number] => {
  const c = new BridgeCrash(core);
  try {
    c.wind(0, wind, 0.3);
    if (flood) c.flood(60, [{ x: 0, z: 1, length: 500, height: 30, steepness: 0.6 }]);
    let sway = 0, load = 0;
    const middle = c.hull.deck(15, 0, 0) * 3 + 2, still = c.pos[middle]!;
    for (let i = 0; i < seconds / c.dt; i++) {
      c.step();
      heartbeat(c.tick * c.dt);
      sway = Math.max(sway, Math.abs(c.pos[middle]! - still));
      if (i % 10 === 0 && !c.brokenCount) load = Math.max(load, c.load);
    }
    assert.ok(c.pos.every(Number.isFinite));
    return [c.world.stateHash, c.brokenCount, sway, load];
  } finally { c.dispose(); }
};

test('the bridge sways in a hurricane over a flood and holds', () => {
  const [, broken, sway, load] = storm(80, 60, true);
  assert.equal(broken, 0);
  assert.ok(sway > 5 && load > 0.4, `swayed ${sway} m at a load of ${load}`);
});

test('a wind no storm on Earth reaches brings it down, the same way twice', () => {
  const once = storm(220, 30);
  assert.ok(once[1] > 50, `${once[1]} broken`);
  assert.deepEqual(storm(220, 30), once);
});
