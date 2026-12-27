import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, STEP_SECONDS as dt } from '../src/index.ts';
import { drift, length, pickup, pulses, restartAt, retryAt, settling } from '../web/rocket-settling-trial.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const near = (a: number, b: number, tolerance = 1e-7) => assert.ok(Math.abs(a - b) < tolerance, a + ' != ' + b);

test('zero-g motion retains drift until impact and reverses under forward acceleration', () => {
  assert.deepEqual(drift(1, 0, 0, 2), { gap: 1, speed: 0 });
  assert.deepEqual(drift(1, .5, 0, 2), { gap: 1 + .5 * dt, speed: .5 });
  assert.deepEqual(drift(1.999, 1, 0, 2), { gap: 2, speed: 0 });
  assert.deepEqual(drift(.001, -1, 0, 2), { gap: 0, speed: 0 });
  assert.ok(drift(2, 0, 1, 2).speed < 0);
});

test('quiet coast keeps a covered pickup and allows restart without a pulse', () => {
  const { frames } = settling(core, 0, false);
  for (const s of frames) {
    assert.ok(s.wet && !s.tripped && s.jets === 0);
    near(s.gap, 0);
    near(s.main, s.t < 1 || s.t >= restartAt ? 18000 : 0);
  }
});

for (const pulse of pulses) {
  test(pulse + ' s of settling jets: instantaneous coverage, delivered thrust, both inventories and replay', () => {
    const run = () => settling(core, pulse);
    const result = run();
    assert.deepEqual(result, run());
    const { frames, fuel, capacity } = result;
    let mainKg = fuel, auxKg = 12;
    for (const s of frames) {
      near(s.depth, length * mainKg / capacity);
      assert.ok(s.gap >= 0 && s.gap + s.depth <= length + 1e-9);
      assert.equal(s.wet, s.gap <= pickup && s.gap + s.depth > pickup);
      assert.ok(s.pa > 114000);
      near(s.main, s.t < 1 || (s.t >= restartAt && pulse === 2.3) ? 18000 : 0);
      mainKg -= s.main * dt / 3000;
      auxKg -= Math.abs(s.jets) * dt / 1200;
      near(s.fuelKg, mainKg);
      near(s.jetsKg, auxKg);
      near(s.mass, 1100 + mainKg + auxKg);
      near(s.acceleration, (s.main + s.jets) / s.mass, .01);
    }
    near(auxKg, 12 - 2 * (.8 + pulse));
    const coast = frames[4 / dt], start = frames[restartAt / dt];
    assert.ok(coast.jets === 0 && coast.speed > .8 && !coast.wet);
    assert.ok(start.attempt && start.fuelKg > 1000);
    assert.equal(start.tripped, pulse !== 2.3);
    assert.equal(start.wet, pulse === 2.3);
    assert.equal(frames.at(-1)!.wet, pulse > 0);
  });
}

test('a late arrival needs another ignition command, a dry retry still fails', () => {
  for (const pulse of pulses) {
    const { frames } = settling(core, pulse, true, true);
    const last = frames[retryAt / dt];
    assert.equal(last.attempt, pulse !== 2.3);
    assert.equal(last.tripped, pulse === 0);
    near(last.main, pulse ? 18000 : 0);
    if (pulse === .9) {
      const before = frames[retryAt / dt - 1];
      assert.ok(before.wet && before.tripped && !before.main);
    }
  }
});
