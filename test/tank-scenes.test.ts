/**
 * Plan 022, phase 22.3: exploding tanks on the host.
 * "Rocket crash": of full kerolox tanks thrown at the ground, the one at 40 m/s blasts with all its
 * fuel, the one at 20 m/s bursts, the one at 5 m/s holds, and the ones between blast or burst the
 * same way on every replay. "Tank chain": the first of three standing tanks is set off and the
 * other two blast from later steps. "Plane crash": the plane dived into the ground blasts at its
 * engine. The event layer names the new event.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_EXPLOSION, EVENT_TANK_RUPTURED } from '../src/core.ts';
import { EVENT_KIND_MAX, EVENT_NAMES } from '../src/events.ts';
import { tankYield } from '../src/propellants.ts';
import { ACTION_START_STEP } from '../src/scenes3d.ts';
import { buildPlaneCrash, buildRocketCrash, buildTankChain, chainAction, CRASH_SPEEDS, PLANE_FUEL, TANK_FUEL, type TankLayout } from '../src/tank-scenes.ts';
import { World } from '../src/world.ts';
import { checkpoint, heartbeat } from './progress.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

interface Rupture {
  tank: number;
  step: number;
  yieldKg: number;
}

interface Run {
  ruptures: Rupture[];
  explosions: number;
  fuel: number[];
  hash: bigint;
}

/** Applies `batches`, then steps `steps` times with `action` each step, gathering the ruptures. */
function run(batches: CommandBatch[], steps: number, action: (b: CommandBatch, step: number) => void = () => {}): Run {
  const w = new World(core);
  try {
    for (const b of batches) assert.equal(w.apply(b).rejected, 0, 'the scene builds');
    const out: Run = { ruptures: [], explosions: 0, fuel: [], hash: 0n };
    for (let s = 0; s < steps; s++) {
      const c = new CommandBatch();
      action(c, s);
      assert.equal(w.apply(c).rejected, 0, `step ${s}'s commands`);
      w.step();
      for (const e of w.events()) {
        if (e.kind === EVENT_TANK_RUPTURED) out.ruptures.push({ tank: e.index, step: Number(e.step), yieldKg: e.value });
        if (e.kind === EVENT_EXPLOSION) out.explosions++;
      }
      heartbeat(s / 60);
    }
    out.fuel = [...w.tankFuel()];
    out.hash = w.stateHash;
    return out;
  } finally {
    w.free();
  }
}

function scene(build: (b: CommandBatch) => TankLayout): CommandBatch[] {
  const b = new CommandBatch();
  build(b);
  return [b];
}

test('the event layer knows a tank rupture', () => {
  assert.equal(EVENT_KIND_MAX, EVENT_TANK_RUPTURED);
  assert.equal(EVENT_NAMES[EVENT_TANK_RUPTURED], 'tank-ruptured');
});

test('rocket crash: 40 m/s blasts, 20 m/s bursts, 5 m/s holds, the same on a replay', () => {
  checkpoint(0, 2, 'first run');
  const a = run(scene((b) => buildRocketCrash(b)), 120);
  checkpoint(1, 2, 'second run');
  const b = run(scene((b) => buildRocketCrash(b)), 120);
  checkpoint(2, 2, 'done');
  const of = (k: number) => a.ruptures.filter((r) => r.tank === k);
  const slow = CRASH_SPEEDS.indexOf(5);
  const half = CRASH_SPEEDS.indexOf(20);
  const full = CRASH_SPEEDS.indexOf(40);
  assert.deepEqual(of(slow), [], 'the 5 m/s tank holds');
  assert.equal(a.fuel[slow], TANK_FUEL, 'and keeps its fuel');
  assert.equal(of(half).length, 1);
  assert.equal(of(half)[0]!.yieldKg, 0, 'the 20 m/s tank bursts with no blast');
  assert.equal(of(full).length, 1);
  assert.ok(Math.abs(of(full)[0]!.yieldKg - tankYield(TANK_FUEL, 'kerolox')) < 1e-9, `the 40 m/s tank blasts with all its fuel: ${of(full)[0]!.yieldKg}`);
  for (let k = 0; k < CRASH_SPEEDS.length; k++) {
    if (k !== slow) {
      assert.equal(of(k).length, 1, `tank ${k} ruptures once`);
      assert.equal(a.fuel[k], 0, `tank ${k} lost its fuel`);
    }
  }
  assert.equal(a.explosions, a.ruptures.filter((r) => r.yieldKg > 0).length, 'one explosion per blast');
  console.log(`rocket crash (speed: yield kg): ${a.ruptures.map((r) => `${CRASH_SPEEDS[r.tank]}: ${r.yieldKg}`).join(', ')}`);
  assert.deepEqual(a.ruptures, b.ruptures);
  assert.equal(a.hash, b.hash, 'one hash on two runs');
});

test('tank chain: the set-off tank blasts and the other two follow from later steps', () => {
  const a = run(scene((b) => buildTankChain(b)), ACTION_START_STEP + 60, chainAction);
  const b = run(scene((b) => buildTankChain(b)), ACTION_START_STEP + 60, chainAction);
  console.log(`tank chain (tank, step, yield kg): ${a.ruptures.map((r) => `${r.tank} ${r.step} ${r.yieldKg.toFixed(1)}`).join(', ')}`);
  const at = (k: number) => a.ruptures.find((r) => r.tank === k);
  assert.equal(a.ruptures.length, 3, 'all three rupture');
  assert.equal(at(0)!.step, ACTION_START_STEP + 1, 'the first acts in the step after the command');
  assert.ok(at(1)!.step > at(0)!.step && at(2)!.step > at(0)!.step, 'the others follow from later steps');
  for (const r of a.ruptures) assert.ok(r.yieldKg > 0, `tank ${r.tank} blasts`);
  assert.equal(a.hash, b.hash, 'one hash on two runs');
});

test('plane crash: the plane dived into the ground blasts at its engine', () => {
  const build = () => buildPlaneCrash(PLANE).batches;
  const a = run(build(), 120);
  const b = run(build(), 120);
  console.log(`plane crash (tank, step, yield kg): ${a.ruptures.map((r) => `${r.tank} ${r.step} ${r.yieldKg.toFixed(2)}`).join(', ')}`);
  assert.equal(a.ruptures.length, 1, 'the engine tank ruptures');
  assert.ok(a.ruptures[0]!.yieldKg > 0, 'and blasts');
  assert.ok(a.ruptures[0]!.yieldKg <= tankYield(PLANE_FUEL, 'jet') + 1e-9);
  assert.equal(a.explosions, 1);
  assert.equal(a.hash, b.hash, 'one hash on two runs');
});
