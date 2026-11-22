/**
 * Purpose: plan 008, phase 8.12a: the read of the step's craft pairs. After every step of the
 * hopper landing on the rover (`src/collision-scenes.ts`), the WebAssembly read folds to the same
 * digest as `World::craft_pairs()` natively (`core/tests/collide_scenes.rs` checks the boundary
 * read against the core there, to the bit, and pins the digest), and the same read gathered by
 * `SimHost` frame calls, with islands on pool lanes and passed through a structured clone as a
 * worker's reply is, equals the main-thread one. Reading changes nothing: the scene still ends on
 * its recorded hash. `test/threads-browser.test.ts` checks the same digest through real workers.
 * Value: the craft page (8.12) can draw the step's contact points from the core's own pairs.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { HOPPER_FILE, hopperOnRover, runScene } from '../src/collision-scenes.ts';
import { Core, type CraftPairView } from '../src/core.ts';
import { decodeRecording } from '../src/recording.ts';
import { PoolFailure, SimHost, type FrameResult, type Lane } from '../src/sim-host.ts';
import { HOPPER_PAIRS_DIGEST, PairDigest, recordingThreadScene } from '../src/thread-scenes.ts';

const WASM = new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const fixtureText = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const fixtureBytes = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/** A pool lane on its own core, answering on a later turn as a worker would. */
class CoreLane implements Lane {
  islands = 0;
  readonly #core: Core;
  readonly #h: number;
  constructor(core: Core) {
    this.#core = core;
    this.#h = core.hostNew();
  }
  async solve(tasks: Uint8Array[]): Promise<Uint8Array[]> {
    await new Promise((r) => setTimeout(r, 0));
    this.islands += tasks.length;
    return tasks.map((t) => {
      const reply = this.#core.taskRun(this.#h, t);
      if (reply === null) throw new PoolFailure('unreadable task (test)');
      return reply;
    });
  }
  close(): void {}
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

const same = (x: CraftPairView, y: CraftPairView): boolean =>
  (['kind', 'a', 'b', 'gap', 'pa', 'pb'] as const).every((k) => {
    const [p, q] = [new Uint8Array(x[k].buffer, x[k].byteOffset, x[k].byteLength), new Uint8Array(y[k].buffer, y[k].byteOffset, y[k].byteLength)];
    return p.length === q.length && p.every((b, i) => b === q[i]);
  });

test('the craft pair read after every step of the hopper on the rover is the native search, to the bit', async () => {
  const core = await Core.load(WASM);
  const digest = new PairDigest();
  let most = 0;
  let touched = -1;
  const { metrics } = runScene(core, hopperOnRover(fixtureText(HOPPER_FILE)), (world, s) => {
    const pairs = world.craftPairs();
    assert.ok(same(pairs, world.craftPairs()), `step ${s}: a second read differs`);
    const n = pairs.kind.length;
    for (let i = 0; i < n; i++) {
      assert.ok(pairs.kind[i]! <= 2 && pairs.a[i]! < world.nodeCount + world.beamCount, `step ${s}: pair ${i} is not a pair`);
      if (i > 0) {
        const [k0, a0, b0, k1, a1, b1] = [pairs.kind[i - 1]!, pairs.a[i - 1]!, pairs.b[i - 1]!, pairs.kind[i]!, pairs.a[i]!, pairs.b[i]!];
        assert.ok(k0 < k1 || (k0 === k1 && (a0 < a1 || (a0 === a1 && b0 < b1))), `step ${s}: pairs not sorted by kind, a, b`);
      }
    }
    if (n > 0 && touched < 0) touched = s;
    most = Math.max(most, n);
    digest.add(pairs);
  });
  assert.ok(most > 0 && touched > 0, 'the hopper touched the rover');
  console.log(`hopper on rover: first pairs at step ${touched}, at most ${most} in a step, digest 0x${digest.value.toString(16)}`);
  assert.equal(digest.value, HOPPER_PAIRS_DIGEST, 'the WebAssembly read folds to the native digest');
  assert.equal(metrics.hash, decodeRecording(fixtureBytes('collide-hopper.rcrd')).finalHash, 'reading the pairs moved no hash');
});

test('a frame call gathers the pair read, the same with islands on pool lanes as on one thread', { timeout: 600_000 }, async () => {
  const scene = recordingThreadScene('collide-hopper.rcrd', fixtureBytes('collide-hopper.rcrd'));
  const run = async (pool: number): Promise<{ digest: bigint; hash: bigint; reads: CraftPairView[]; pooled: number }> => {
    const lanes = await Promise.all(Array.from({ length: pool }, async () => new CoreLane(await Core.load(WASM))));
    const host = new SimHost(await Core.load(WASM), lanes);
    const digest = new PairDigest();
    const reads: CraftPairView[] = [];
    let hash = 0n;
    for (let s = 0; s < scene.steps; s++) {
      const res = (await host.call('frame', [{ lists: [concat(scene.before(s))], start: s, after: [['craftPairs']] }])) as FrameResult;
      // What a worker's reply goes through on its way to the page.
      const pairs = structuredClone(res.after![0]) as CraftPairView;
      digest.add(pairs);
      if (s % 30 === 29) reads.push(pairs);
      hash = res.hash;
    }
    return { digest: digest.value, hash, reads, pooled: lanes.reduce((n, l) => n + l.islands, 0) };
  };
  const main = await run(0);
  assert.equal(main.digest, HOPPER_PAIRS_DIGEST, 'one thread: the native digest');
  assert.equal(main.hash, scene.hash, 'one thread: the recorded hash');
  const pooled = await run(2);
  assert.ok(pooled.pooled > 0, 'islands went to the pool lanes');
  assert.equal(pooled.digest, main.digest, 'two pool lanes: the same pairs');
  assert.equal(pooled.hash, scene.hash, 'two pool lanes: the recorded hash');
  assert.ok(pooled.reads.every((r, i) => same(r, main.reads[i]!)), 'the gathered reads are the same objects, field by field');
});
