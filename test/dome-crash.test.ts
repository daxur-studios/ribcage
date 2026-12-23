/** The lattice dome on the shared crash module: it stands, and piled ash, a falling block and charges each cave it in. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { DOME_RUBBLE, DomeCrash, type Trial } from '../src/dome-crash.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: DomeCrash, seconds: number): void => { for (let i = 0; i < seconds / c.dt; i++) { c.step(); heartbeat(c.tick * c.dt); } };

test('the dome stands as drawn, well inside its strength', () => {
  const c = new DomeCrash(core);
  try {
    run(c, 60);
    assert.equal(c.brokenCount, 0);
    assert.equal(c.settledCount, 0);
    assert.ok(c.load < 0.5, `standing load ${c.load}`);
    assert.ok(Math.abs(c.sag) < 5, `crown drop ${c.sag} m`);
  } finally { c.dispose(); }
});

test('piled ash is carried for a while, then the roof caves in', () => {
  const c = new DomeCrash(core, 'overload');
  try {
    run(c, 16);
    assert.equal(c.brokenCount, 0);
    assert.ok(c.load > 0.45 && c.extra > 5e8, `load ${c.load} with ${c.extra} N added`);
    run(c, 44);
    assert.ok(c.brokenCount > 10 && c.sag > 150, `${c.brokenCount} broken, ${c.sag} m crown drop`);
  } finally { c.dispose(); }
});

for (const trial of ['drop', 'blast', 'wall'] as Trial[]) test(`${trial} brings the roof down, the same way twice`, () => {
  const fall = (): [bigint, number, number] => {
    const c = new DomeCrash(core, trial);
    try {
      run(c, 60);
      assert.ok(c.brokenCount > 30 && c.sag > 100, `${c.brokenCount} broken, ${c.sag} m crown drop`);
      const buried = c.hull.mass.reduce((a, m, n) => a + m * c.settled[n]!, 0);
      const risen = c.ground!.reduce((a, h) => a + h, 0) * DOME_RUBBLE.cell ** 2 * DOME_RUBBLE.bulk;
      assert.ok(Math.abs(risen + c.waiting * DOME_RUBBLE.bulk - buried) <= buried * 1e-3, `${risen} kg of ground from ${buried} kg`);
      assert.ok(c.pos.every(v => Number.isFinite(v) && Math.abs(v) < 3000), 'every joint is still near the site');
      return [c.world.stateHash, c.brokenCount, c.settledCount];
    } finally { c.dispose(); }
  };
  assert.deepEqual(fall(), fall());
});
