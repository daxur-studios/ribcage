// Purpose: find the live plane's trim on the core (plan 006, phase 6.10): the elevator, throttle,
// angle of attack, aileron and rudder at which the elastic reference plane holds height, speed,
// wings level and heading at cruise, and print them for `LIVE_TRIM_DEGREES` in src/plane-flight.ts.
// Value: the reference model's trim holds the rigid plane, not the live one (ER 006, phase 6.10);
// this is how the stored constants were made, and how to make them again if the plane changes.
// Usage: node scripts/plane-trim.mjs [craft file]   (up to three minutes; needs the release WebAssembly build)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { preparePlaneFlight, planeTrim, planeState } = await src('plane-flight.ts');
const { loadCraft } = await src('parts/craft-file.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const text = readFileSync(process.argv[2] ?? join(root, 'test', 'fixtures', 'plane.craft.json'), 'utf8');
const D = Math.PI / 180;
const SETTLE = 120;

/** Flies `steps` steps at trim `t`; rates from step SETTLE to the end. */
function measure(t, steps) {
  const f = preparePlaneFlight(text, { trim: t });
  const w = new World(core);
  w.apply(f.setup);
  let s0;
  let st;
  let alpha = 0;
  for (let s = 1; s <= steps; s++) {
    w.step();
    st = planeState(w, f);
    if (s === SETTLE) s0 = st;
    if (s > SETTLE) alpha += st.alpha;
  }
  w.free();
  const T = (steps - SETTLE) / 60;
  return { climb: (st.height - s0.height) / T, accel: (st.speed - s0.speed) / T, roll: (st.roll - s0.roll) / T, turn: (st.heading - s0.heading) / T, alpha: alpha / (steps - SETTLE) };
}

/** One Newton step on two trim fields `a`, `b` (radians or throttle) for two measured rates. */
function newton(t, a, da, b, db, ra, rb, steps) {
  const m = measure(t, steps);
  const ma = measure({ ...t, [a]: t[a] + da }, steps);
  const mb = measure({ ...t, [b]: t[b] + db }, steps);
  const J = [
    [(ma[ra] - m[ra]) / da, (mb[ra] - m[ra]) / db],
    [(ma[rb] - m[rb]) / da, (mb[rb] - m[rb]) / db],
  ];
  const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
  return { ...t, [a]: t[a] + (-m[ra] * J[1][1] + J[0][1] * m[rb]) / det, [b]: t[b] + (-J[0][0] * m[rb] + J[1][0] * m[ra]) / det };
}

// Pitch: from the reference trim, the elevator and throttle that hold height and speed over 10 s,
// with the launch angle set to the angle of attack the plane then flies at.
let t = { ...planeTrim(loadCraft(text).craft), aileron: 0, rudder: 0 };
for (let k = 0; k < 3; k++) {
  for (let i = 0; i < 3; i++) t = newton(t, 'elevator', 0.2 * D, 'throttle', 0.02, 'climb', 'accel', 600);
  t = { ...t, alpha: measure(t, 600).alpha * D };
}
// Roll and yaw: the aileron and rudder that hold the wings level and the heading over 60 s.
for (let i = 0; i < 3; i++) t = newton(t, 'aileron', 0.05 * D, 'rudder', 0.05 * D, 'roll', 'turn', 3600);
const deg = (x) => Math.round((x / D) * 1e4) / 1e4;
console.log(`{ alpha: ${deg(t.alpha)}, elevator: ${deg(t.elevator)}, throttle: ${Math.round(t.throttle * 1e5) / 1e5}, aileron: ${deg(t.aileron)}, rudder: ${deg(t.rudder)} }`);
