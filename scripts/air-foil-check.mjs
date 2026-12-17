// One-tick loads on isolated foils, before designing the glider and boat.
// Run with node scripts/air-foil-check.mjs after the release WebAssembly build.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { World } from '../src/world.ts';
import { AERO_STRIP } from '../src/parts/aero.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const zero = [0, 0, 0];
const frame = {pivot: zero, residual: zero, omega: zero, alpha: zero};

// +x forward, +y up, +z sideways. Give all four nodes the same starting
// velocity before attaching the strip. No gravity, hull, controls or thrust
// during the measured step. Use separate heights to isolate the two media.
function sample(kind, degrees, velocity, wind) {
  const w = new World(core);
  try {
    const wing = kind === 'wing', wet = kind === 'keel';
    const y = wet ? 2 : 7;
    const a = degrees * Math.PI / 180;
    const c = Math.cos(a), s = Math.sin(a);
    const points = [[0,y,0], wing ? [c,y+s,0] : [c,y,s], [.5,y,0], wing ? [.5,y,-1] : [.5,y+1,0]];
    const setup = new CommandBatch();
    const mass = 50;
    for (const [i, p] of points.entries()) {
      setup.addNode(...p, 1 / mass, .05);
      setup.addForce(i, ...velocity.map(v => v * mass * 60));
    }
    assert.equal(w.apply(setup).rejected, 0);
    w.stepInFrame(frame);
    const b = new CommandBatch();
    b.setWater(4, 1025);
    b.setAir(1.225, 0, wind, 340);
    // Area (m²), aspect ratio, minimum drag coefficient.
    b.addAeroElement(AERO_STRIP, wing ? [12,18,.012] : wet ? [.6,3,.012] : [10,4,.02]);
    for (let i=0; i<4; ++i) b.addAeroNode(0,i,.25);
    b.setAeroFrame(0,[0,1,2,3]);
    assert.equal(w.apply(b).rejected, 0);
    w.stepInFrame(frame);
    const {flow, force} = w.aero();
    assert.equal(w.waterDragCapped(), 0);
    for (let k=0; k<3; ++k) {
      const expected = (wet ? 0 : wind[k]) - velocity[k];
      assert.ok(Math.abs(flow[k] - expected) < 1e-6, `flow ${flow[k]} expected ${expected}`);
    }
    assert.equal(force.length, 3);
    assert.ok(force.every(Number.isFinite));
    return [...force];
  } finally {
    w.free();
  }
}

// Mirror the sail trim with the wind. Motion through still air should cost energy.
const sail = sample('sail', -55, [3,0,0], [0,0,8]);
const other = sample('sail', 55, [3,0,0], [0,0,-8]);
const calm = sample('sail', -55, [3,0,0], zero);
const headwind = sample('sail', 0, [3,0,0], [-8,0,0]);
assert.ok(sail[0] > 0 && sail[2] > 0 && calm[0] < 0 && headwind[0] < 0);
assert.ok(Math.abs(sail[0]-other[0]) < 1e-6 && Math.abs(sail[2]+other[2]) < 1e-6);

// Bow 45 degrees off headwind, boom 20 degrees off centre. At a prescribed
// forward speed, find the leeway where sail and keel cancel sideways.
// This leaves hull drag, heel, yaw and getting through a tack untested.
function loads(leeway) {
  const d = 8 / Math.sqrt(2);
  const wind = [-d,0,d], v = [3,0,leeway];
  const drive = sample('sail', -20, v, wind);
  const keel = sample('keel', 0, v, wind);
  // Lift can redirect lateral motion forward. Check net work in still water.
  assert.ok(3*keel[0] + leeway*keel[2] <= 0);
  return {drive, keel, combined: drive.map((f,k) => f + keel[k])};
}
let low = 0, high = .25;
assert.ok(loads(low).combined[2] > 0 && loads(high).combined[2] < 0);
for (let i=0; i<16; ++i) {
  const mid = (low+high)/2;
  if (loads(mid).combined[2] > 0) low = mid;
  else high = mid;
}
const leeway = (low+high)/2;
const {drive, keel, combined} = loads(leeway);
assert.ok(drive[2] > 0 && keel[2] < 0 && Math.abs(combined[2]) < .02 && combined[0] > 0);

// Moving up with the air should restore the original relative flow.
const level = sample('wing', 4, [25,0,0], zero);
const rising = sample('wing', 4, [25,0,0], [0,2,0]);
const climbing = sample('wing', 4, [25,2,0], [0,2,0]);
assert.ok(rising[1] > level[1] && level[1] > 0);
assert.ok(level.every((f,k) => Math.abs(f-climbing[k]) < 1e-6));
console.log('balanced leeway (m/s)', leeway.toFixed(4));
for (const [name, force] of Object.entries({sail, other, calm, headwind, drive, keel, combined, level, rising, climbing})) {
  console.log(name, 'forward / up / sideways (N)', force.map(x => x.toFixed(2)).join(' / '));
}
