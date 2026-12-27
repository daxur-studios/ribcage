import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { designs, flow, hz, portHeight, trial, ticks } from '../web/fuel-pickup-trial.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, a + ' != ' + b);

for (const drive of ['brake', 'turn', 'swerve'] as const) {
  test(drive + ': measured burns, transfers and both inlets replay from spawn', () => {
    for (const design of designs) {
      const run = () => trial(core, drive, design, 1, true);
      const result = run();
      assert.deepEqual(result, run());
      const f = result.frames;
      assert.equal(f.length, ticks);
      let total = 0, reserve = design === 'collector' ? 1 : 0;
      for (const [i, s] of f.entries()) {
        assert.equal(s.rear, s.level - s.rise > portHeight);
        assert.equal(s.front, s.level + s.rise > portHeight);
        near(s.thrust, s.tripped ? 0 : 1000);
        near(s.burnt, flow * s.thrust / 1000 / hz);
        total += s.burnt;
        near(s.fuel + total, 2000);
        near(s.bulk + s.reserve, s.fuel);
        if (design === 'collector') {
          reserve = s.rear ? Math.min(1, reserve + 1 / hz - s.burnt) : reserve - s.burnt;
          assert.ok(s.reserve >= 0 && s.reserve <= 1);
          if (!s.rear && s.thrust) assert.equal(s.source, 'reserve');
        }
        near(s.reserve, reserve);
        if (s.source === 'front') assert.ok(design === 'dual' && !s.rear && s.front);
        if (s.restart) {
          assert.ok(f[i-1].tripped && s.thrust > 0);
          assert.ok(f.slice(i-29, i+1).every(x => x.rear) && !f[i-30].rear);
        }
      }
      const dry = f.findIndex(s => !s.rear);
      assert.ok(dry > 0);
      const cut = f.findIndex(s => s.tripped);
      if (design === 'dual') {
        assert.equal(cut, -1);
        assert.ok(f.some(s => s.source === 'front'));
      } else if (design === 'single' || drive === 'brake') {
        assert.equal(cut, dry + (design === 'single' ? 0 : 120));
        assert.ok(f[cut].fuel > 1998 && f.some(s => s.restart));
      } else {
        assert.equal(cut, -1);
        assert.ok(f.some(s => s.reserve < .5));
        near(f.at(-1)!.reserve, 1);
      }
    }
  });
}

test('collector capacity changes survival without adding fuel, restart can be withheld', () => {
  const small = trial(core, 'turn', 'collector', .5, false).frames;
  const large = trial(core, 'brake', 'collector', 2, false).frames;
  assert.equal(small.findIndex(s => s.tripped), small.findIndex(s => !s.rear) + 60);
  assert.ok(small.at(-1)!.tripped && small.at(-1)!.rear);
  near(small.at(-1)!.reserve, .5);
  assert.ok(large.every(s => s.thrust > 999));
  for (const f of [small, large]) near(f[0].fuel + f[0].burnt, 2000);
});
