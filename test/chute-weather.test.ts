// Plan 034.3. Same hopper, two opening stages, flat ground and Earth atmosphere.
// Keep the stock lines as a control. Changing the rope here never changes a shipped craft.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CHUTE_LANDING, chuteCraftFile } from '../src/chute-scene.ts';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN, Core, EVENT_BREAK, EVENT_FREEZE } from '../src/core.ts';
import { prepareFlight, type Flight } from '../src/flight.ts';
import { clearance } from '../src/landing.ts';
import { AIR_RHO0, AIR_SCALE_HEIGHT, AIR_SOUND_SPEED } from '../src/parts/aero.ts';
import { CHUTE_RING } from '../src/parts/chute.ts';
import { buildControls, sendControlAction } from '../src/parts/controls.ts';
import { saveCraft } from '../src/parts/craft-file.ts';
import { flatTerrain } from '../src/terrain.ts';
import { World } from '../src/world.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const hopper = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const progress = new Checkpoints(7, 'drops');
const hz = 60;
const east = 6;
type Air = 'calm' | 'uniform' | 'steady' | 'gust' | 'thermal';

function drop(lines: 'stock' | 'elastic', air: Air, seconds: number) {
  progress.next(`${lines} / ${air}`);
  const file = chuteCraftFile(hopper, CHUTE_LANDING);
  const chute = file.controls![0]!;
  assert.ok(chute.type === 'chute');
  const spec = chute.spec;
  if (lines === 'elastic') {
    // Ten times the stretch at the same nominal breaking load (30 m * strain / compliance).
    spec.lineCompliance = 1e-5;
    spec.lineBreak = 0.03;
  }
  assert.ok(Math.abs(spec.line * spec.lineBreak / spec.lineCompliance - 90_000) < 1e-6);
  const { setup, loaded: { craft }, field } = prepareFlight(saveCraft(file), flatTerrain(2, 2, -500, -500, 1000));
  const built = buildControls(core, setup, file, craft);
  const { nodes, plate, firstLine } = built.chutes.get('chute')!;
  const anchor = craft.tree.find(t => t.id === chute.at.part)!.nodeOf[chute.at.point]!;
  const a = 3 * anchor;
  const ring = nodes.slice(0, CHUTE_RING);
  if (air === 'uniform') setup.setAir(AIR_RHO0, AIR_SCALE_HEIGHT, [east, 0, 0], AIR_SOUND_SPEED);
  if (air === 'steady' || air === 'gust') setup.setWeather({ east, north: 0, gust: air === 'gust' ? 0.6 : 0, seed: 173 });
  if (air === 'thermal') setup.setThermal({ base: [0, 0, 0], radius: 100, rise: 3 });

  const w = new World(core);
  try {
    assert.equal(w.apply(setup).rejected, 0);
    let p = w.positions();
    const x = [p[a]], y = [p[a + 1]];
    const breaks: number[] = [];
    let firstStretch = 0, maxWork = 0, workStep = -1;
    let peak = 0, slack = 0, maxRatio = 0;
    for (let s = 0; s < seconds * hz; s++) {
      heartbeat(s / hz);
      CHUTE_LANDING.stages.forEach(([at], k) => {
        if (at !== s) return;
        const b = new CommandBatch();
        sendControlAction(b, built, `stage${k}`, 1);
        assert.equal(w.apply(b).rejected, 0);
      });
      w.step();
      const { force, flow } = w.aero();
      const f = force.subarray(3 * plate, 3 * plate + 3);
      peak = Math.max(peak, Math.hypot(...f));
      const next = w.positions();
      if (air === 'uniform' || air === 'steady') {
        // The same force is held for the entire step. Its work relative to
        // steady air uses actual displacements, including any rope reversals.
        let work = 0;
        for (const n of nodes) {
          for (let k = 0; k < 3; k++) {
            const i = 3 * n + k;
            work += f[k] * (next[i] - p[i] - (k === 0 ? east / hz : 0)) / nodes.length;
          }
        }
        if (work > maxWork) { maxWork = work; workStep = s; }
      }
      // Use the same pre-step geometry as the air pass. Equal masses and weights
      // make the effective mass the sum of all nine canopy masses. Check just the
      // air impulse in the local air frame, excluding gravity and rope impulses.
      if (air === 'gust' && s >= CHUTE_LANDING.stages[0][0] && ring.every(n =>
        Math.hypot(p[3 * n] - p[a], p[3 * n + 1] - p[a + 1], p[3 * n + 2] - p[a + 2]) < spec.line)) {
        const u = flow.subarray(3 * plate, 3 * plate + 3);
        const dv = f.map(value => value / (hz * nodes.length * spec.nodeMass));
        const before = Math.hypot(...u);
        assert.ok(Math.hypot(...u.map((v, i) => v - dv[i])) <= before + 1e-9, `drag added energy at ${s}`);
        assert.ok(Math.hypot(...dv) <= 0.5 * before + 1e-9, `uncapped impulse at ${s}`);
        if (before > 0) maxRatio = Math.max(maxRatio, Math.hypot(...dv) / before);
        slack++;
      }
      for (const e of w.events()) {
        assert.notEqual(e.kind, EVENT_FREEZE);
        if (e.kind === EVENT_BREAK && e.index >= firstLine && e.index < firstLine + CHUTE_RING) {
          if (!breaks.length) firstStretch = e.value * spec.line;
          breaks.push(s);
        }
      }
      p = next;
      if ((s + 1) % hz === 0) {
        x.push(p[a]);
        y.push(p[a + 1]);
      }
    }
    assert.ok(clearance(craft, p, field) > 0 && Number.isFinite(peak));
    console.log({ lines, air, breaks, peak, slack, maxRatio, firstStretch });
    if (air === 'uniform' || air === 'steady') console.log({ maxWork, workStep });
    if (lines === 'elastic') assert.deepEqual(breaks, []);
    if (lines === 'elastic' && air === 'steady') {
      checkLanding(w, craft, field, a, firstLine, seconds);
    }
    if (air === 'thermal') checkClimb(w, a, firstLine, seconds);
    return { x, y, peak, breaks, slack, maxRatio, firstStretch, maxWork, workStep };
  } finally { w.free(); }
}

