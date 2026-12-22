/** The coarse skyscraper on the shared crash module: it stands until cut, then falls and settles into ground, the same way twice. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { HEIGHT, ROUND, STOREYS, TOWER_RUBBLE, TowerCrash, at, type Cut } from '../src/tower-crash.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: TowerCrash, seconds: number): void => { for (let i = 0; i < seconds / c.dt; i++) { c.step(); heartbeat(c.tick * c.dt); } };
const roof = (c: TowerCrash): number => Array.from({ length: ROUND }, (_, k) => c.pos[at(STOREYS, k) * 3 + 1]!).reduce((a, y) => a + y) / ROUND;

test('the tower stands on its foundations, and none of it turns into rubble', () => {
  const c = new TowerCrash(core);
  try {
    run(c, 60);
    assert.equal(c.brokenCount, 0);
    assert.equal(c.settledCount, 0);
    assert.ok(c.load < 0.5, `standing load ${c.load}`);
    assert.ok(roof(c) > HEIGHT - 10, `roof at ${roof(c)} m`);
  } finally { c.dispose(); }
});

for (const cut of ['side', 'foot'] as Cut[]) test(`cutting the ${cut} brings the tower down into ground of the same mass, the same way twice`, () => {
  const fall = (): [bigint, number, number] => {
    const c = new TowerCrash(core);
    const { mass } = c.hull, half = TOWER_RUBBLE.cell * (TOWER_RUBBLE.points - 1) / 2;
    try {
      c.cut(c.supports(cut));
      const severed = c.brokenCount;
      for (let i = 0; i < 90 / c.dt; i++) {
        const before = c.ground!.slice();
        c.step();
        for (let n = ROUND; n < mass.length; n++) if (!c.settled[n] && c.pos[n * 3 + 1]! - c.rest[n]! - c.groundAt(c.pos[n * 3]!, c.pos[n * 3 + 2]!) < 3) {
          const k = Math.floor((c.pos[n * 3]! + half) / TOWER_RUBBLE.cell) + Math.floor((c.pos[n * 3 + 2]! + half) / TOWER_RUBBLE.cell) * TOWER_RUBBLE.points;
          assert.equal(c.ground![k], before[k], `the ground rose under live joint ${n}`);
        }
        heartbeat(c.tick * c.dt);
      }
      assert.ok(c.brokenCount > severed + 200, `${c.brokenCount - severed} beams broke beyond the ${severed} cut`);
      assert.ok(roof(c) < 200, `roof at ${roof(c)} m`);
      assert.ok(c.settledCount > 150, `${c.settledCount} settled`);
      const buried = mass.reduce((a, m, n) => a + m * c.settled[n]!, 0);
      // Ground with something live still lying over it rises later.
      const risen = c.ground!.reduce((a, h) => a + h, 0) * TOWER_RUBBLE.cell ** 2 * TOWER_RUBBLE.bulk;
      const due = c.waiting * TOWER_RUBBLE.bulk;
      assert.ok(risen > buried / 2 && Math.abs(risen + due - buried) < buried * 1e-3, `${risen} kg risen and ${due} kg waiting from ${buried} kg`);
      assert.ok(c.pos.every(v => Number.isFinite(v) && Math.abs(v) < 4000), 'every joint is still near the site');
      return [c.world.stateHash, c.brokenCount, c.settledCount];
    } finally { c.dispose(); }
  };
  assert.deepEqual(fall(), fall());
});
