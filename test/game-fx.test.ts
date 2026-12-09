// Plan 024, phase 24.4: the sound and effects example (src/examples/game-fx.ts). Three recorded
// scenes replay with the example listening and without it: the replay must still match the
// recording's hashes and end on the same state hash, the example must make the sounds and
// particles each scene calls for, bigger events must be louder, and the example's cost per step
// (pull plus update, listeners included) is printed for the engineering record.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { EventStream } from '../src/events.ts';
import { DUST, GameFx, SPARK, SPRAY, type Tone } from '../src/examples/game-fx.ts';
import { decodeRecording, Player } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

interface Run {
  hash: bigint;
  steps: number;
  fxMs: number;
  fx: GameFx | null;
  tones: Tone[];
}

async function replay(core: Core, name: string, withFx: boolean): Promise<Run> {
  const rec = decodeRecording(new Uint8Array(readFileSync(new URL(`./fixtures/${name}.rcrd`, import.meta.url))));
  const world = new World(core);
  try {
    const p = new Player(world, rec);
    p.start();
    const tones: Tone[] = [];
    const stream = withFx ? EventStream.of(world) : null;
    const fx = stream ? new GameFx(stream, { sink: { play: (t) => tones.push({ ...t }) } }) : null;
    let steps = 0;
    let fxMs = 0;
    while (!p.done) {
      p.advance();
      steps++;
      if (stream && fx) {
        const t0 = performance.now();
        stream.pull();
        fx.update();
        fxMs += performance.now() - t0;
      }
    }
    assert.equal(p.mismatch, null, `${name}: the replay's hashes differ (fx ${withFx ? 'on' : 'off'})`);
    return { hash: world.stateHash, steps, fxMs, fx, tones };
  } finally {
    world.free();
  }
}

test('the example never moves the hash, and makes each scene\'s sounds and particles', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const lines: string[] = [];
  const want: [string, (r: Run) => void][] = [
    [
      'weak-bridge',
      (r) => {
        assert.ok(r.fx!.played.snap > 0, 'snaps');
        assert.ok(r.fx!.spawned[SPARK] > 0, 'sparks');
      },
    ],
    [
      'catch-ram-crush',
      (r) => {
        assert.ok(r.fx!.played.thud + r.fx!.played.scrape > 0, 'thuds or scrapes');
        assert.ok(r.fx!.spawned[SPARK] + r.fx!.spawned[DUST] > 0, 'sparks or dust');
      },
    ],
    [
      'raft-breach',
      (r) => {
        assert.ok(r.fx!.played.splash > 0, 'splashes');
        assert.ok(r.fx!.spawned[SPRAY] > 0, 'spray');
      },
    ],
  ];
  for (const [name, check] of want) {
    const on = await replay(core, name, true);
    const off = await replay(core, name, false);
    assert.equal(on.hash, off.hash, `${name}: state hash with the example on and off`);
    check(on);
    for (const t of on.tones) assert.ok(t.gain > 0 && t.gain < 1 && t.freq > 0 && t.seconds > 0, `${name}: tone in range`);
    const fx = on.fx!;
    lines.push(
      `${name}: ${on.steps} steps, ${(fx.played.thud + fx.played.scrape + fx.played.snap + fx.played.creak + fx.played.splash)} tones ` +
        `(${JSON.stringify(fx.played)}, dropped ${fx.dropped}), particles ${JSON.stringify(fx.spawned.slice(1))}, ` +
        `cost ${((on.fxMs / on.steps) * 1000).toFixed(1)} µs/step`,
    );
  }
  console.log(lines.join('\n'));
});

test('bigger events are louder and lower', async () => {
  // Drive the example with a fake stream: two impacts of different size in one step.
  const listeners: ((e: unknown) => void)[] = [];
  const fake = { on: (_k: number, fn: (e: unknown) => void) => (listeners.push(fn), () => {}) } as unknown as EventStream;
  const tones: Tone[] = [];
  const fx = new GameFx(fake, { sink: { play: (t) => tones.push({ ...t }) } });
  const impact = listeners[0]!;
  const base = { step: 1, node: 0, vesselA: 0, vesselB: 1, x: 0, y: 0, z: 0, value: 0, index: 0, kind: 13 };
  impact({ ...base, size: 50, speed: 3 });
  impact({ ...base, size: 5000, speed: 12 });
  fx.update();
  assert.equal(tones.length, 2);
  // Played loudest first.
  assert.ok(tones[0]!.gain > tones[1]!.gain);
  assert.ok(tones[0]!.freq < tones[1]!.freq);
  assert.equal(tones[0]!.kind, 'thud');
  assert.ok(fx.alive > 0);
  // Particles fall and expire.
  for (let i = 0; i < 600; i++) fx.update();
  assert.equal(fx.alive, 0);
});
