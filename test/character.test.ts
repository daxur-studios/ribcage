// Plan 028, phase 28.0: the character commands through the WebAssembly build. The native tests
// (core/tests/character_assist.rs) prove the assist; this checks the commands reach it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_CHARACTER_FELL, EVENT_CHARACTER_STOOD, EVENT_FOOTSTEP, EVENT_HARD_LANDING, EVENT_JOINT_BROKEN, EVENT_JOINT_HURT, EVENT_SEATED, EVENT_EJECTED } from '../src/core.ts';
import { EventStream } from '../src/events.ts';
import { addCapsule } from '../src/parts/character.ts';
import { addCat } from '../src/parts/cat.ts';
import { addDamage, HUMAN_DAMAGE } from '../src/parts/damage.ts';
import { addHuman } from '../src/parts/human.ts';
import { addRobot } from '../src/parts/robot.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

function stand(): { w: World; nodes: number[]; character: number } {
  const w = new World(core);
  const b = new CommandBatch();
  b.setTerrain(2, 2, -200, -200, 400, 0.8);
  const c = addCapsule(b, 0, 0, 0);
  const r = w.apply(b);
  assert.equal(r.rejected, 0);
  return { w, nodes: c.nodes, character: c.character };
}

function tilt(w: World, nodes: number[]): number {
  const p = w.positions();
  let x = 0, y = 0, z = 0;
  for (let k = 0; k < 4; k++) {
    x += p[3 * nodes[4 + k]!]! - p[3 * nodes[k]!]!;
    y += p[3 * nodes[4 + k]! + 1]! - p[3 * nodes[k]! + 1]!;
    z += p[3 * nodes[4 + k]! + 2]! - p[3 * nodes[k]! + 2]!;
  }
  return Math.atan2(Math.hypot(x, z), y);
}

test('a capsule with a character stands for 60 s', () => {
  const { w, nodes } = stand();
  try {
    for (let i = 0; i < 3600; i++) w.step();
    assert.ok(tilt(w, nodes) < (1 * Math.PI) / 180);
  } finally {
    w.free();
  }
});

test('bad character commands are refused and the rest still applies', () => {
  const { w } = stand();
  try {
    const b = new CommandBatch();
    b.setCharacterAssist(7, 1);
    b.setCharacterMove(0, 1, 0, 0, -1);
    b.setCharacterAssist(0, 0.5);
    b.setCharacterMove(0, 1, 0, 0, 1);
    const r = w.apply(b);
    assert.equal(r.rejected, 2);
  } finally {
    w.free();
  }
});

test('two worlds given the same character commands agree on every hash', () => {
  const a = stand();
  const b = stand();
  try {
    for (let i = 0; i < 300; i++) {
      a.w.step();
      b.w.step();
      assert.equal(a.w.stateHash, b.w.stateHash);
    }
  } finally {
    a.w.free();
    b.w.free();
  }
});

test('a hard couple knocks the character down and the event stream reports it once', () => {
  const { w, nodes } = stand();
  const stream = new EventStream(core, w.host);
  const seen: { index: number; value: number }[] = [];
  stream.on(EVENT_CHARACTER_FELL, (e) => seen.push({ index: e.index, value: e.value }));
  try {
    for (let i = 0; i < 120; i++) w.step();
    for (let i = 0; i < 30; i++) {
      const b = new CommandBatch();
      for (let k = 0; k < 4; k++) {
        b.addForce(nodes[4 + k]!, 500 / 4, 0, 0);
        b.addForce(nodes[k]!, -500 / 4, 0, 0);
      }
      w.apply(b);
      w.step();
      stream.pull();
    }
    for (let i = 0; i < 120; i++) {
      w.step();
      stream.pull();
    }
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.index, 0);
    assert.ok(seen[0]!.value > 0);
  } finally {
    w.free();
  }
});

