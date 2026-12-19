// Plan 034.3. Is an already inflated wing on suspension lines steerable with
// today's air model? No thrust, launch speed, prescribed motion or flight controller.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_FREEZE } from '../src/core.ts';
import { AERO_STRIP } from '../src/parts/aero.ts';
import { World } from '../src/world.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const progress = new Checkpoints(4, 'flights');
const hz = 60;

function wing(east: number) {
  const b = new CommandBatch();
  b.setAir(1.225, 0, [0, 0, 0], 340);
  if (east) b.setWeather({ east, north: 0 });
  // 90 kg suspended 6 m below the centre. Five pairs of trailing and
  // leading edge nodes form four lifting sections. +X forward, +Y up.
  const pts: [number, number, number][] = [[0, 300, 0]];
  for (let k = -2; k <= 2; k++) {
    const tip = (k / 2) ** 2;
    for (const x of [-1.5, 1.5]) {
      pts.push([x - 2.5 * tip, 306 - 1.5 * tip - 0.1 * x, 2.25 * k]);
    }
  }
  pts.forEach((p, i) => b.addNode(...p, 1 / (i === 0 ? 90 : 1.5), 0.05));
  // Cross-brace the inflated shape. Only links to the payload are ropes.
  let beam = 0;
  for (let i = 1; i < pts.length; i++) {
    for (let j = 0; j < i; j++) {
      const rest = Math.hypot(...pts[i].map((x, k) => x - pts[j][k]));
      const line = j === 0;
      b.addBeam(i, j, {
        rest, compliance: line ? 1e-5 : 1e-6, damping: line ? 50 : 90,
        yieldStrain: 10, breakStrain: line ? 0.1 : 10,
      });
      if (line) b.setBeamRope(beam, true);
      beam++;
    }
  }
  for (let e = 0; e < 4; e++) {
    const a = 1 + 2 * e;
    b.addAeroElement(AERO_STRIP, [6.75, 3, 0.09, 0.5, 0.12]);
    for (let j = 0; j < 4; j++) b.addAeroNode(e, a + j, 0.25);
    b.setAeroFrame(e, [a, a + 1, a + 2, a]);
  }
  return b;
}

function fly(side: -1 | 0 | 1, east = 0) {
  progress.next(`side ${side}, east ${east} m/s`);
  const w = new World(core);
  try {
    assert.equal(w.apply(wing(east)).rejected, 0);
    const path = [w.positions().slice(0, 3)];
    for (let i = 0; i < 36 * hz; i++) {
      heartbeat(i / hz);
      // Three seconds of deflection on one half, then release both sides.
      if (side && (i === 10 * hz || i === 13 * hz)) {
        const b = new CommandBatch();
        for (let e = 0; e < 4; e++) {
          const selected = (e < 2) === (side > 0);
          b.setAeroDeflection(e, selected && i === 10 * hz ? 0.1 : 0);
        }
        assert.equal(w.apply(b).rejected, 0);
      }
      w.step();
      assert.ok(!w.events().some(e => e.kind === EVENT_BREAK || e.kind === EVENT_FREEZE));
      if ((i + 1) % hz === 0) path.push(w.positions().slice(0, 3));
    }
    // Average the payload's ground velocity after the opening swing.
    const [vx, vy, vz] = path[36].map((x, k) => (x - path[30][k]) / 6);
    const speed = Math.hypot(vx - east, vz);
    const heading = Math.atan2(vz, vx - east) * 180 / Math.PI;
    console.log({ side, east, vx, vy, vz, speed, heading });
    assert.ok(path[36][1] > 0 && vy < -3 && vy > -6);
    assert.ok(speed > 12 && speed < 16 && speed / -vy > 2.5);
    return { vx, heading };
  } finally { w.free(); }
}

test('a suspended arched wing glides from rest and makes headway into wind', () => {
  const calm = fly(0);
  const headwind = fly(0, -4);
  assert.ok(Math.abs(calm.heading) < 5 && Math.abs(headwind.heading) < 5);
  assert.ok(headwind.vx > 0 && Math.abs(calm.vx - headwind.vx - 4) < 0.5);
});

test('opposite control inputs change course in opposite directions and retain glide', () => {
  const a = fly(1), b = fly(-1);
  assert.ok(a.heading > 60 && b.heading < -60);
  assert.ok(Math.abs(a.heading + b.heading) < 10);
});
