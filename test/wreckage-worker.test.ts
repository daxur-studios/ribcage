// Plan 038, phase 38.5: `Wreckage` on a world that runs in a worker. `SimHost` is what the worker
// runs, so the messages are the real ones without a browser. The same crash is stepped once as a
// plain world, one step at a time, and once in frames of several steps through `WreckageFeed`: both
// must name the same wreckage. Then the feed's policies clear a pile that sleeps as one rigid body.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_VESSEL_RETIRED, NODE_ALIVE, NODE_PARKED } from '../src/core.ts';
import { EventStream } from '../src/events.ts';
import { rubbleScene } from '../src/rubble-scene.ts';
import { SimHost, type FrameResult, type ReadSpec } from '../src/sim-host.ts';
import { World } from '../src/world.ts';
import { capPieces, Wreckage, WreckageFeed, type WreckPiece } from '../src/wreckage.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const SPEC = { compliance: 1e-7, damping: 0.002, yieldStrain: 1, breakStrain: 2 };

/** Three blocks in a chain: the first link snaps at once, the second when `pull` is applied. */
function chain(): CommandBatch {
  const b = new CommandBatch();
  b.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  b.setSleeping('park');
  for (let k = 0; k < 3; k++) {
    const p = Array.from({ length: 8 }, (_, i) => [2 * k + (i & 1 ? 0.8 : 0), i & 2 ? 0.85 : 0.05, i & 4 ? 0.8 : 0] as const);
    for (const q of p) b.addNode(...q, 0.1, 0.05);
    for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) b.addBeam(8 * k + i, 8 * k + j, { ...SPEC, rest: Math.hypot(p[i]![0] - p[j]![0], p[i]![1] - p[j]![1], p[i]![2] - p[j]![2]) });
  }
  b.allCollide('nodes', new Array<boolean>(24).fill(true));
  b.addBeam(1, 8, { compliance: 1e-5, damping: 0, yieldStrain: 0.04, breakStrain: 0.05, rest: 1.1 });
  b.addBeam(9, 16, { compliance: 1e-5, damping: 0, yieldStrain: 0.04, breakStrain: 0.05, rest: 1.2 });
  return b;
}
function pull(): CommandBatch {
  const b = new CommandBatch();
  for (let i = 16; i < 24; i++) b.addForce(i, 60_000, 0, 0);
  return b;
}
const brief = (p: readonly WreckPiece[]): unknown[] => p.map((x) => ({ vessel: x.vessel, node: x.node, nodes: x.nodes, born: x.born }));

for (const guard of [undefined, 0, 8, 16]) {
  test(`frames of several steps name the wreckage single steps do${guard === undefined ? '' : `, node ${guard} guarded`}`, async () => {
    const w = new World(core);
    w.apply(chain());
    const events = EventStream.of(w);
    const one = new Wreckage(w, events, { every: 1 });
    const host = new SimHost(core);
    const feed = new WreckageFeed();
    const many = new Wreckage(feed, feed, { every: 1 });
    if (guard !== undefined) for (const x of [one, many]) x.guard(guard);
    await host.call('apply', [chain().bytes]);
    const none = new CommandBatch();
    let broke = 0;
    events.on(EVENT_BREAK, () => broke++);
    for (let f = 0; f < 5; f++) {
      const lists = Array.from({ length: 6 }, (_, k) => (f === 0 && k === 2 ? pull().bytes : new Uint8Array(0)));
      for (const l of lists) {
        if (l.byteLength > 0) w.apply(CommandBatch.fromBytes(l));
        w.step();
        events.pull();
        one.update(none);
      }
      const r = (await host.call('frame', [{ lists, after: WreckageFeed.READS, events: true, hash: false }])) as FrameResult;
      assert.equal(r.stepMs.length, 6);
      assert.equal(r.hash, 0n);
      feed.take(r);
      many.update(none);
      assert.deepEqual(brief(many.pieces), brief(one.pieces), `frame ${f}`);
    }
    assert.equal(broke, 2, 'both links snapped, in different steps of the first frame');
    assert.equal(one.pieces.length, 2, 'two of the three blocks are wreckage');
    assert.ok(!one.pieces.some((p) => guard !== undefined && p.node === guard));
    assert.equal(await host.call('read', ['stateHash']), w.stateHash);
    w.free();
  });
}

test('a feed with no frame, or the wrong reads, says so', () => {
  const feed = new WreckageFeed();
  assert.throws(() => feed.nodeVessels(), /no frame/);
  assert.throws(() => feed.take({ events: [], after: [1n] }), /READS/);
});

test('the crash in the Rubble field is cleared down to the cap, the field sleeps on', { timeout: 120_000 }, async () => {
  const scene = rubbleScene(100);
  const host = new SimHost(core);
  const feed = new WreckageFeed();
  const hurt: number[] = [];
  let gone = 0;
  feed.on(EVENT_BREAK, (e) => hurt.push(feed.beamEnds()[e.index * 2]!, feed.beamEnds()[e.index * 2 + 1]!));
  feed.on(EVENT_VESSEL_RETIRED, () => gone++);
  let wreckage = new Wreckage(feed, feed);
  wreckage.guard(scene.player.span.node0);
  let next = scene.setup;
  let last: unknown[] = [];
  const reads: ReadSpec[] = [...WreckageFeed.READS, ['bodies']];
  const go = async (steps: number): Promise<void> => {
    for (let s = 0; s < steps; s += 4) {
      const r = (await host.call('frame', [{ lists: [next.bytes.slice(), ...Array.from({ length: 3 }, () => new Uint8Array(0))], after: reads, events: true, hash: false }])) as FrameResult;
      assert.equal(r.rejected, 0, 'the core refused a command');
      last = r.after!;
      next = new CommandBatch();
      feed.take(r);
      for (const n of hurt.splice(0)) wreckage.add(n);
      wreckage.update(next);
    }
  };
  await go(240);
  scene.launch(next);
  await go(120);
  scene.brake(next);
  await go(300);
  const before = wreckage.pieces.length;
  assert.ok(before > 8, `only ${before} pieces of wreckage`);
  // The heap sleeps as one body: the core once refused to take anything out of it.
  const { nodeBody } = last[3] as { nodeBody: Uint32Array };
  const bodies = wreckage.pieces.map((p) => nodeBody[p.node]!);
  assert.ok(new Set(bodies).size < bodies.length, 'no two pieces share a body, so this tests nothing');
  const state = wreckage.state();
  wreckage.dispose();
  wreckage = new Wreckage(feed, feed, { policies: [capPieces(5)], state });
  await go(120);
  assert.equal(wreckage.pieces.length, 5);
  assert.equal(gone, before - 5);
  const flags = feed.nodeFlags();
  const field = scene.pieces.filter((p) => p.name.startsWith('piece'));
  assert.ok(field.every((p) => (flags[p.node0]! & NODE_ALIVE) !== 0 && (flags[p.node0]! & NODE_PARKED) !== 0), 'the untouched field sleeps');
});
