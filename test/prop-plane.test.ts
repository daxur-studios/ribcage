/**
 * Plan 039, phase 39.9: a propeller plane on the helicopters' rotor part. It holds level flight, its
 * blast pushes what stands behind it, its propeller hits a person in its path, and flown into the
 * ground it shatters its propeller, breaks up and bowls over the people it slides into.
 *
 * Measured (ER 039): the numbers each test prints.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { crowdRound, PROP_BLAST_SPOTS, type CrowdMember } from '../src/helipad.ts';
import { PROP_CRUISE, PropPlaneSim } from '../src/prop-plane.ts';
import { replayRecording } from '../src/recording.ts';
import { findHits, type RotorFrame } from '../src/rotor.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

/** The middle of a member's nodes. */
function middle(pos: Float64Array, m: CrowdMember): [number, number, number] {
  const c: [number, number, number] = [0, 0, 0];
  for (const n of m.nodes) for (let j = 0; j < 3; j++) c[j]! += pos[3 * n + j]! / m.nodes.length;
  return c;
}

/** Watches members: how far each has gone from its start, and how low it got. */
class Watch {
  readonly start: [number, number, number][];
  readonly low: number[];
  readonly sim: PropPlaneSim;
  readonly members: CrowdMember[];
  constructor(sim: PropPlaneSim, members: CrowdMember[]) {
    this.sim = sim;
    this.members = members;
    this.start = members.map((m) => middle(sim.pos, m));
    this.low = members.map(() => Infinity);
  }
  step(): void {
    this.sim.step();
    this.members.forEach((m, i) => (this.low[i] = Math.min(this.low[i]!, middle(this.sim.pos, m)[1])));
  }
  /** Metres from the start along the ground, and the x part alone. */
  moved(i: number): { far: number; dx: number } {
    const p = middle(this.sim.pos, this.members[i]!);
    const dx = p[0] - this.start[i]![0];
    return { far: Math.hypot(dx, p[2] - this.start[i]![2]), dx };
  }
}

function assertReplays(sim: PropPlaneSim): void {
  const hash = sim.world.stateHash;
  const replay = replayRecording(() => new World(core), sim.finish());
  assert.ok(replay.ok);
  assert.equal(replay.hash, hash);
}

test('a fast disc cannot step over what stands in its path', () => {
  const f: RotorFrame = { hub: [0, 0, 0], axis: [1, 0, 0], vel: [50, 0, 0] };
  const pos = Float64Array.of(0.5, 0.8, 0);
  const hits = (vel?: Float64Array) => findHits(f, 1.2, pos, [0.05], [0], () => -1e9, vel).length;
  assert.equal(hits(Float64Array.of(0, 0, 0)), 1, 'a standing node half a metre ahead is hit this step');
  assert.equal(hits(Float64Array.of(50, 0, 0)), 0, 'a node flying along with the disc is not');
  assert.equal(hits(), 0, 'and without velocities only the slab counts');
});

test('the plane holds level flight on its propeller', (t) => {
  const sim = new PropPlaneSim(core, { mode: 'fly', x: -300, height: 60 });
  try {
    const from = sim.state().centre[1];
    let off = 0;
    for (let s = 0; s < 60 * 10; s++) {
      sim.step();
      off = Math.max(off, Math.abs(sim.state().centre[1] - from));
    }
    const s = sim.state();
    t.diagnostic(`height off by ${off.toFixed(2)} m, speed ${s.speed.toFixed(1)} m/s, thrust ${sim.prop.spin.thrust.toFixed(0)} N`);
    assert.ok(off < 1.5, `height off by ${off.toFixed(2)} m`);
    assert.ok(Math.abs(s.speed - PROP_CRUISE) < 1.5, `speed ${s.speed.toFixed(1)} m/s`);
    assert.ok(Math.abs(s.right[1]) < 0.05, 'wings level');
    assert.equal(sim.breaks, 0);
    assertReplays(sim);
  } finally {
    sim.free();
  }
});

