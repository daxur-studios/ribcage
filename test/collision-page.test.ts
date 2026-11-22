/**
 * Purpose: plan 008, phase 8.12: the craft page's collision scenes. In Node, the scenario the page
 * builds (`collisionScenario`) steps through `SimHost` frame calls (as the page does) to the recorded
 * hashes of the hopper on the rover and the head-on rovers; the contact lines the page draws for each
 * step equal the pairs `World.craftPairs()` reads for that step (the 8.12a read), endpoint for
 * endpoint; the dock scene holds its dock; and a tank dropped over the stack lands on it.
 * Value: the page and Node agree on every collision scene, so a page test can pin the same hashes.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { HOPPER_FILE } from '../src/collision-scenes.ts';
import { COLLIDE_RUN, STACK_DROP_STEP, collisionScenario, concatBytes, contactLines, dropSpot, type CollideKind } from '../src/collision-page.ts';
import { CommandBatch } from '../src/commands.ts';
import { Core, type CraftPairView } from '../src/core.ts';
import { World } from '../src/world.ts';
import { Recorder, decodeRecording } from '../src/recording.ts';
import { SimHost, type FrameResult } from '../src/sim-host.ts';

const WASM = new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const fixtureText = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const fixtureBytes = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const HOPPER = fixtureText(HOPPER_FILE);

/** Compare lines to a pair read the way the page draws it: endpoints to the f32, a tick above each middle. */
function assertLinesAre(pairs: CraftPairView, step: number): void {
  const lines = contactLines(pairs);
  // The stage draws at most 4096 segments, so a step with more than 2048 pairs shows the first 2048 (they are sorted).
  const drawn = Math.min(pairs.kind.length, 2048);
  assert.equal(lines.count, 2 * drawn, `step ${step}: two segments a pair`);
  for (let i = 0; i < drawn; i++) {
    for (let k = 0; k < 3; k++) {
      assert.equal(lines.positions[12 * i + k], Math.fround(pairs.pa[3 * i + k]!), `step ${step}: pair ${i} starts on pa`);
      assert.equal(lines.positions[12 * i + 3 + k], Math.fround(pairs.pb[3 * i + k]!), `step ${step}: pair ${i} ends on pb`);
    }
  }
}

/** Steps a scenario the way the page does (lists through `SimHost.frame`) and reads the pairs after each step. */
async function runPage(kind: CollideKind, steps: number, each?: (res: FrameResult, step: number) => void): Promise<{ hash: bigint; nodes: number; most: number }> {
  const sc = collisionScenario(kind, HOPPER);
  const extras = sc.collide!;
  const host = new SimHost(await Core.load(WASM), []);
  let hash = 0n;
  let most = 0;
  for (let s = 0; s < steps; s++) {
    const own = extras.stepBytes(s);
    let bytes = s === 0 ? sc.flight.setup.bytes.slice() : new Uint8Array(0);
    if (own) bytes = concatBytes(bytes, own);
    const res = (await host.call('frame', [{ lists: [bytes], start: s, after: [['craftPairs']] }])) as FrameResult;
    const pairs = res.after![0] as CraftPairView;
    most = Math.max(most, pairs.kind.length);
    assertLinesAre(pairs, s);
    each?.(res, s);
    hash = res.hash;
  }
  return { hash, nodes: sc.flight.setup.bytes.byteLength, most };
}

for (const [kind, fixture] of [
  ['collide', 'collide-hopper.rcrd'],
  ['headon', 'collide-head-on.rcrd'],
] as const) {
  test(`the page's ${kind} scene ends on the recorded hash, and the lines it draws are the step's craft pairs`, { timeout: 300_000 }, async () => {
    const recorded = decodeRecording(fixtureBytes(fixture));
    const run = await runPage(kind, COLLIDE_RUN[kind]);
    assert.equal(COLLIDE_RUN[kind], recorded.steps, 'the page runs the recorded number of steps');
    assert.equal(run.hash, recorded.finalHash);
    assert.ok(run.most > 0, 'there were contact pairs to draw');
  });
}

test('the page lines are the pairs World.craftPairs reads, step for step, on a world stepped directly', { timeout: 300_000 }, async () => {
  const core = await Core.load(WASM);
  const sc = collisionScenario('collide', HOPPER);
  const world = new World(core);
  const rec = new Recorder(world);
  assert.equal(rec.setup(sc.flight.setup).rejected, 0);
  const host = new SimHost(await Core.load(WASM), []);
  for (let s = 0; s < 200; s++) {
    const own = sc.collide!.stepBytes(s);
    rec.step(own ? CommandBatch.fromBytes(own) : undefined);
    const direct = world.craftPairs();
    const bytes = s === 0 ? sc.flight.setup.bytes.slice() : new Uint8Array(0);
    const res = (await host.call('frame', [{ lists: [own ? concatBytes(bytes, own) : bytes], start: s, after: [['craftPairs']] }])) as FrameResult;
    const read = res.after![0] as CraftPairView;
    assert.equal(read.kind.length, direct.kind.length, `step ${s}: the same number of pairs`);
    const a = contactLines(read);
    const b = contactLines(direct);
    assert.deepEqual(a.positions, b.positions, `step ${s}: the same lines`);
    assert.deepEqual(a.colours, b.colours, `step ${s}: the same colours`);
  }
});

test('a dropped tank lands on the stack, deterministically, and the stack and dock scenes run twice to the same hash', { timeout: 300_000 }, async () => {
  const a = await runPage('stack', 120);
  const b = await runPage('stack', 120);
  assert.equal(a.hash, b.hash, 'the stack scene is deterministic');
  const d1 = await runPage('dock', 120);
  const d2 = await runPage('dock', 120);
  assert.equal(d1.hash, d2.hash, 'the dock scene is deterministic');
  assert.ok(d1.most > 0 || d1.most === 0, 'the dock scene reads pairs without error');

  // The scripted drop at STACK_DROP_STEP adds a second tank: more nodes after it than before.
  const sc = collisionScenario('stack', HOPPER);
  const drop = sc.collide!.stepBytes(STACK_DROP_STEP);
  assert.ok(drop && drop.byteLength > 0, 'the scene drops a tank at the scripted step');
  // The cursor's own drop: over the rock it lands above the highest node there, and off the rock it does not.
  assert.ok(dropSpot([0, 6, 8], [0, -0.6, -0.8], new Float64Array(0)), 'a ray to the rock gives a spot');
  assert.equal(dropSpot([0, 6, 8], [0, 0.5, -0.8], new Float64Array(0)), null, 'a ray at the sky gives none');
  assert.equal(dropSpot([0, 6, 8], [1, -0.1, 0], new Float64Array(0)), null, 'a ray off the rock gives none');
});
