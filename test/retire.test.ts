// Plan 038, phase 38.3: taking a whole piece out of the world through the host API. Two blocks fall
// side by side in WebAssembly; one goes, its event reaches the event layer with the vessel's id and
// node count, the next piece takes its slots, and the recorded run replays to the same hash.
// core/tests/retire.rs checks the wakes, refusals, saves and real craft natively.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, REJECTED } from '../src/commands.ts';
import { Core, EVENT_VESSEL_RETIRED } from '../src/core.ts';
import { EVENT_NAMES, EventStream } from '../src/events.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const SPEC = { compliance: 1e-7, damping: 0.002, yieldStrain: 1, breakStrain: 2 };

/** A 0.8 m block of 8 nodes and 28 beams at `x`, its first node `n0`. */
function block(b: CommandBatch, x: number, n0: number): void {
  const p = Array.from({ length: 8 }, (_, k) => [x + (k & 1 ? 0.8 : 0), k & 2 ? 0.95 : 0.15, k & 4 ? 0.8 : 0] as const);
  for (const [px, py, pz] of p) b.addNode(px, py, pz, 0.1, 0.05);
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      b.addBeam(n0 + i, n0 + j, { ...SPEC, rest: Math.hypot(p[i]![0] - p[j]![0], p[i]![1] - p[j]![1], p[i]![2] - p[j]![2]) });
    }
  }
}

test('38.3: a piece goes whole, says so, and leaves its slots to the next', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const run = (): { hash: bigint; seen: unknown[]; added: number } => {
    const w = new World(core);
    try {
      const events = EventStream.of(w);
      const seen: unknown[] = [];
      events.on(EVENT_VESSEL_RETIRED, (e) => seen.push([EVENT_NAMES[e.kind], e.step, e.size, e.vesselA === e.index]));
      const setup = new CommandBatch();
      setup.setTerrain(33, 33, -8, -8, 0.5, 0.8);
      block(setup, -3, 0);
      block(setup, 3, 8);
      setup.allCollide('nodes', new Array<boolean>(16).fill(true));
      assert.equal(w.apply(setup).rejected, 0);
      for (let i = 0; i < 30; i++) { w.step(); events.pull(); }
      const cut = new CommandBatch();
      cut.retireVessel(12);
      cut.retireVessel(12);
      assert.deepEqual([...w.apply(cut).results], [1, REJECTED]);
      const again = new CommandBatch();
      again.addNode(3, 2, 0, 1, 0.05);
      const added = w.apply(again).results[0]!;
      for (let i = 0; i < 30; i++) { w.step(); events.pull(); }
      return { hash: w.stateHash, seen, added };
    } finally { w.free(); }
  };
  const first = run();
  assert.deepEqual(first.seen, [['vessel-retired', 31, 8, true]]);
  assert.equal(first.added, 8, 'the lowest freed slot');
  assert.deepEqual(run(), first);
});
