// Purpose: plan 007, phase 7.7: what the 6.7 in-flight rule costs a free climbing rocket. The tall
// rocket of 5.11 stands 10 s on the pad, unclamped, then climbs at full thrust for 60 s; the same
// rocket on its clamp under the same thrust is the 6.13 reference. Each is run with sleeping on and
// with every segment live. Per 10 s window: substeps (mean / max), ms per step, segments asleep
// (mean), sleeps and wakes per second, the share of steps in flight, height and speed.
// Value: the in-flight cost as a number, for the plan's open question (release barely loaded
// segments in flight, or not).
// Usage: node --experimental-strip-types scripts/climb-timing.mjs [repeats]
//   (needs the release WebAssembly build; default 3 repeats, the fastest ms kept)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repeats = Number(process.argv[2] ?? 3);
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core, EVENT_SLEEP, EVENT_WAKE } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch } = await src('commands.ts');
const { prepareFlight } = await src('flight.ts');
const { prepareTallRocket } = await src('tall-rocket.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const ROCKET = readFileSync(join(root, 'test', 'fixtures', 'tall-rocket.craft.json'), 'utf8');
const STAND = 600;
const CLIMB = 3600;
const WINDOW = 600;

/** One run; returns per-window rows. */
function run(clamped, sleeping) {
  const setup = clamped ? prepareTallRocket(ROCKET, { sleeping }).flight.setup : prepareFlight(ROCKET, undefined, { sleeping }).setup;
  const world = new World(core);
  world.apply(setup);
  const nodes = world.nodeCount;
  const rows = [];
  let w = null;
  for (let s = 0; s < STAND + CLIMB; s++) {
    if (s % WINDOW === 0) {
      w = { from: s, steps: 0, sub: 0, maxSub: 0, ms: 0, asleep: 0, sleeps: 0, wakes: 0, flying: 0, y: 0, v: 0 };
      rows.push(w);
      if (s === 0) {
        const p = world.positions();
        let y = 0;
        for (let i = 0; i < nodes; i++) y += p[3 * i + 1];
        w.y0 = y / nodes;
      }
    }
    if (s === STAND) {
      const b = new CommandBatch();
      b.setThrottle(0, 1);
      world.apply(b);
    }
    const t0 = performance.now();
    const n = world.step();
    w.ms += performance.now() - t0;
    w.steps++;
    w.sub += n;
    w.maxSub = Math.max(w.maxSub, n);
    for (const e of world.events()) {
      if (e.kind === EVENT_SLEEP) w.sleeps++;
      if (e.kind === EVENT_WAKE) w.wakes++;
    }
    const sl = world.sleep();
    w.asleep += sl.asleep.reduce((a, x) => a + (x !== 0 ? 1 : 0), 0);
    if (sl.flying.some((f) => f !== 0)) w.flying++;
    if (w.steps === WINDOW) {
      const p = world.positions();
      let y = 0;
      for (let i = 0; i < nodes; i++) y += p[3 * i + 1];
      w.y = y / nodes;
      // Mean climb speed over the window, from the mean height at its two ends.
      w.v = (w.y - (rows.length > 1 ? rows[rows.length - 2].y : w.y0)) / (WINDOW / 60);
    }
  }
  const segments = world.sleep().asleep.length;
  world.free();
  return { rows, segments };
}

function best(clamped, sleeping) {
  const rs = Array.from({ length: repeats }, () => run(clamped, sleeping));
  const out = rs[0];
  out.rows.forEach((r, i) => (r.ms = Math.min(...rs.map((x) => x.rows[i].ms))));
  return out;
}

const fmt = (name, { rows, segments }) =>
  rows
    .map((r) => {
      const t = `${r.from / 60}-${(r.from + r.steps) / 60} s`;
      const sec = r.steps / 60;
      return `| ${name} | ${t} | ${(r.sub / r.steps).toFixed(1)} / ${r.maxSub} | ${(r.ms / r.steps).toFixed(3)} | ${(r.asleep / r.steps).toFixed(1)} of ${segments} | ${(r.sleeps / sec).toFixed(2)} | ${(r.wakes / sec).toFixed(2)} | ${((100 * r.flying) / r.steps).toFixed(0)}% | ${r.y.toFixed(0)} | ${r.v.toFixed(1)} |`;
    })
    .join('\n');

console.log('| run | window | substeps mean / max | ms/step | asleep (mean) | sleeps/s | wakes/s | in flight | height m | climb m/s |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
console.log(fmt('free, sleeping', best(false, true)));
console.log(fmt('free, all live', best(false, false)));
console.log(fmt('clamped, sleeping', best(true, true)));
console.log(fmt('clamped, all live', best(true, false)));
