/** The suspension bridge on the shared crash module: it stands, and overload, a falling block and charges each bring it down. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BRIDGE_RUBBLE, BridgeCrash, type Part, type Trial } from '../src/bridge-crash.ts';
import { Core } from '../src/core.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: BridgeCrash, seconds: number): void => { for (let i = 0; i < seconds / c.dt; i++) { c.step(); heartbeat(c.tick * c.dt); } };
const broken = (c: BridgeCrash, part: Part): number => c.broken.reduce((a, v, k) => a + (v && c.hull.part[k] === part ? 1 : 0), 0);

test('the bridge stands as drawn, well inside its strength', () => {
  const c = new BridgeCrash(core);
  try {
    run(c, 60);
    assert.equal(c.brokenCount, 0);
    assert.equal(c.settledCount, 0);
    assert.ok(c.load < 0.5, `standing load ${c.load}`);
    assert.ok(Math.abs(c.sag) < 8, `mid-span sag ${c.sag} m`);
  } finally { c.dispose(); }
});

test('piled weight is carried for a while, then something gives way', () => {
  const c = new BridgeCrash(core, 'overload');
  try {
    run(c, 16);
    assert.equal(c.brokenCount, 0);
    assert.ok(c.load > 0.45 && c.extra > 3e8, `load ${c.load} with ${c.extra} N added`);
    run(c, 44);
    assert.ok(c.brokenCount > 5 && c.sag > 50, `${c.brokenCount} broken, ${c.sag} m sag`);
  } finally { c.dispose(); }
});

for (const trial of ['drop', 'blast', 'pier'] as Trial[]) test(`${trial} brings the deck down into ground, the same way twice`, () => {
  const fall = (): [bigint, number, number] => {
    const c = new BridgeCrash(core, trial);
    try {
      run(c, 60);
      assert.ok(broken(c, 'hanger') > 20 && broken(c, 'deck') > 5, `${broken(c, 'hanger')} hangers and ${broken(c, 'deck')} deck beams broke`);
      assert.ok(c.settledCount > 15, `${c.settledCount} settled`);
      const buried = c.hull.mass.reduce((a, m, n) => a + m * c.settled[n]!, 0);
      const risen = c.ground!.reduce((a, h) => a + h, 0) * BRIDGE_RUBBLE.cell ** 2 * BRIDGE_RUBBLE.bulk;
      assert.ok(Math.abs(risen + c.waiting * BRIDGE_RUBBLE.bulk - buried) < buried * 1e-3, `${risen} kg of ground from ${buried} kg`);
      assert.ok(c.pos.every(v => Number.isFinite(v) && Math.abs(v) < 4000), 'every joint is still near the site');
      return [c.world.stateHash, c.brokenCount, c.settledCount];
    } finally { c.dispose(); }
  };
  assert.deepEqual(fall(), fall());
});
