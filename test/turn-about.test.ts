// ER 014 (2026-12-24): a walker told to run back the way it came turns and goes. Its own push used
// to sit at the feet's grip for twelve steps while it got up to speed, which counted as a shove
// and knocked it down. Whether it did depended on the gait phase, so each test runs 20 starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_CHARACTER_FELL } from '../src/core.ts';
import { addHuman } from '../src/parts/human.ts';
import { turnAbout, TURN_STOPS } from '../src/turn-about.ts';
import { World } from '../src/world.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

function allArrive(kind: 'human' | 'robot', speed: number, most: number, start: (k: number) => { extra: number; out: number }): void {
  const steps: (number | null)[] = [];
  let falls = 0;
  for (let k = 0; k < TURN_STOPS; k++) {
    const { extra, out } = start(k);
    const r = turnAbout(core, extra, { kind, speed, out });
    steps.push(r.steps);
    falls += r.falls;
    heartbeat((k + 1) * 10);
  }
  console.log(`${kind} at ${speed} m/s: ${steps.map((s) => s ?? '-').join(' ')}`);
  assert.equal(falls, 0, `${kind} fell`);
  assert.ok(steps.every((s) => s !== null && s <= most), `${kind}: ${steps.join(' ')}`);
}

test('a human runs back at once from 20 stop lengths a step apart', () => {
  allArrive('human', 2.2, 160, (k) => ({ extra: k, out: 300 }));
});

test('a human runs back at once from 20 gait phases', () => {
  allArrive('human', 1.8, 160, (k) => ({ extra: 0, out: 300 + 4 * k }));
  allArrive('human', 2.6, 130, (k) => ({ extra: 0, out: 300 + 4 * k }));
});

test('a robot runs back at once from 20 gait phases', () => {
  allArrive('robot', 2.2, 160, (k) => ({ extra: 0, out: 300 + 4 * k }));
});

test('a shove still knocks a running human down', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setTerrain(2, 2, -200, -200, 400, 0.8);
    const man = addHuman(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: 0, z: 0 });
    b.setCharacterMove(man.character, 0, 0, 1, 1.8);
    assert.equal(w.apply(b).rejected, 0);
    let falls = 0;
    for (let i = 0; i < 260; i++) {
      if (i === 200) assert.equal(falls, 0);
      if (i >= 200 && i < 230) {
        const c = new CommandBatch();
        // Sideways and level, 1600 N over the whole torso: twice what the feet can grip.
        for (const n of man.torso) c.addForce(n, 200, 0, 0);
        w.apply(c);
      }
      w.step();
      for (const e of w.events()) if (e.kind === EVENT_CHARACTER_FELL) falls++;
    }
    assert.equal(falls, 1);
  } finally {
    w.free();
  }
});
