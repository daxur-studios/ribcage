// Plan 028, phase 28.7: a crowd of humans, robots and cats. Idle characters park within 3 s, a move
// command wakes only the one it names, and the same command bytes reach one hash natively
// (core/tests/crowd.rs) and here.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_CHARACTER_FELL, EVENT_PARK, EVENT_UNPARK } from '../src/core.ts';
import { crowdScene, type CrowdMember } from '../src/crowd-scenes.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

/** Steps `steps` times and returns who parked and who woke. */
function run(w: World, members: CrowdMember[], steps: number): { parked: Set<number>; woke: Set<number> } {
  const out = { parked: new Set<number>(), woke: new Set<number>() };
  const who = (node: number) => members.findIndex((m) => node >= m.first && node < m.end);
  for (let s = 0; s < steps; s++) {
    w.step();
    for (const e of w.events()) {
      assert.notEqual(e.kind, EVENT_CHARACTER_FELL, `character ${e.index} fell`);
      if (e.kind === EVENT_PARK) out.parked.add(who(e.index));
      if (e.kind === EVENT_UNPARK) out.woke.add(who(e.index));
    }
  }
  return out;
}

function move(w: World, character: number, speed: number): void {
  const b = new CommandBatch();
  b.setCharacterMove(character, 0, 0, 1, speed);
  assert.equal(w.apply(b).rejected, 0);
}

test('the crowd fixture is what the generator writes', () => {
  const b = new CommandBatch();
  crowdScene(b, 6);
  assert.deepEqual(Buffer.from(b.bytes), readFileSync(new URL('./fixtures/crowd.cmds', import.meta.url)), 'run node scripts/crowd-fixture.mjs');
});

test('50 idle characters park within 3 s, and a move command wakes only its own', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    const members = crowdScene(b, 50);
    assert.equal(w.apply(b).rejected, 0);
    assert.equal(run(w, members, 180).parked.size, 50);
    // A human, a robot and a cat in turn; each walks, stops and parks again.
    for (const c of [3, 4, 5]) {
      move(w, c, 1.2);
      const walking = run(w, members, 180);
      assert.deepEqual([...walking.woke], [c]);
      move(w, c, 0);
      const after = run(w, members, 600);
      assert.deepEqual([...after.parked], [c], `${members[c]!.kind} did not park again`);
      assert.deepEqual([...after.woke], []);
    }
  } finally {
    w.free();
  }
});

test('the six-character crowd reaches the native hash', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    const members = crowdScene(b, 6);
    assert.equal(w.apply(b).rejected, 0);
    assert.equal(run(w, members, 240).parked.size, 6);
    move(w, 0, 1.2);
    run(w, members, 120);
    move(w, 0, 0);
    run(w, members, 360);
    console.log(`hash 0x${w.stateHash.toString(16)}`);
    assert.equal(w.stateHash, 0x6e2e17571de74583n);
  } finally {
    w.free();
  }
});
