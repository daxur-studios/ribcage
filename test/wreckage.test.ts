// Plan 038, phase 38.4: what a game does with its wreckage. In WebAssembly, pairs of blocks held by
// one beam that snaps at once: the block that comes off is wreckage, the block that keeps the vessel
// id is not. Expected values come from each policy's rule: what goes, in which order, and when. The
// recorded run replays to one hash without the policies, and `keep` brings every piece through a save.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_VESSEL_RETIRED, NODE_ALIVE, NODE_PARKED } from '../src/core.ts';
import { EventStream } from '../src/events.ts';
import { Recorder, replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';
import { capPieces, fadeAfter, trimWhenBusy, Wreckage, type WreckageInput, type WreckageOptions, type WreckPiece } from '../src/wreckage.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const STIFF = { compliance: 1e-7, damping: 0.002, yieldStrain: 1, breakStrain: 2 };
const PAIRS = 6;

/** A 0.8 m block of 8 nodes and 28 beams at `x`, `z`, its first node `n0`. */
function block(b: CommandBatch, x: number, z: number, n0: number): void {
  const p = Array.from({ length: 8 }, (_, k) => [x + (k & 1 ? 0.8 : 0), k & 2 ? 0.85 : 0.05, z + (k & 4 ? 0.8 : 0)] as const);
  for (const [px, py, pz] of p) b.addNode(px, py, pz, 0.1, 0.05);
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      b.addBeam(n0 + i, n0 + j, { ...STIFF, rest: Math.hypot(p[i]![0] - p[j]![0], p[i]![1] - p[j]![1], p[i]![2] - p[j]![2]) });
    }
  }
}

/** Pair `k` stands at z = 2k: nodes 16k.. keep the id, 16k+8.. come off when the link snaps. */
function pairs(snap: boolean): CommandBatch {
  const b = new CommandBatch();
  b.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  b.setSleeping('park');
  for (let k = 0; k < PAIRS; k++) {
    block(b, 0, 2 * k, 16 * k);
    block(b, 2, 2 * k, 16 * k + 8);
    // 1.2 m between the ends: a rest of 1.1 is 9% strain, past the 5% it holds.
    b.addBeam(16 * k + 1, 16 * k + 8, { compliance: 1e-5, damping: 0, yieldStrain: 0.04, breakStrain: 0.05, rest: snap ? 1.1 : 1.2 });
  }
  b.allCollide('nodes', new Array<boolean>(16 * PAIRS).fill(true));
  return b;
}

interface Run {
  world: World;
  rec: Recorder;
  wreck: Wreckage;
  gone: { step: number; vessel: number }[];
  /** `steps` steps, `update`d after each; `extra` goes in front of the first. */
  go: (steps: number, input?: WreckageInput, extra?: CommandBatch) => WreckPiece[];
}

function start(options: WreckageOptions, snap = true): Run {
  const world = new World(core);
  const rec = new Recorder(world);
  assert.equal(rec.setup(pairs(snap)).rejected, 0);
  const events = EventStream.of(world);
  const wreck = new Wreckage(world, events, options);
  const gone: Run['gone'] = [];
  events.on(EVENT_VESSEL_RETIRED, (e) => gone.push({ step: e.step, vessel: e.vesselA }));
  let next = new CommandBatch();
  return {
    world, rec, wreck, gone,
    go: (steps, input = {}, extra) => {
      const asked: WreckPiece[] = [];
      if (extra !== undefined) next = extra;
      for (let i = 0; i < steps; i++) {
        rec.step(next);
        events.pull();
        next = new CommandBatch();
        asked.push(...wreck.update(next, input));
      }
      return asked;
    },
  };
}

const alive = (w: World, node: number): boolean => (w.snapshot().nodeFlags[node]! & NODE_ALIVE) !== 0;
const blocks = (w: World): boolean[] => Array.from({ length: 2 * PAIRS }, (_, k) => alive(w, 8 * k));
/** Every block but the ones that came off the pairs in `lost`. */
const without = (lost: number[]): boolean[] => Array.from({ length: 2 * PAIRS }, (_, k) => !(k % 2 === 1 && lost.includes(k >> 1)));

test('38.4: no policy keeps every piece, through a save too', () => {
  const r = start({});
  assert.deepEqual(r.go(405), []);
  assert.deepEqual(r.wreck.pieces.map((p) => p.node), Array.from({ length: PAIRS }, (_, k) => 16 * k + 8), 'only what came off');
  assert.ok(r.wreck.pieces.every((p) => p.nodes === 8 && p.rested > 1), 'at rest and counted so');
  const twin = new World(core);
  twin.load(r.world.save());
  assert.equal(twin.stateHash, r.world.stateHash);
  const again = new Wreckage(twin, EventStream.of(twin), { state: JSON.parse(JSON.stringify(r.wreck.state())) });
  const ignore = new CommandBatch();
  for (let i = 0; i < 15; i++) { twin.step(); again.update(ignore); }
  r.go(15);
  assert.deepEqual(again.pieces, r.wreck.pieces, 'the loaded game knows the same wreckage');
  assert.deepEqual(blocks(twin), without([]));
  assert.equal(twin.stateHash, r.world.stateHash);
});

