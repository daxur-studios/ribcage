// Plan 028, phase 28.8: googly eyes. They change no hash, they look the same at any frame rate, and
// a knock sends them spinning.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { catEyes, GooglyEyes, walkerEyes } from '../src/googly.ts';
import { addCat } from '../src/parts/cat.ts';
import { addHuman } from '../src/parts/human.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

const DT = 1 / 60;
const SETTLE = 180;
const KNOCK = 40;

interface Run {
  hash: bigint;
  /** Every pupil's x, y and speed after every step. */
  trace: number[][];
}

/**
 * A human and a cat on flat ground for `steps` steps, driven by a screen at `fps` frames a second the
 * way a page drives them: fixed sim steps out of the time each frame brings. From step `SETTLE` the
 * human's torso is turned over by a couple for `KNOCK` steps.
 */
function run(fps: number, steps: number, withEyes: boolean): Run {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setTerrain(2, 2, -20, -20, 40, 0.8);
    const human = addHuman(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: 0, z: 0 });
    const cat = addCat(b, { node: human.nodeCount, segment: human.segmentCount, joint: human.jointCount, character: 1 }, { x: 2, y: 0, z: 0 });
    assert.equal(w.apply(b).rejected, 0);
    const eyes = withEyes ? new GooglyEyes([...walkerEyes(human), ...catEyes(cat)]) : null;
    const trace: number[][] = [];
    let done = 0;
    let owed = 0;
    while (done < steps) {
      owed += 1 / fps;
      for (; owed >= DT - 1e-9 && done < steps; owed -= DT, done++) {
        if (done >= SETTLE && done < SETTLE + KNOCK) {
          const push = new CommandBatch();
          for (let k = 0; k < 8; k++) push.addForce(human.torso[k]!, (k & 2 ? 1 : -1) * 1500, 0, 0);
          w.apply(push);
        }
        w.step();
        if (!eyes) continue;
        eyes.step(w.positions());
        trace.push(eyes.eyes.flatMap((e) => [e.x, e.y, Math.hypot(e.vx, e.vy)]));
      }
    }
    return { hash: w.stateHash, trace };
  } finally {
    w.free();
  }
}

/** The fastest pupil of the human's two eyes in steps `from` to `to`. */
function fastest(trace: number[][], from: number, to: number): number {
  return Math.max(...trace.slice(from, to).flatMap((s) => [s[2]!, s[5]!]));
}

test('the eyes change no hash', () => {
  assert.equal(run(60, 300, true).hash, run(60, 300, false).hash);
});

test('the pupils match at 30, 60 and 144 frames a second', () => {
  const at60 = run(60, 300, true).trace;
  assert.equal(at60.length, 300);
  assert.deepEqual(run(30, 300, true).trace, at60);
  assert.deepEqual(run(144, 300, true).trace, at60);
});

test('pupils rest in the middle of a standing head, and a knock sends them to the rim', () => {
  const { trace } = run(60, SETTLE + 120, true);
  const quiet = fastest(trace, SETTLE - 30, SETTLE);
  const knocked = fastest(trace, SETTLE, SETTLE + 120);
  console.log(`pupil speed: standing ${quiet.toFixed(3)} m/s, knocked ${knocked.toFixed(3)} m/s`);
  assert.ok(quiet < 0.05, `a standing head's pupils move at ${quiet} m/s`);
  assert.ok(knocked > 0.5, `a knocked head's pupils only reach ${knocked} m/s`);
  // At rest the pupil is in the middle of the disc; the room to the rim is 36 mm less 17 mm.
  const [x, y] = trace[SETTLE - 1]!;
  assert.ok(Math.hypot(x!, y!) < 0.002, `rest at ${x}, ${y}`);
  const reach = Math.max(...trace.slice(SETTLE).map((s) => Math.hypot(s[0]!, s[1]!)));
  assert.ok(reach > 0.017, `a knocked head's pupils only swing ${reach} m out`);
});
