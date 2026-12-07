/**
 * Purpose: plan 017, phase 17.5: the pure parts of the craft page's Flight scenes: the flight line's phase and gear
 * words, the gear fraction, the chase camera, and that the five scenes build.
 * Value: the words on the status line and the camera's placement are checked without a browser.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { scenarioFor } from '../src/craft-page.ts';
import { chaseCamera, FLIGHT_KINDS, FlightWatcher, gearFraction, gearProbe, planeForward, RECORDED } from '../src/flight-page.ts';

const planeText = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

test('the five Flight scenes build, and the replayed ones name a recording', () => {
  for (const kind of FLIGHT_KINDS) {
    const s = scenarioFor(kind, planeText);
    assert.equal(s.kind, kind);
    assert.ok(s.flight.setup.count > 0);
    if (kind === 'flyit') {
      assert.equal(s.recorded, undefined);
      assert.ok(s.mech && s.keys && s.plane?.keyboard);
      assert.deepEqual(s.mech.controls.map((c) => c.id), ['retract', 'deploy', 'brake', 'release']);
    } else assert.equal(s.recorded, RECORDED[kind]);
    if (kind !== 'wingfold') assert.ok(s.chase && s.gear && s.strip);
  }
});

test('the gear probe finds the plane\'s struts, and the fraction runs 0 (down) to 1 (stowed)', () => {
  const s = scenarioFor('flyit', planeText);
  const probe = gearProbe(s.flight.loaded.craft);
  assert.ok(probe.joints.length >= 2, 'the plane has at least two struts');
  const n = Math.max(...probe.joints) + 1;
  const angles = new Float64Array(n);
  assert.equal(gearFraction(probe, angles), 0);
  probe.joints.forEach((k, i) => (angles[k] = probe.stow[i]!));
  assert.equal(gearFraction(probe, angles), 1);
  probe.joints.forEach((k, i) => (angles[k] = probe.stow[i]! / 2));
  assert.ok(Math.abs(gearFraction(probe, angles) - 0.5) < 1e-12);
});

test('the flight line follows the plane: at rest, roll, climb, level, final approach, landing roll, stopped; the touchdown sink is kept', () => {
  const w = new FlightWatcher(null);
  const phase = (altitude: number, speed: number, climb: number): string => {
    w.look({ altitude, speed, climb }, null);
    return w.phase;
  };
  assert.equal(phase(0, 0, 0), 'at rest');
  assert.equal(phase(0, 20, 0), 'take-off roll');
  assert.equal(phase(2, 30, 3), 'climb');
  assert.equal(phase(60, 40, 0), 'level flight');
  assert.equal(phase(40, 38, -3), 'descent');
  assert.equal(phase(8, 35, -2), 'final approach');
  assert.equal(w.touchdownSink, null);
  assert.equal(phase(0, 30, -1.5), 'landing roll');
  assert.equal(w.touchdownSink, 2);
  assert.equal(phase(0, 0.1, 0), 'stopped');
  assert.match(w.text(), /^phase stopped · speed 0\.1 m\/s · height 0\.0 m · sink 0\.0 m\/s · gear down · touchdown sink 2\.00 m\/s$/);
});

test('the gear state follows the struts: down, retracting, up, deploying', () => {
  const probe = { joints: [0, 1], stow: [1.5, 1.5] };
  const w = new FlightWatcher(probe);
  const look = (a: number): string => {
    w.look({ altitude: 30, speed: 40, climb: 0 }, [a, a]);
    return w.gear;
  };
  assert.equal(look(0), 'down');
  assert.equal(look(0.5), 'retracting');
  assert.equal(look(1), 'retracting');
  assert.equal(look(1.5), 'up');
  assert.equal(look(1), 'deploying');
  assert.equal(look(0), 'down');
});

test('the chase camera stands behind the plane, higher and further back the further it is from the runway, and looks toward the runway', () => {
  const anchor = [0, 0, 200] as const;
  const near = chaseCamera([0, 2, 100], [0, 0, 1], anchor);
  const far = chaseCamera([0, 60, 2000], [0, 0, 1], anchor);
  assert.ok(near.eye[2] < 100 && far.eye[2] < 2000, 'behind a plane heading +z');
  assert.ok(far.eye[1] - 60 > near.eye[1] - 2, 'higher when far');
  assert.ok(2000 - far.eye[2] > 100 - near.eye[2], 'further back when far');
  assert.ok(far.look[2] < 2000 && far.look[2] > 200, 'looks between the plane and the runway');
  // However far the runway is, the plane stays within about 25 degrees of where the camera looks.
  for (const d of [100, 500, 1500, 3000]) {
    const v = chaseCamera([1000, 60, 200 + d], [0, 0, 1], anchor);
    const to = [1000 - v.eye[0], 60 - v.eye[1], 200 + d - v.eye[2]];
    const ax = [v.look[0] - v.eye[0], v.look[1] - v.eye[1], v.look[2] - v.eye[2]];
    const cos = (to[0] * ax[0] + to[1] * ax[1] + to[2] * ax[2]) / (Math.hypot(...to) * Math.hypot(...ax));
    assert.ok(cos > Math.cos((25 * Math.PI) / 180), `plane ${d} m out is in view (cos ${cos.toFixed(3)})`);
  }
  // Heading -z: the camera is on the +z side.
  const back = chaseCamera([0, 60, 800], [0, 0, -1], anchor);
  assert.ok(back.eye[2] > 800);
  // A zero heading does not break it.
  const still = chaseCamera([0, 2, 100], [0, 0, 0], anchor);
  assert.ok(Number.isFinite(still.eye[0] + still.eye[1] + still.eye[2]));
});

test('the heading comes from the nose and tail nodes in the horizontal plane', () => {
  const p = [0, 1, 0, 3, 5, 4];
  assert.deepEqual(planeForward(p, 1, 0), [3, 0, 4]);
});
