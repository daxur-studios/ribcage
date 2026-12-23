/** The stepped arcology on the shared crash module: it stands, and a cut storey, a falling block and charges bring storeys down. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ARCOLOGY_RUBBLE, ArcologyCrash, type Trial } from '../src/arcology-crash.ts';
import { Core } from '../src/core.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: ArcologyCrash, seconds: number): void => { for (let i = 0; i < seconds / c.dt; i++) { c.step(); heartbeat(c.tick * c.dt); } };

test('the arcology stands as drawn, well inside its strength', () => {
  const c = new ArcologyCrash(core);
  try {
    run(c, 40);
    assert.equal(c.brokenCount, 0);
    assert.equal(c.settledCount, 0);
    assert.ok(c.load < 0.5, `standing load ${c.load}`);
    assert.ok(Math.abs(c.sag) < 5, `top dropped ${c.sag} m`);
  } finally { c.dispose(); }
});

for (const [trial, drop] of [['storey', 400], ['drop', 150], ['blast', 400], ['corner', 300]] as [Trial, number][]) test(`${trial} brings storeys down, the same way twice`, () => {
  const fall = (): [bigint, number, number] => {
    const c = new ArcologyCrash(core, trial);
    try {
      run(c, 40);
      assert.ok(c.brokenCount > 60 && c.sag > drop, `${c.brokenCount} broken, top dropped ${c.sag} m`);
      const buried = c.hull.mass.reduce((a, m, n) => a + m * c.settled[n]!, 0);
      const risen = c.ground!.reduce((a, h) => a + h, 0) * ARCOLOGY_RUBBLE.cell ** 2 * ARCOLOGY_RUBBLE.bulk;
      assert.ok(Math.abs(risen + c.waiting * ARCOLOGY_RUBBLE.bulk - buried) <= buried * 1e-3, `${risen} kg of ground from ${buried} kg`);
      assert.ok(c.pos.every(v => Number.isFinite(v) && Math.abs(v) < 3000), 'every joint is still near the site');
      return [c.world.stateHash, c.brokenCount, c.settledCount];
    } finally { c.dispose(); }
  };
  assert.deepEqual(fall(), fall());
});