test('a knocked-down character gets up and the event stream reports one fall and one stood event', () => {
  const { w, nodes } = stand();
  const stream = new EventStream(core, w.host);
  const fell: number[] = [];
  const stood: number[] = [];
  let step = 0;
  stream.on(EVENT_CHARACTER_FELL, () => fell.push(step));
  stream.on(EVENT_CHARACTER_STOOD, () => stood.push(step));
  try {
    for (; step < 120; step++) w.step();
    for (let i = 0; i < 30 && fell.length === 0; i++, step++) {
      const b = new CommandBatch();
      for (let k = 0; k < 4; k++) {
        b.addForce(nodes[4 + k]!, 500 / 4, 0, 0);
        b.addForce(nodes[k]!, -500 / 4, 0, 0);
      }
      w.apply(b);
      w.step();
      stream.pull();
    }
    for (let i = 0; i < 480; i++, step++) {
      w.step();
      stream.pull();
    }
    assert.equal(fell.length, 1);
    assert.equal(stood.length, 1);
    assert.ok(stood[0]! - fell[0]! <= 180);
    assert.ok(tilt(w, nodes) < (3 * Math.PI) / 180);
  } finally {
    w.free();
  }
});

test('a human and a robot walker walk 20 m along the line in WebAssembly and send alternating footsteps', () => {
  for (const [name, add, steps] of [
    ['human', addHuman, 60 * 22],
    ['robot', addRobot, 60 * 32],
  ] as const) {
    const w = new World(core);
    const stream = new EventStream(core, w.host);
    const legs: number[] = [];
    stream.on(EVENT_FOOTSTEP, (e) => legs.push(e.value));
    try {
      const b = new CommandBatch();
      b.setTerrain(2, 2, -200, -200, 400, 0.8);
      const k = add(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: 0, z: 0 });
      assert.equal(w.apply(b).rejected, 0);
      for (let i = 0; i < 120; i++) w.step();
      const m = new CommandBatch();
      m.setCharacterMove(k.character, 0, 0, 1, 1.2);
      assert.equal(w.apply(m).rejected, 0);
      for (let i = 0; i < steps; i++) {
        w.step();
        stream.pull();
      }
      const p = w.positions();
      let x = 0, z = 0;
      for (const n of k.torso) {
        x += p[3 * n]! / 8;
        z += p[3 * n + 2]! / 8;
      }
      assert.ok(z > 18, `${name} reached only z = ${z.toFixed(2)}`);
      assert.ok(Math.abs(x) < 2, `${name} drifted ${x.toFixed(2)} m`);
      assert.ok(legs.length > 10, `${name} sent ${legs.length} footsteps`);
      for (let i = 1; i < legs.length; i++) assert.notEqual(legs[i], legs[i - 1], `${name} stepped twice with one leg`);
    } finally {
      w.free();
    }
  }
});

test('a cat walks in WebAssembly and reaches the native hash', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setTerrain(2, 2, -200, -200, 400, 0.8);
    const k = addCat(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: 0, z: 0 });
    assert.equal(w.apply(b).rejected, 0);
    for (let i = 0; i < 120; i++) w.step();
    const m = new CommandBatch();
    m.setCharacterMove(k.character, 0, 0, 1, 1);
    assert.equal(w.apply(m).rejected, 0);
    for (let i = 0; i < 480; i++) w.step();
    const p = w.positions();
    let z = 0;
    for (const n of k.torso) z += p[3 * n + 2]! / 8;
    assert.ok(z > 4, `the cat reached only z = ${z.toFixed(2)}`);
    // Pinned from the native run in core/tests/character_cat.rs.
    assert.equal(w.stateHash, 0x92a34773fe836644n);
  } finally {
    w.free();
  }
});

