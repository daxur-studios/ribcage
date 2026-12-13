/**
 * Plan 030, phase 30.7: the craft page's "Surface loads" scene, run headless step for step as the
 * page runs it (one step a call, the script reading the last step's erosion table). The load erodes
 * regolith and sand but never the pad, the debris stays inside its bound, the parked rover stands
 * unbroken, and two runs end on the same hash.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN, Core } from '../src/core.ts';
import { DEBRIS_MAX, surfaceScenario, T } from '../src/surface-scene.ts';
import { World } from '../src/world.ts';
import { Checkpoints } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

interface Outcome {
  hash: bigint;
  eroded: { regolith: number; sand: number; pad: number };
  debris: number;
  broken: number;
  /** The rover's chassis: lowest and highest node heights at the end, m. */
  low: number;
  high: number;
  nodes: number;
}

function run(): Outcome {
  const world = new World(core);
  try {
    const s = surfaceScenario();
    assert.equal(world.apply(s.flight.setup).rejected, 0);
    s.bind!(world);
    const roverNodes = s.flight.loaded.craft.nodes.length;
    for (let step = 0; step < s.steps!; step++) {
      const batch = new CommandBatch();
      s.script!(batch, step);
      assert.equal(world.apply(batch).rejected, 0, `step ${step}`);
      world.step();
    }
    let broken = 0;
    const snap = world.snapshot();
    for (const f of snap.beams.flags) if (f & BEAM_BROKEN) broken++;
    const pos = world.positions();
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < roverNodes; i++) {
      low = Math.min(low, pos[3 * i + 1]!);
      high = Math.max(high, pos[3 * i + 1]!);
    }
    return { hash: world.stateHash, eroded: s.eroded(), debris: s.debris(), broken, low, high, nodes: world.nodeCount };
  } finally {
    world.free();
  }
}

test('the exhaust erodes regolith and sand, not the pad; debris stays bounded; the rover stands; the run repeats', () => {
  const cp = new Checkpoints(2, 'runs');
  cp.next('first');
  const a = run();
  cp.next('second');
  const b = run();
  console.log(
    `eroded kg: regolith ${a.eroded.regolith.toFixed(1)}, sand ${a.eroded.sand.toFixed(1)}, pad ${a.eroded.pad.toFixed(1)}; debris ${a.debris}; ` +
      `broken ${a.broken}; rover y ${a.low.toFixed(3)}..${a.high.toFixed(3)}; nodes ${a.nodes}; hash 0x${a.hash.toString(16)} after ${T.end} steps`,
  );
  assert.equal(a.hash, b.hash);
  assert.ok(a.eroded.regolith > 50, `regolith ${a.eroded.regolith} kg`);
  assert.ok(a.eroded.sand > 10, `sand ${a.eroded.sand} kg`);
  assert.equal(a.eroded.pad, 0);
  assert.ok(a.debris > 20 && a.debris <= DEBRIS_MAX, `debris ${a.debris}`);
  assert.equal(a.broken, 0);
  assert.ok(a.low > -0.1 && a.high < 1.5, `rover y ${a.low}..${a.high}`);
});
