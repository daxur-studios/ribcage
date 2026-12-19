// Plan 034.3. Is an already inflated wing on suspension lines steerable with
// today's air model? No thrust, launch speed, prescribed motion or flight controller.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assistedTurn, bankSine, column, footHeight, moveBrakes, parafoil, steer, trimSteps } from '../src/parafoil-scene.ts';
import { Core, EVENT_BREAK, EVENT_FREEZE } from '../src/core.ts';
import { World } from '../src/world.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const progress = new Checkpoints(13, 'flights');
const hz = 60;

function fly(side: -1 | 0 | 1, east = 0) {
  progress.next(`side ${side}, east ${east} m/s`);
  const w = new World(core);
  try {
    assert.equal(w.apply(parafoil(east)).rejected, 0);
    const path = [w.positions().slice(0, 3)];
    for (let i = 0; i < 36 * hz; i++) {
      heartbeat(i / hz);
      // Three seconds of deflection on one half, then release both sides.
      if (side && (i === 10 * hz || i === 13 * hz)) {
        assert.equal(w.apply(steer(i === 10 * hz ? side : 0)).rejected, 0);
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

// Same release and inputs as the browser. Stop at foot height, before any ground impulse.
function landing(pullAt: number) {
  progress.next(`brakes at ${pullAt} m`);
  const w = new World(core);
  try {
    assert.equal(w.apply(parafoil(0, true)).rejected, 0);
    let p = w.positions(), brakes = 0;
    for (let tick = 0; tick < trimSteps + 20 * hz; tick++) {
      heartbeat(tick / hz);
      if (tick >= trimSteps) {
        brakes = moveBrakes(brakes, brakes || p[1] - footHeight <= pullAt ? 1 : 0);
        assert.equal(w.apply(steer(assistedTurn(p, 0), brakes)).rejected, 0);
      }
      w.step();
      const q = w.positions();
      assert.ok(!w.events().some(e => e.kind === EVENT_BREAK || e.kind === EVENT_FREEZE));
      if (q[1] <= footHeight) {
        const down = (p[1] - q[1]) * hz;
        const speed = Math.hypot(q[0] - p[0], q[2] - p[2]) * hz;
        console.log({ pullAt, down, speed, x: q[0], z: q[2] });
        assert.ok(Math.abs(q[2] - 60) < 3 && down >= 0);
        return { down, speed };
      }
      p = q;
    }
    assert.fail('never reached foot height');
  } finally { w.free(); }
}

test('timed flare slows descent and forward travel more than a late pull or no pull', () => {
  const glide = landing(0), late = landing(2), timed = landing(6.5), early = landing(15);
  assert.ok(glide.down > 4.5 && glide.speed > 13);
  assert.ok(timed.down < 2 && timed.speed < 11);
  assert.ok(late.down > 4 && late.speed > 13 && early.down > 4);
});

for (const side of [0, 1]) {
  test(side ? 'steering still works under half brakes' : 'half brakes slow the glide and release restores speed', () => {
    progress.next(`half brakes, turn ${side}`);
    const w = new World(core);
    try {
      assert.equal(w.apply(parafoil()).rejected, 0);
      let p = w.positions(), brakes = 0;
      for (let tick = 0; tick < trimSteps + 16 * hz; tick++) {
        heartbeat(tick / hz);
        const elapsed = tick - trimSteps;
        if (elapsed >= 0) {
          brakes = moveBrakes(brakes, elapsed < 5 * hz ? 0.5 : 0);
          const turn = assistedTurn(p, elapsed < 5 * hz ? side : 0);
          assert.equal(w.apply(steer(turn, brakes)).rejected, 0);
        }
        w.step();
        const q = w.positions();
        assert.ok(!w.events().some(e => e.kind === EVENT_BREAK || e.kind === EVENT_FREEZE));
        if (elapsed === 5 * hz - 1 || elapsed === 16 * hz - 1) {
          const speed = Math.hypot(q[0] - p[0], q[2] - p[2]) * hz;
          const course = Math.atan2(q[2] - p[2], q[0] - p[0]);
          console.log({ side, brakes, speed, course });
          assert.equal(brakes, elapsed < 5 * hz ? 0.5 : 0);
          if (side) assert.ok(course > 0.25);
          else assert.ok(Math.abs(course) < 0.05 && (brakes ? speed < 13 : speed > 13.5));
        }
        p = q;
      }
    } finally { w.free(); }
  });
}

for (const side of [-1, 0, 1]) {
  test(side ? `assisted turn ${side} rolls out after release` : 'unpowered pass climbs inside the thermal', () => {
    progress.next(side ? `assisted ${side}` : 'thermal');
    const w = new World(core);
    try {
      const setup = parafoil();
      if (!side) setup.setThermal(column);
      assert.equal(w.apply(setup).rejected, 0);
      let p = w.positions();
      const path: Float64Array[] = [];
      for (let tick = 0; tick < 38 * hz; tick++) {
        heartbeat(tick / hz);
        if (tick >= trimSteps) {
          const input = tick < trimSteps + 6 * hz ? side : 0;
          assert.equal(w.apply(steer(assistedTurn(p, input))).rejected, 0);
        }
        w.step();
        p = w.positions();
        assert.ok(!w.events().some(e => e.kind === EVENT_BREAK || e.kind === EVENT_FREEZE));
        if ((tick + 1) % hz === 0) path.push(p);
      }
      const heading = (t: number) => Math.atan2(path[t - 1][2] - path[t - 2][2],
        path[t - 1][0] - path[t - 2][0]) * 180 / Math.PI;
      console.log({ side, turn: heading(32), final: heading(38), bank: bankSine(p), gain: p[1] - path[29][1] });
      if (side) {
        assert.ok(side * heading(32) > 25);
        assert.ok(Math.abs(heading(38) - heading(32)) < 8 && Math.abs(bankSine(p)) < 0.05);
      } else {
        assert.ok(p[1] - path[29][1] > 15);
      }
    } finally { w.free(); }
  });
}
