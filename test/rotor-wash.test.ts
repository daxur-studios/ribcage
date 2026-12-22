// Plan 039, phase 39.8, on plan 034's streams (34.8): the wash of real craft. A take-off beside people
// and a box, and a parachute coming down behind a propeller: everything feels it through the core's
// one air read, and nothing in the host pushes anything. The stream's shape is tested in
// `core/tests/stream.rs`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { HeliSim } from '../src/helicopter.ts';
import { CHUTE_SPOTS, HELIPAD_SPOTS, helipadScene, parachutes, type Chute, type Helipad } from '../src/helipad.ts';
import { PropPlaneSim } from '../src/prop-plane.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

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
  let force = 0;
  let near = 0;
  let far = 0;
  assert.equal(sim.rig.windForce(sim.world), 0, 'no force is read before the first step');
  try {
    for (let s = 0; s < 60 * 6; s++) {
      sim.step();
      humanLow = Math.min(humanLow, centre(g.human)[1]!);
      sway = Math.max(sway, travel('human'));
      force = Math.max(force, sim.rig.windForce(sim.world));
      near = Math.max(near, Math.hypot(...sim.world.windAt(0, 1, 7)));
      far = Math.max(far, Math.hypot(...sim.world.windAt(-HELIPAD_SPOTS.far, 1, 0)));
    }
    t.diagnostic(`box ${travel('crate').toFixed(2)} m, human sway ${sway.toFixed(3)} m low ${humanLow.toFixed(2)} m, cat ${travel('cat').toFixed(3)} m, far ${travel('far').toFixed(3)} m, wind at 7 m ${near.toFixed(1)} m/s, force ${force.toFixed(0)} N`);
    assert.ok(near > 10, `the probe reads the outwash: ${near.toFixed(1)} m/s`);
    assert.equal(far, 0, 'and still air 35 m off');
    assert.ok(travel('crate') > 6, `box blown away: ${travel('crate').toFixed(2)} m`);
    assert.ok(sway > 0.05, `human swayed: ${sway.toFixed(3)} m`);
    assert.ok(humanLow > 1.0, `human stayed up: torso down to ${humanLow.toFixed(2)} m`);
    assert.ok(travel('far') < 0.06, `far human unmoved: ${travel('far').toFixed(3)} m`);
    assert.ok(travel('cat') < 0.2, `cat held on: ${travel('cat').toFixed(3)} m`);
  } finally {
    sim.world.free();
  }
});

test('a parachute coming down through a propeller\'s blast is blown back, and one beside it is not', (t) => {
  const chutes: Chute[] = [];
  const sim = new PropPlaneSim(core, { mode: 'held', scene: parachutes(CHUTE_SPOTS, chutes) });
  try {
    const x = (k: number): number => sim.pos[3 * chutes[k]!.load]!;
    const from = [x(0), x(1)];
    for (let s = 0; s < 60 * 5; s++) {
      sim.throttle = Math.min(1, s / 90);
      sim.step();
    }
    const [blown, clear] = [x(0) - from[0]!, x(1) - from[1]!];
    t.diagnostic(`through the blast ${blown.toFixed(2)} m, beside it ${clear.toFixed(2)} m`);
    assert.ok(blown < -2, `blown back: ${blown.toFixed(2)} m`);
    assert.ok(Math.abs(clear) < 0.3, `straight down beside it: ${clear.toFixed(2)} m`);
  } finally {
    sim.free();
  }
});
