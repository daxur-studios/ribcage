/**
 * Purpose: plan 016, phase 16.7: the craft page's two self-collision scenes (the leg driven into the hull and the soft wing
 * crash) run in a real (headless) browser on the main thread (`?jump=1`) and end on the hash Node gets from the same scenario,
 * with self pair counts on the status line and nothing erroring. The page's toggle off (`?self=0`) ends on Node's off hash.
 * Skips when there is no browser or no built page (`pnpm build:web`).
 * Value: the page's group, its toggle and the core agree through the page's own frame path.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CommandBatch } from '../src/commands.ts';
import { scenarioFor } from '../src/craft-page.ts';
import { World } from '../src/world.ts';
import { loadCore } from './stability-support.ts';
import { browserPath, pageDom as loadPage } from './browser-page.ts';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const skip = browserPath === undefined || !existsSync(join(DIST, 'web', 'craft.html')) ? 'no browser or no built page (pnpm build:web)' : false;
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;
const core = await loadCore();
const text = (name: string): string => readFileSync(new URL(`./fixtures/${name}.craft.json`, import.meta.url), 'utf8');

/** Node's hash of the page's scenario after `steps` steps. */
function nodeHash(kind: 'selfleg' | 'selfwing', source: string, selfOn: boolean, steps: number): string {
  const s = scenarioFor(kind, source, { selfOn });
  const world = new World(core);
  try {
    assert.equal(world.apply(s.flight.setup).rejected, 0);
    for (let step = 0; step < steps; step++) {
      const b = new CommandBatch();
      s.script?.(b, step);
      if (b.count > 0) assert.equal(world.apply(b).rejected, 0);
      world.step();
    }
    return hex(world.stateHash);
  } finally {
    world.free();
  }
}

for (const [kind, source, steps] of [
  ['selfleg', text('hopper'), 400],
  ['selfwing', text('plane'), 150],
] as const) {
  test(`the page's ${kind} scene ends on Node's hash, on and off, with self pairs on the status line and no errors`, { skip, timeout: 400_000 }, async () => {
    for (const on of [true, false]) {
      const dom = await loadPage(`scene=${kind}&steps=${steps}&stopat=${steps}&jump=1${on ? '' : '&self=0'}`);
      const m = /hash (0x[0-9a-f]{16})/.exec(dom);
      assert.ok(m, `the page did not print a hash: ${dom.slice(0, 300)}`);
      assert.equal(m[1], nodeHash(kind, source, on, steps), `${kind} ${on ? 'on' : 'off'}`);
      assert.match(dom, /self pairs?,/);
      assert.match(dom, /data-errors="0"/);
    }
  });
}
