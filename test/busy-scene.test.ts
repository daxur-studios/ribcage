// Plan 038, phase 38.1: the busy scene (src/busy-scene.ts) does what it says, on a small field: the
// blocks rest, on rock and sand, under a steered plane; the crash and the blast break and wake
// things; most of it rests again; a new block wakes nothing; and two runs give one hash. What it
// costs is measured by scripts/busy-scene-cost.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BUSY_BLAST_STEP, BUSY_CRASH_STEP, BUSY_SPAWN_STEP, BUSY_STEPS, busyScene } from '../src/busy-scene.ts';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_PARK, EVENT_UNPARK } from '../src/core.ts';
import { World } from '../src/world.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}.craft.json`, import.meta.url), 'utf8');
const crafts = { plane: fixture('plane'), raft: fixture('raft'), hopper: fixture('hopper') };
const BLOCKS = 144;

function run(steps: number): { parked: number[]; broken: number; woke: number[]; hash: bigint } {
  const scene = busyScene(crafts, BLOCKS);
  const w = new World(core);
  assert.equal(w.apply(scene.setup).rejected, 0);
  const batch = new CommandBatch();
  const parked: number[] = [];
  const woke: number[] = [];
  let now = 0;
  let broken = 0;
  for (let s = 0; s < steps; s++) {
    batch.clear();
    scene.script(s, batch);
    if (batch.count > 0) assert.equal(w.apply(batch).rejected, 0);
    w.step();
    let up = 0;
    for (const e of w.events()) {
      if (e.kind === EVENT_PARK) now++;
      else if (e.kind === EVENT_UNPARK) up++;
      else if (e.kind === EVENT_BREAK) broken++;
    }
    now -= up;
    parked.push(now);
    woke.push(up);
    heartbeat(s / 60);
  }
  const hash = w.stateHash;
  w.free();
  return { parked, broken, woke, hash };
}

test('the busy scene rests, breaks, wakes and rests again', () => {
  const a = run(BUSY_STEPS);
  // The blocks, two rovers, the hopper, and the third rover with the block on its deck as one.
  const all = BLOCKS + 4;
  assert.equal(a.parked[BUSY_CRASH_STEP - 1], all, 'everything on the ground rests, the plane steered four times a second');
  assert.equal(a.woke.slice(300, BUSY_CRASH_STEP).reduce((x, y) => x + y, 0), 0, 'steering woke something');
  assert.ok(a.broken > 20, `only ${a.broken} beams broke`);
  assert.ok(Math.min(...a.parked.slice(BUSY_BLAST_STEP, BUSY_BLAST_STEP + 60)) < all / 2, 'the blast left most of the field asleep');
  assert.ok(a.parked[BUSY_BLAST_STEP + 60]! > all / 2, `${a.parked[BUSY_BLAST_STEP + 60]} of ${all} rest a second after the blast`);
  assert.ok(a.parked[BUSY_BLAST_STEP + 300]! > 0.7 * all, `${a.parked[BUSY_BLAST_STEP + 300]} of ${all} rest five seconds after the blast`);
  assert.equal(a.woke[BUSY_SPAWN_STEP], 0, 'building a block woke something');
});

test('two runs of the busy scene give one hash', () => {
  assert.equal(run(BUSY_BLAST_STEP + 60).hash, run(BUSY_BLAST_STEP + 60).hash);
});
