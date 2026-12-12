// Plan 025, phase 25.4: packing for rails through the host API. A free truss packs, holds still in
// WebAssembly for 300 steps, reads back its rigid state, and unpacks moved and turned with the
// host's velocity: the shape keeps, the momentum is the host's. core/tests/pack.rs checks the
// same rules natively in more detail.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, REJECTED } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

function lengths(p: Float64Array, beams: [number, number][]): number[] {
  return beams.map(([a, b]) => Math.hypot(p[3 * a]! - p[3 * b]!, p[3 * a + 1]! - p[3 * b + 1]!, p[3 * a + 2]! - p[3 * b + 2]!));
}

test('25.4: a truss packs, holds, and unpacks moved with the host velocity', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const w = new World(core);
  const b = new CommandBatch();
  const spec = { rest: 0, compliance: 1e-6, damping: 0, yieldStrain: 0.05, breakStrain: 0.2 };
  const beams: [number, number][] = [];
  for (let i = 0; i <= 3; i++) {
    b.addNode(0.5 * i, 100, 0, 1, 0.03);
    b.addNode(0.5 * i, 100.5, 0, 1, 0.03);
  }
  for (let i = 0; i < 3; i++) {
    const [b0, t0, b1, t1] = [2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 3];
    for (const [x, y, r] of [[b0, b1, 0.5], [t0, t1, 0.5], [b1, t1, 0.5], [b0, t1, Math.SQRT2 * 0.5]] as const) {
      b.addBeam(x, y, { ...spec, rest: r });
      beams.push([x, y]);
    }
  }
  b.addBeam(0, 1, { ...spec, rest: 0.5 });
  beams.push([0, 1]);
  assert.equal(w.apply(b).rejected, 0);
  for (let s = 0; s < 20; s++) w.step();

  const p = new CommandBatch();
  p.packVessel(3);
  assert.deepEqual([...w.apply(p).results], [1]);
  const [rec] = w.packed();
  assert.ok(rec);
  assert.equal(rec.node, 0);
  assert.equal(rec.mass, 8);
  const before = w.positions().slice();
  const len0 = lengths(before, beams);
  for (let s = 0; s < 300; s++) w.step();
  assert.deepEqual(w.positions(), before, 'packed: nothing moved');

  const again = new CommandBatch();
  again.packVessel(0);
  assert.deepEqual([...w.apply(again).results], [REJECTED], 'already packed');

  const u = new CommandBatch();
  u.setMove([2.0e5, 0, 0], [0, 1.5, 0]);
  u.unpackVessel(0, [7000, 0, 0], [0, 0.1, 0]);
  assert.deepEqual([...w.apply(u).results], [1, 1]);
  assert.equal(w.packed().length, 0);
  const len1 = lengths(w.positions(), beams);
  const worst = Math.max(...len1.map((l, k) => Math.abs(l - len0[k]!)));
  assert.ok(worst < 1e-6, `shape off by ${worst}`);
  const props = w.vesselProps(0);
  assert.ok(Math.abs(props.momentum[0] - 8 * 7000) < 1e-6, `momentum ${props.momentum}`);
  for (let s = 0; s < 100; s++) w.step();
  assert.ok(!w.events().some((e) => e.kind === 2), 'nothing breaks');
  w.free();
});