test('the blast behind a held plane drives a person back and blows a box away', (t) => {
  const crowd: CrowdMember[] = [];
  const sim = new PropPlaneSim(core, { mode: 'held', scene: crowdRound(PROP_BLAST_SPOTS, crowd) });
  try {
    const w = new Watch(sim, crowd);
    const x0 = sim.state().centre[0];
    for (let s = 0; s < 60 * 9; s++) {
      sim.throttle = Math.min(1, s / 90);
      w.step();
    }
    const [behind, box, beside] = [0, 1, 2].map((i) => w.moved(i)) as [{ far: number; dx: number }, { far: number; dx: number }, { far: number; dx: number }];
    t.diagnostic(`person behind ${behind.dx.toFixed(1)} m, box ${box.dx.toFixed(1)} m, person beside ${beside.far.toFixed(3)} m`);
    assert.ok(behind.dx < -2, `person driven back ${behind.dx.toFixed(1)} m`);
    assert.ok(box.dx < -8, `box blown ${box.dx.toFixed(1)} m`);
    assert.ok(beside.far < 0.1, `person beside the nose unmoved: ${beside.far.toFixed(3)} m`);
    assert.ok(Math.abs(sim.state().centre[0] - x0) < 0.1, 'the chocks hold the plane');
    assert.equal(sim.breaks, 0);
  } finally {
    sim.free();
  }
});

test('the propeller hits a person in its path and shatters', (t) => {
  const crowd: CrowdMember[] = [];
  const sim = new PropPlaneSim(core, { mode: 'fly', x: -60, height: 0.25, scene: crowdRound([{ kind: 'human', x: 0, z: 0.7 }, { kind: 'human', x: 30, z: 9 }], crowd, true) });
  try {
    const w = new Watch(sim, crowd);
    for (let s = 0; s < 60 * 4; s++) w.step();
    const hit = sim.rig.strikes[0];
    t.diagnostic(`strike at ${((hit?.step ?? 0) / 60).toFixed(2)} s, person thrown ${w.moved(0).far.toFixed(1)} m, down to ${w.low[0]!.toFixed(2)} m`);
    assert.ok(hit?.shattered, 'the propeller shatters on a person');
    assert.ok(Math.hypot(hit.point[0], hit.point[2] - 0.7) < 1.5, 'at the person, not at the ground');
    assert.ok(w.moved(0).far > 3 && w.low[0]! < 0.7, 'who is thrown down');
    assert.ok(w.moved(1).far < 0.3 && w.low[1]! > 1, 'the person 9 m to the side stays standing');
  } finally {
    sim.free();
  }
});

test('flown into the ground, it shatters its propeller, breaks up and bowls people over', (t) => {
  const crowd: CrowdMember[] = [];
  const spots = [{ kind: 'human' as const, x: 66, z: 1 }, { kind: 'crate' as const, x: 68, z: 0 }, { kind: 'human' as const, x: 45, z: 1.5 }, { kind: 'human' as const, x: 95, z: 6 }];
  const sim = new PropPlaneSim(core, { mode: 'fly', x: -100, height: 40, scene: crowdRound(spots, crowd, true) });
  try {
    const w = new Watch(sim, crowd);
    for (let s = 0; s < 60 * 7; s++) {
      if (s === 30) sim.slope = -0.5;
      w.step();
    }
    const far = sim.rig.farthestPiece(sim.rig.strikes[0]?.point ?? [0, 0, 0]);
    t.diagnostic(`strike at ${((sim.rig.strikes[0]?.step ?? 0) / 60).toFixed(2)} s, ${sim.breaks} beams broken, blade pieces ${far.toFixed(1)} m, people low ${w.low.map((v) => v.toFixed(2)).join(' ')}`);
    assert.ok(sim.rig.strikes[0]?.shattered, 'the propeller shatters');
    assert.equal(sim.prop.spin.thrust, 0);
    assert.ok(sim.breaks >= 15, `it breaks up: ${sim.breaks} beams`);
    assert.ok(far > 10, `blade pieces fly ${far.toFixed(1)} m`);
    assert.ok(Math.min(w.low[0]!, w.low[2]!) < 0.9, 'the wreck knocks people down');
    assert.ok(w.low[3]! > 1 && w.moved(3).far < 0.5, 'a person off its path stays standing');
    assertReplays(sim);
  } finally {
    sim.free();
  }
});
