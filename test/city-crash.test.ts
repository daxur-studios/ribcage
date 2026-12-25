/** A hundred towers on one ground: those nothing reaches stay out of the simulation, those that are hit go in and come down, the same way twice. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { CityCrash } from '../src/city-crash.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: CityCrash, seconds: number): void => { for (let i = 0; i < seconds / c.dt; i++) { c.step(); heartbeat(c.tick * c.dt); } };

test('a city nothing touches has nothing in the simulation', () => {
  const c = new CityCrash(core);
  try {
    assert.equal(c.blocks.length, 100);
    run(c, 5);
    assert.equal(c.awake, 0);
    assert.equal(c.live.length, 0);
    assert.deepEqual(c.pos, c.was);
  } finally { c.dispose(); }
});

test('a building put in stands as it stood, and is left out again', () => {
  const c = new CityCrash(core);
  try {
    const before = c.pos.slice(), i = c.tallest(1)[0]!, { joint, joints } = c.blocks[i]!;
    c.wake(i);
    let moved = 0;
    for (let t = 0; t < 6 / c.dt; t++) {
      c.step();
      for (let k = joint * 3; k < (joint + joints) * 3; k++) moved = Math.max(moved, Math.abs(c.pos[k]! - before[k]!));
    }
    assert.equal(c.awake, 1);
    assert.equal(c.brokenCount, 0);
    assert.ok(moved < 0.5, `it moved ${moved} m on being put in`);
    run(c, 4);
    assert.equal(c.awake, 0);
    assert.equal(c.world.snapshot().nodeFlags.filter(f => f & 1).length, 0, 'the engine still holds joints');
    assert.deepEqual(c.pos, before);
  } finally { c.dispose(); }
});

test('a falling tower brings others into it, only those near, the same way twice', () => {
  const fall = (): [bigint, number, number, number[]] => {
    const c = new CityCrash(core), first = c.tallest(5), kept = c.pos.slice();
    let most = 0;
    const seen = new Set<number>();
    try {
      c.cut(first.flatMap(i => c.supports(i, 1, 0)));
      for (let t = 0; t < 30 / c.dt; t++) {
        c.step();
        most = Math.max(most, c.awake);
        c.out.forEach((o, i) => {
          if (!o) { seen.add(i); return; }
          // Rubble must not rise inside a building that is left out.
          const { x, z } = c.plan[i]!;
          assert.ok(c.groundAt(x, z) < 1, `rubble rose ${c.groundAt(x, z)} m inside building ${i}`);
        });
        heartbeat(c.tick * c.dt);
      }
      assert.ok(most > 5, `only ${most} buildings were ever in the simulation`);
      assert.ok(most < 40, `${most} buildings were in the simulation at once`);
      const hit = c.blocks.filter(({ beam, beams }, i) => !first.includes(i) && c.broken.subarray(beam, beam + beams).some(b => b)).length;
      assert.ok(hit > 0, 'no neighbour was damaged');
      assert.ok(c.down >= 5, `${c.down} down`);
      c.blocks.forEach(({ joint, joints }, i) => { if (!seen.has(i)) for (let k = joint * 3; k < (joint + joints) * 3; k++) assert.equal(c.pos[k], kept[k]); });
      assert.ok(c.pos.every(v => Number.isFinite(v) && Math.abs(v) < 5000), 'every joint is still near the city');
      return [c.world.stateHash, c.brokenCount, c.settledCount, [...seen]];
    } finally { c.dispose(); }
  };
  assert.deepEqual(fall(), fall());
});
