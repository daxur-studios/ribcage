// Plan 039, phase 39.8: the rotor wash. Its shape (a column under the disc, an outwash along the
// ground, nothing far off or above), its force cap, and a take-off beside people and a crate.
// Measured: the empty 2 kg box tumbles away, the human sways about 0.1 m and stays standing, the
// cat's paws hold, the human 35 m off feels nothing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { HeliSim } from '../src/helicopter.ts';
import { HELIPAD_SPOTS, helipadScene, type Helipad } from '../src/helipad.ts';
import { blow, RHO0, SpinningRotor, streamOf, washAt, type RotorFrame } from '../src/rotor.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

const flat = (): number => 0;
const rotor = (): SpinningRotor => {
  const r = new SpinningRotor({ radius: 4, blades: 4, bladeMass: 18, maxThrust: 16000, sense: 1 });
  r.thrust = 12000;
  return r;
};
const frame = (height: number): RotorFrame => ({ hub: [0, height, 0], axis: [0, 1, 0], vel: [0, 0, 0] });

test('the wash blows down under the disc, out along the ground, and not above or far off', () => {
  const r = rotor();
  const low = frame(3);
  const under = washAt(r, low, r.thrust, RHO0, [0, 1.5, 1], flat);
  assert.ok(under[1] < -5, `down under the disc: ${under[1]}`);
  const out = washAt(r, low, r.thrust, RHO0, [7, 1, 0], flat);
  assert.ok(out[0] > 10 && Math.abs(out[2]) < 1e-9, `out along the ground: ${out}`);
  assert.deepEqual(washAt(r, low, r.thrust, RHO0, [0, 5, 0], flat), [0, 0, 0], 'nothing above the disc');
  assert.deepEqual(washAt(r, low, r.thrust, RHO0, [HELIPAD_SPOTS.far, 1, 0], flat), [0, 0, 0], 'nothing 35 m off');
  // High up, the column never reaches the ground and makes no outwash.
  assert.deepEqual(washAt(r, frame(30), r.thrust, RHO0, [7, 1, 0], flat), [0, 0, 0]);
  // The same field, as a Plan 034 stream.
  assert.deepEqual(streamOf(r, low, RHO0, flat).sample(7, 1, 0), out);
});

test('the wash never pushes harder than the rotor lifts', () => {
  const r = rotor();
  const f = frame(2);
  const receivers = new Map<number, number>();
  const pos = new Float64Array(3 * 200);
  for (let i = 0; i < 200; i++) {
    pos.set([2 + (i % 20) * 0.3, 0.5, (Math.floor(i / 20) - 5) * 0.5], 3 * i);
    receivers.set(i, 2);
  }
  const batch = new CommandBatch();
  const total = blow(r, f, RHO0, receivers, new Set(), pos, new Float64Array(pos.length), flat, batch);
  assert.ok(total > 0.99 * r.thrust && total <= r.thrust * (1 + 1e-9), `capped at thrust: ${total}`);
});

test('taking off blows the box away and sways the human, and nobody far off feels it', (t) => {
  const into: Partial<Helipad> = {};
  const sim = new HeliSim(core, 'single', undefined, helipadScene(into));
  const g = into as Helipad;
  const centre = (nodes: number[]): number[] => {
    const c = [0, 0, 0];
    for (const n of nodes) for (let j = 0; j < 3; j++) c[j]! += sim.pos[3 * n + j]! / nodes.length;
    return c;
  };
  const start = { human: centre(g.human), cat: centre(g.cat), far: centre(g.far), crate: centre(g.crate) };
  const travel = (k: keyof typeof start): number => {
    const c = centre(g[k]);
    return Math.hypot(c[0]! - start[k][0]!, c[2]! - start[k][2]!);
  };
  let humanLow = Infinity;
  let sway = 0;
  try {
    for (let s = 0; s < 60 * 6; s++) {
      sim.step();
      humanLow = Math.min(humanLow, centre(g.human)[1]!);
      sway = Math.max(sway, travel('human'));
    }
    t.diagnostic(`box ${travel('crate').toFixed(2)} m, human sway ${sway.toFixed(3)} m low ${humanLow.toFixed(2)} m, cat ${travel('cat').toFixed(3)} m, far ${travel('far').toFixed(3)} m`);
    assert.ok(travel('crate') > 6, `box blown away: ${travel('crate').toFixed(2)} m`);
    assert.ok(sway > 0.05, `human swayed: ${sway.toFixed(3)} m`);
    assert.ok(humanLow > 1.0, `human stayed up: torso down to ${humanLow.toFixed(2)} m`);
    assert.ok(travel('far') < 0.06, `far human unmoved: ${travel('far').toFixed(3)} m`);
    assert.ok(travel('cat') < 0.2, `cat held on: ${travel('cat').toFixed(3)} m`);
  } finally {
    sim.world.free();
  }
});