function brokenLines(w: World, firstLine: number) {
  const flags = w.snapshot().beams.flags.slice(firstLine, firstLine + CHUTE_RING);
  return flags.filter(f => f & BEAM_BROKEN).length;
}

// Increase the established updraft over three seconds. Measure after the transition.
function checkClimb(w: World, a: number, firstLine: number, seconds: number) {
  let start = 0;
  for (let i = 1; i <= 8 * hz; i++) {
    if (i <= 3 * hz) {
      const b = new CommandBatch();
      b.setThermal({ base: [0, 0, 0], radius: 100, rise: 3 + 6 * i / (3 * hz) });
      assert.equal(w.apply(b).rejected, 0);
    }
    w.step();
    heartbeat(seconds + i / hz);
    if (i === 4 * hz) start = w.positions()[a + 1];
  }
  const climb = (w.positions()[a + 1] - start) / 4;
  console.log({ climb });
  assert.equal(brokenLines(w, firstLine), 0);
  assert.ok(climb > 2 && climb < 3);
}

function checkLanding(w: World, craft: Flight['loaded']['craft'], field: Flight['field'], a: number, firstLine: number, seconds: number) {
  let p = w.positions();
  // Fork the same touchdown. Cutting must free the canopy without freezing the pod.
  let steps = seconds * hz;
  while (steps < 35 * hz && clearance(craft, p, field) > 0) {
    w.step();
    steps++;
    heartbeat(steps / hz);
    p = w.positions();
  }
  assert.ok(clearance(craft, p, field) <= 0);
  const touch = w.save();
  const travel = (cut: boolean) => {
    if (cut) {
      w.load(touch);
      const b = new CommandBatch();
      for (let j = 0; j < CHUTE_RING; j++) b.breakBeam(firstLine + j);
      assert.equal(w.apply(b).rejected, 0);
    }
    let start = 0;
    for (let i = 1; i <= 8 * hz; i++) {
      w.step();
      heartbeat((steps + i) / hz);
      if (i === 6 * hz) start = w.positions()[a];
    }
    assert.equal(brokenLines(w, firstLine), cut ? CHUTE_RING : 0);
    return w.positions()[a] - start;
  };
  const attached = travel(false), released = travel(true);
  console.log({ touchdown: steps / hz, downwind: p[a] - craft.nodes[a / 3].x, attached, released });
  assert.ok(attached > 1 && Math.abs(released) < 0.1);
}

test('stock opening can lose a line without drag pumping energy into the subsequent swing', () => {
  const steady = drop('stock', 'steady', 22);
  assert.deepEqual(steady, drop('stock', 'uniform', 22));
  assert.equal(steady.maxWork, 0, `positive drag work at step ${steady.workStep}`);
  assert.ok(steady.breaks.length <= 1 && steady.breaks.every(s => s < 4 * hz));
  assert.ok(Math.abs((steady.x[22] - steady.x[14]) / 8 - east) < 0.05 * east);
  assert.ok(Math.abs((steady.y[18] - steady.y[22]) / 4 - 6.4) < 0.4);
});

test('elastic lines: drift, fall through the air, thermal and release on landing', () => {
  const calm = drop('elastic', 'calm', 24);
  const wind = drop('elastic', 'steady', 24);
  const lift = drop('elastic', 'thermal', 24);
  // Average over a swing. The rising column reaches full strength below 100 m.
  const drift = (wind.x[24] - wind.x[14]) / 10;
  const fall = (d: typeof calm) => (d.y[20] - d.y[24]) / 4;
  console.log({ drift, calm: fall(calm), steady: fall(wind), thermal: fall(lift) });
  assert.ok(Math.abs(drift - east) < 0.05 * east);
  assert.ok(fall(calm) > 5 && fall(calm) < 8);
  assert.ok(Math.abs(fall(wind) - fall(calm)) < 0.05 * fall(calm));
  assert.ok(Math.abs(fall(calm) - fall(lift) - 3) < 0.15);
});

for (const lines of ['stock', 'elastic'] as const) {
  test(`gusts swing the ${lines} pod without slack-line drag adding air-relative energy`, () => {
    const { x, breaks, slack, maxRatio } = drop(lines, 'gust', 24);
    assert.deepEqual(breaks, []);
    assert.ok(slack > 60);
    if (lines === 'stock') assert.ok(maxRatio > 0.49, 'exercise the cap in flight');
    const speeds = x.slice(13).map((v, i) => v - x[i + 12]);
    console.log({ slow: Math.min(...speeds), fast: Math.max(...speeds) });
    assert.ok(Math.min(...speeds) < 2 && Math.max(...speeds) > 10);
  });
}