test('a hinge breaks under its pin threshold in WebAssembly and reaches the native hash', () => {
  const w = new World(core);
  const stream = new EventStream(core, w.host);
  const broken: { index: number; value: number }[] = [];
  stream.on(EVENT_JOINT_BROKEN, (e) => broken.push({ index: e.index, value: e.value }));
  try {
    // The two-piece arm of core/tests/pin_break.rs.
    const b = new CommandBatch();
    for (const [side, x] of [-1, 1].entries()) {
      b.addSegment(0xffffffff, 0, 0.01, 1e-5);
      const places = [[0, 0, -0.1], [0, 0, 0.1], [0.5 * x, 0.1, 0], [x, 0, 0]] as const;
      for (const [k, [px, py, pz]] of places.entries()) {
        b.addNode(px, 100 + py, pz, 1, 0.02);
        b.setNodeSegment(4 * side + k, side);
      }
      b.makeRigid(side);
    }
    b.addJoint(0, 1, 2, 4, 5, 6);
    b.setJointPinBreak(0, 2000);
    assert.equal(w.apply(b).rejected, 0);
    for (let i = 0; i < 30; i++) {
      const f = new CommandBatch();
      f.addForce(3, -2500, 0, 0);
      f.addForce(7, 2500, 0, 0);
      w.apply(f);
      w.step();
      stream.pull();
    }
    assert.deepEqual(broken, [{ index: 0, value: 2000 }]);
    // Pinned from the native run in core/tests/pin_break.rs.
    assert.equal(w.stateHash, 0xf55c6f09210f3e1bn);
  } finally {
    w.free();
  }
});

test('a human dropped from 3 m is hurt in both legs with one hard landing, and a cat dropped from 20 m is never hurt, in WebAssembly', () => {
  for (const [name, height, hurtLegs] of [['human', 3, true], ['cat', 20, false]] as const) {
    const w = new World(core);
    const stream = new EventStream(core, w.host);
    const hurt: number[] = [];
    const landings: number[] = [];
    stream.on(EVENT_JOINT_HURT, (e) => hurt.push(e.index));
    stream.on(EVENT_HARD_LANDING, (e) => landings.push(e.value));
    try {
      const b = new CommandBatch();
      b.setTerrain(2, 2, -200, -200, 400, 0.8);
      const k = name === 'human' ? addHuman(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: height, z: 0 }) : addCat(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: height, z: 0 });
      if ('shoulders' in k) addDamage(b, k, HUMAN_DAMAGE);
      assert.equal(w.apply(b).rejected, 0);
      for (let i = 0; i < 600; i++) {
        w.step();
        stream.pull();
      }
      if (hurtLegs) {
        const walker = k as ReturnType<typeof addHuman>;
        for (const j of [...walker.hips, ...walker.knees, ...walker.ankles]) assert.ok(hurt.includes(j), `joint ${j} was not hurt`);
        assert.equal(landings.length, 1);
        assert.ok(landings[0]! > 6);
      } else {
        assert.deepEqual(hurt, []);
      }
    } finally {
      w.free();
    }
  }
});

test('a robot is seated in a box and thrown out by command, in WebAssembly', () => {
  const w = new World(core);
  const stream = new EventStream(core, w.host);
  const seated: number[] = [];
  const ejected: number[] = [];
  stream.on(EVENT_SEATED, (e) => seated.push(e.index));
  stream.on(EVENT_EJECTED, (e) => ejected.push(e.value));
  try {
    const b = new CommandBatch();
    b.setTerrain(2, 2, -200, -200, 400, 0.8);
    b.addSegment(0xffffffff, 0, 0.01, 1e-5);
    for (let c = 0; c < 8; c++) {
      b.addNode(-0.9 + (c & 1 ? 0.2 : -0.2), 200.9 + (c & 2 ? 0.2 : -0.2), c & 4 ? 0.2 : -0.2, 0.04, 0.08);
      b.setNodeSegment(c, 0);
    }
    b.makeRigid(0);
    addRobot(b, { node: 8, segment: 1, joint: 0, character: 0 }, { x: 0, y: 200, z: 0 });
    assert.equal(w.apply(b).rejected, 0);
    assert.equal(seat(w).rejected, 0);
    for (let i = 0; i < 60; i++) {
      w.step();
      stream.pull();
    }
    assert.deepEqual(seated, [0]);
    assert.deepEqual(ejected, []);
    // Reject a second seat for the same character.
    assert.equal(seat(w).rejected, 1);
    assert.equal(eject(w).rejected, 0);
    for (let i = 0; i < 4; i++) {
      w.step();
      stream.pull();
    }
    assert.equal(ejected.length, 1);
  } finally {
    w.free();
  }
});

function seat(w: World) {
  const b = new CommandBatch();
  b.seatCharacter(0, 0, 1, 2, 3);
  return w.apply(b);
}

function eject(w: World) {
  const b = new CommandBatch();
  b.ejectCharacter(0);
  return w.apply(b);
}
