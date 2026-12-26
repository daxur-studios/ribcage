/**
 * Plan 034, 34.7: a deck hung from gas cells floats, and a plane into a cell, a mount or the deck
 * costs the lift and the parts it should.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BalloonBase, type BalloonOptions, burns, liftPerM3, PLACES } from '../src/balloon-base.ts';
import { Core } from '../src/core.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const text = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');
const hit = (y: number): BalloonOptions => ({ plane: { text, at: [0, y], rate: 7 } });

/** Runs a base and reports what is left of it. */
function run(options: BalloonOptions, seconds: number, puncture = 0) {
  const s = new BalloonBase(core, options), start = s.height;
  s.cells[2]!.puncture = puncture;
  for (let i = 0; i < 60 * seconds; i++) s.step();
  const out = {
    fell: start - s.height, sinking: s.sinking, hash: s.world.physicsHash,
    lift: s.cells.map((c) => (s.attached(c) ? 6 * c.liftN / s.fullLiftN : 0)),
    torn: s.cells.map((c) => s.broken(c.fabric)), mounts: s.cells.map((c) => s.broken(c.mount)),
    deck: s.broken(s.deckBeams.map((_, i) => s.planeBeams.length + i)),
  };
  s.free();
  return out;
}

test('left alone it floats level and nothing breaks', () => {
  const r = run({}, 8);
  assert.ok(Math.abs(r.fell) < 2, `moved ${r.fell} m`);
  assert.deepEqual([...r.torn, ...r.mounts, r.deck], new Array(13).fill(0));
});

test('a small hole leaks slowly from one cell', () => {
  const r = run({}, 8, 0.5);
  assert.ok(r.lift[2]! > 0.85 && r.lift[2]! < 0.98, `lift ${r.lift[2]}`);
  assert.ok(r.lift.every((l, i) => i === 2 || l > 0.99));
});

test('a plane into a cell tears it, empties it and the base sinks on the rest', () => {
  const r = run(hit(17.5), 4);
  assert.ok(r.torn[2]! > 0 && r.lift[2]! < 0.05);
  assert.ok([0, 1, 4, 5].every((i) => r.lift[i]! > 0.98), 'the outer cells hold');
  assert.ok(r.fell > 3, `fell ${r.fell} m`);
});

test('a plane into a mount frees a cell that is still full', () => {
  const r = run(hit(2.5), 4);
  assert.equal(r.mounts[2], 4);
  assert.equal(r.torn[2], 0);
  assert.equal(r.lift[2], 0);
  assert.ok(r.fell > 3);
});

test('a plane into the deck breaks the deck', () => assert.ok(run(hit(-1.2), 3).deck > 5));

test('hydrogen burns on Earth and not on Venus', () => {
  const earth = run({ ...hit(17.5), gas: 'hydrogen', place: 'earth' }, 3), venus = run({ ...hit(17.5), gas: 'hydrogen' }, 3);
  assert.ok(earth.torn[2]! > 50, `${earth.torn[2]} edges on Earth`);
  assert.ok(venus.torn[2]! < 15, `${venus.torn[2]} edges on Venus`);
  assert.equal(burns('helium', PLACES.earth), false);
});

test('breathable air lifts on Venus only', () => {
  assert.ok(liftPerM3('air', PLACES.venus) > 4);
  assert.equal(liftPerM3('air', PLACES.earth), 0);
});

test('the same crash gives the same result', () => assert.equal(run(hit(17.5), 2).hash, run(hit(17.5), 2).hash));
