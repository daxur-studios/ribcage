import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/index.ts';
import { angle, length, parcelRadius, radius, slosh, type SloshFrame } from '../web/rocket-slosh-trial.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a-b) < tol, a + ' != ' + b);
const tilt = (f: SloshFrame) => angle([0,1,0], f.axis);

// Compute the centre of the entire test article independently of vessel momentum.
function centre(f: SloshFrame, k: number) {
  const [x,y,z] = f.centre;
  const lever = f.right[k]*x + f.axis[k]*(y-length/2) + f.depth[k]*z;
  return f.aft[k] + f.axis[k]*length/2 + lever*(1-1100/f.mass);
}

test('a quiet coast retains the initial distribution without a phantom restoring force', () => {
  for (const f of slosh(core, false, 'coast').frames) {
    near(f.rate, 0);
    near(f.centre[1], .7);
    near(Math.hypot(...f.momentum), 0);
    near(Math.hypot(...f.spin), 0);
  }
});

test('same wet mass and jet impulse, different slew and counter-steering, deterministic replay', () => {
  const fixed = slosh(core, true), free = slosh(core, false);
  near(free.fuel, 1016.4);
  near(fixed.fuel, free.fuel);
  assert.deepEqual(slosh(core, false), free);
  assert.deepEqual(slosh(core, true), fixed);
  const cutoff = free.frames[173];
  for (const [i,f] of free.frames.entries()) {
    const ref = fixed.frames[i];
    near(f.mass, 1100 + .001 + free.fuel);
    near(ref.mass, f.mass);
    near(ref.centre[1], .7);
    assert.equal(f.turn, ref.turn);
    assert.equal(f.braking, ref.braking);
    for (let k = 0; k < 3; k++) {
      near(f.momentum[k], ref.momentum[k]);
      near(centre(f,k), centre(ref,k), .001);
      // Contact integration can drift slightly relative to the peak
      // steering impulse of 1221 N m s. No external torque after cutoff.
      if (i >= 173) near(f.spin[k], cutoff.spin[k], .5);
    }
    for (const [x,y,z] of f.parcels) {
      assert.ok(Math.hypot(x,z) + parcelRadius <= radius);
      assert.ok(y >= parcelRadius && y <= length - parcelRadius);
    }
  }
  near(cutoff.momentum[1], -2400*.7);
  assert.ok(cutoff.centre[1] > 3);
  assert.ok(free.frames.some(f => Math.abs(f.centre[0]) > .04 && Math.abs(f.centre[2]) > .03));
  const held = fixed.frames[180], drifting = free.frames[180];
  near(held.rate, 0);
  near(tilt(held), 18.33, .05);
  assert.ok(angle(held.axis, drifting.axis) > 2 && drifting.rate > .5);
  assert.ok(tilt(free.frames.at(-1)!) < tilt(held));
});

test('turn without braking and braking without a turn isolate transfer along the tank', () => {
  const turn = slosh(core, false, 'turn').frames;
  near(tilt(turn[180]), 18.33, .3);
  assert.ok(turn.every(f => f.centre[1] < 1 && Math.hypot(...f.momentum) < 1e-6));
  const brake = slosh(core, false, 'brake').frames;
  assert.ok(brake[180].centre[1] > 3.3);
  assert.ok(brake.every(f => tilt(f) < .15));
});
