// Plan 028, phase 28.6: the robot seated on the rover, driven into a wall at about 10 m/s, is thrown
// out with the seat's momentum. The same command bytes are replayed natively in core/tests/seat.rs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_EJECTED, EVENT_SEATED } from '../src/core.ts';
import { seatWallScene } from '../src/seat-scenes.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

test('the wall scene fixture is what the generator writes', () => {
  const b = new CommandBatch();
  seatWallScene(b);
  assert.deepEqual(Buffer.from(b.bytes), readFileSync(new URL('./fixtures/seat-wall.cmds', import.meta.url)), 'run node scripts/seat-wall-fixture.mjs');
});

test('a rover driven into a wall at 10 m/s throws the seated robot out with its momentum', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    const { rover, robot } = seatWallScene(b);
    assert.equal(w.apply(b).rejected, 0);
    const seatX = 3 * rover.seat.node;
    let prev = w.positions().slice();
    let speed = 0;
    let seated = 0;
    let out = null as { step: number; value: number; before: number; torso: number[] } | null;
    for (let s = 0; s < 420; s++) {
      w.step();
      const p = w.positions();
      for (const e of w.events()) {
        if (e.kind === EVENT_SEATED) seated++;
        if (e.kind === EVENT_EJECTED) {
          assert.equal(out, null, 'thrown out twice');
          const torso = [0, 0, 0];
          for (const n of robot.torso) for (let a = 0; a < 3; a++) torso[a]! += ((p[3 * n + a]! - prev[3 * n + a]!) * 60) / robot.torso.length;
          out = { step: s, value: e.value, before: speed, torso };
        }
      }
      // The seat's speed over the last step before the impact slowed it.
      const v = (p[seatX]! - prev[seatX]!) * 60;
      if (!out && v > speed) speed = v;
      prev = p.slice();
    }
    assert.equal(seated, 1);
    assert.ok(out, 'never thrown out');
    assert.ok(out.before > 9.8, `the rover only reached ${out.before.toFixed(2)} m/s`);
    // The event's value is the robot's momentum over its mass just after ejection.
    // Over eight speeds it is off by up to 1.7% (ER 014, 2026-12-24).
    assert.ok(Math.abs(out.value - out.before) < 0.02 * out.before, `thrown at ${out.value} m/s, the seat had ${out.before}`);
    assert.ok(out.torso[0]! > 0.98 * out.before, `torso moves ${out.torso.map((x) => x.toFixed(2)).join(', ')}`);
    console.log(`ejected at step ${out.step}: ${out.value.toFixed(3)} m/s, seat ${out.before.toFixed(3)} m/s; hash 0x${w.stateHash.toString(16)}`);
    // The native replay of the same commands reaches this hash (core/tests/seat.rs).
    assert.equal(w.stateHash, 0xc2430a5f82d6832fn);
  } finally {
    w.free();
  }
});
