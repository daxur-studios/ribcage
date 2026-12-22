/**
 * Shared support for `flight-browser.test.ts` and `flight-browser-2.test.ts` (Plan 027, phase 23.5:
 * split so the 16,625-step runway flight runs side by side with the shorter flight scenes).
 *
 * Purpose: plan 017, phase 17.5: the craft page's Flight scenes run in a real (headless) browser on the
 * main thread (`?jump=1`). The four replayed scenes (runway flight, gear-up landing, hard landing, wing fold)
 * end on the hash of their committed recording, which is also the hash a Node replay gets, with the
 * page's own "identical to the recording" verdict and nothing erroring. The live scene (Fly it yourself)
 * ends on the hash Node gets from the same scripted run, with a brake press on the way.
 * Skips when there is no browser or no built page (`pnpm build:web`).
 * Value: the page's group, its recordings and the core agree through the page's own frame path.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CommandBatch } from '../src/commands.ts';
import { scenarioFor } from '../src/craft-page.ts';
import { RECORDED } from '../src/flight-page.ts';
import { decodeRecording, Player, type Recording } from '../src/recording.ts';
import { World } from '../src/world.ts';
import { loadCore } from './stability-support.ts';
import { browserPath, pageDom as loadPage } from './browser-page.ts';
import { Checkpoints, heartbeat } from './progress.ts';

export type FlightRecordedKind = keyof typeof RECORDED;

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const skip = browserPath === undefined || !existsSync(join(DIST, 'web', 'craft.html')) ? 'no browser or no built page (pnpm build:web)' : false;
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;
const core = await loadCore();
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const planeText = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

/** Replays a recording in Node, a heartbeat as it goes: the hash, and whether every checkpoint matched. */
function replay(rec: Recording): { steps: number; hash: bigint; ok: boolean } {
  const world = new World(core);
  try {
    const p = new Player(world, rec);
    p.start();
    while (!p.done) {
      p.advance();
      heartbeat(p.step / 60);
    }
    return { steps: p.step, hash: world.stateHash, ok: p.mismatch === null && p.rejected === 0 };
  } finally {
    world.free();
  }
}

const FLY_STEPS = 600;
const BRAKE_AT = 100;

/** Node's hash of the Fly it yourself scene after `FLY_STEPS` steps, with the Brake button pressed at `BRAKE_AT`. */
function flyHash(): string {
  const s = scenarioFor('flyit', planeText);
  const world = new World(core);
  try {
    assert.equal(world.apply(s.flight.setup).rejected, 0);
    s.bind?.(world);
    for (let step = 0; step < FLY_STEPS; step++) {
      const b = new CommandBatch();
      s.script?.(b, step);
      if (step === BRAKE_AT) s.mech?.press(b, 'brake', step);
      if (b.count > 0) assert.equal(world.apply(b).rejected, 0);
      world.step();
    }
    return hex(world.stateHash);
  } finally {
    world.free();
  }
}

/** Registers the selected recorded flight-page browser checks, plus the live `flyit` check when `includeFlyit` is set. */
export function registerFlightBrowserTests(kinds: readonly FlightRecordedKind[], includeFlyit = false): void {
  const checkpoints = new Checkpoints(kinds.length + (includeFlyit ? 1 : 0), 'scenes');
  for (const kind of kinds) {
    const rec = RECORDED[kind];
    test(`the page's ${kind} scene replays ${rec.file} to its hash, the same one Node gets, with no errors`, { skip, timeout: 900_000 }, async () => {
      const node = replay(decodeRecording(fixture(rec.file)));
      assert.ok(node.ok, `${rec.file} does not replay clean in Node`);
      assert.equal(node.steps, rec.steps);
      assert.equal(hex(node.hash), hex(rec.hash), `${rec.file}: Node's replay differs from the hash the page expects`);
      const dom = await loadPage(`scene=${kind}&steps=${rec.steps}&stopat=${rec.steps}&jump=1`, { timeoutMs: 600_000 });
      const m = /hash (0x[0-9a-f]{16})/.exec(dom);
      assert.ok(m, `the page did not print a hash: ${dom.slice(0, 300)}`);
      assert.equal(m[1], hex(rec.hash), `${kind}: the page's hash`);
      assert.match(dom, /identical to the recording: every checkpoint and the final hash match/);
      assert.match(dom, new RegExp(`step ${rec.steps} of ${rec.steps}`));
      assert.match(dom, /data-errors="0"/);
      if (kind !== 'wingfold') assert.match(dom, /phase [a-z -]+ · speed [\d.]+ m\/s · height [\d.]+ m · sink [\d.]+ m\/s · gear (down|up|retracting|deploying)/);
      checkpoints.next(kind);
    });
  }
  if (includeFlyit) {
    test('the page\'s flyit scene (the plane at rest, the keys, a brake press) ends on Node\'s hash with no errors', { skip, timeout: 600_000 }, async () => {
      const dom = await loadPage(`scene=flyit&steps=${FLY_STEPS}&stopat=${FLY_STEPS}&jump=1&press=brake@${BRAKE_AT}`, { timeoutMs: 400_000 });
      const m = /hash (0x[0-9a-f]{16})/.exec(dom);
      assert.ok(m, `the page did not print a hash: ${dom.slice(0, 300)}`);
      assert.equal(m[1], flyHash());
      assert.match(dom, /phase at rest/);
      assert.match(dom, /gear down/);
      assert.match(dom, /data-errors="0"/);
      checkpoints.next('flyit');
    });
  }
}