test('38.4: fadeAfter waits for the rest, then for the player to look away, and replays', () => {
  const r = start({ policies: [fadeAfter(3, { outOfSight: true })] });
  let watched = true;
  const input: WreckageInput = { seen: (_x, _y, z) => watched || z > 6 };
  assert.deepEqual(r.go(600, input), [], 'in view');
  assert.ok(r.wreck.pieces.every((p) => p.rested > 3));
  watched = false;
  const asked = r.go(60, input);
  assert.deepEqual(asked.map((p) => p.node), [8, 24, 40], 'the three nearer than z = 6');
  assert.deepEqual(blocks(r.world), without([0, 1, 2]));
  assert.equal(r.gone.length, 3);
  assert.ok((r.world.snapshot().nodeFlags[0]! & NODE_PARKED) !== 0, 'the block 1.2 m away sleeps on');
  const played = replayRecording(() => new World(core), r.rec.finish());
  assert.equal(played.ok, true);
  assert.equal(played.hash, r.world.stateHash);
});

test('38.4: a piece disturbed on its way out starts its rest again', () => {
  const r = start({ policies: [fadeAfter(5)] });
  r.go(240);
  assert.ok(r.wreck.pieces.every((p) => p.rested > 0 && p.rested < 5));
  const kick = new CommandBatch();
  for (let n = 8; n < 16; n++) kick.addForce(n, 0, 900, 0);
  r.go(15, {}, kick);
  assert.equal(r.wreck.pieces[0]!.rested, 0);
  for (let i = 0; i < 900 && r.gone.length < PAIRS; i++) r.go(1);
  assert.equal(r.gone.length, PAIRS);
  const last = r.gone.at(-1)!;
  assert.ok(last.step > r.gone[0]!.step + 60, `the kicked one went last, at ${last.step} after ${r.gone[0]!.step}`);
  assert.deepEqual(blocks(r.world), without([0, 1, 2, 3, 4, 5]));
});

test('38.4: capPieces keeps the count, farthest or oldest first, a few at a time', () => {
  const far = start({ policies: [capPieces(2, 'farthest')], atOnce: 3 });
  const asked = far.go(120, { eye: [2.4, 0, 0] });
  assert.deepEqual(asked.map((p) => p.node), [88, 72, 56, 40], 'farthest first');
  assert.deepEqual(far.gone.map((g) => g.step), [16, 16, 16, 31], 'three in one look, the last in the next');
  assert.deepEqual(blocks(far.world), without([2, 3, 4, 5]));
  assert.throws(() => start({ policies: [capPieces(1, 'farthest')] }).go(30), /eye/);

  // Oldest: a piece added later outlives those that came off at the start.
  const old = start({ policies: [capPieces(1)] });
  old.go(5);
  old.wreck.add(0);
  old.go(60);
  assert.deepEqual(old.wreck.pieces.map((p) => p.node), [0]);
  assert.deepEqual(blocks(old.world), without([0, 1, 2, 3, 4, 5]));
});

test('38.4: trimWhenBusy acts only over its budget, on what is out of sight first', () => {
  const r = start({ policies: [trimWhenBusy(8)], atOnce: 1 });
  const input: WreckageInput = { eye: [0, 0, 0], seen: (_x, _y, z) => z > 3, stepMs: 7 };
  assert.deepEqual(r.go(300, input), []);
  // Pairs 0 and 1 are out of sight. The others go after them, the farthest first.
  const asked = r.go(60, { ...input, stepMs: 12 });
  assert.deepEqual(asked.map((p) => p.node), [24, 8, 88, 72]);
  assert.deepEqual(r.go(30, input), [], 'back under it');
});

test('38.4: a guarded part stays whichever id it has, and a cut that is no break is no wreckage', () => {
  const r = start({ policies: [capPieces(0)] });
  r.wreck.guard(8); // the part that comes off with a new id
  r.go(60);
  assert.equal(alive(r.world, 8), true, 'guarded');
  assert.equal(alive(r.world, 0), false, 'what it left behind is the wreckage');
  assert.deepEqual(blocks(r.world).slice(2), without([1, 2, 3, 4, 5]).slice(2));

  const cut = start({ policies: [capPieces(0)] }, false);
  cut.go(30);
  const b = new CommandBatch();
  b.deleteBeam(28 * 2);
  cut.go(60, {}, b);
  assert.deepEqual(blocks(cut.world), without([]), 'let go on purpose');
  const of = cut.world.vessels().nodeVessel;
  assert.notEqual(of[0], of[8], 'though it did come apart');
});
