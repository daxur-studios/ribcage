// Purpose: Plan 040, phase 40.4: the recorded runs of the "Tiny planet" page's coast scenes. A hopper
// climbs off the 250 m planet, cuts its engine, coasts for about a minute in vacuum with rest in
// flight on, then lands on its engine or, in the second run, does not and hits.
// Value: the page replays a run Node made, and this prints what resting saved (solver passes a step)
// and whether resting changed what broke, against the same commands on a craft that never rests.
// Usage (needs the release WebAssembly build):
//   node --experimental-strip-types scripts/planet-coast-tape.ts          writes test/fixtures/planet-coast-*.rcrd.gz
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN, Core, NODE_ALIVE } from '../src/core.ts';
import { SEG_NEVER_LIVE } from '../src/commands.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { loadCraft } from '../src/parts/craft-file.ts';
import { encodeRecording, Recorder } from '../src/recording.ts';
import { World } from '../src/world.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const craftText = readFileSync(join(root, 'test', 'fixtures', 'hopper.craft.json'), 'utf8');

const RADIUS = 250;
const G0 = 9.81;
const DT = 1 / 60;
const THRUST = 80_000;
/** Steps of full throttle off the ground. */
const BURN = Number(process.env['BURN'] ?? 270);
/** Braking the landing burn plans for, as a share of what the engine can do net of gravity. */
const PLAN = 0.6;
const TOUCH = 1.5;

export interface Flight {
  name: string;
  landing: boolean;
  rest: boolean;
}

export function fly(flight: Flight): { bytes: Uint8Array; report: string } {
  const loaded = loadCraft(craftText);
  const setup = new CommandBatch();
  compileCraft(setup, loaded.craft, { segments: true, rigid: true });
  setup.setSleeping(flight.rest ? 'coast' : 'park');
  setup.setPlanet({ centre: [0, -RADIUS, 0], radius: RADIUS, g0: G0 });
  setup.setPlanetGround(0.8, 0);
  const world = new World(core);
  const rec = new Recorder(world);
  const res = rec.setup(setup);
  if (res.rejected !== 0) throw new Error(`${flight.name}: setup rejected ${res.rejected} commands`);

  let throttle = 0;
  let cut = false;
  let down = -1;
  let apex = 0;
  let touch = 0;
  let coastSteps = 0;
  let restingSteps = 0;
  let coastPasses = 0;
  let awakePasses: number[] = [];
  for (let s = 0; s < 12_000; s++) {
    const snap = world.snapshot([0, 0, 0]);
    let low = Infinity;
    for (let i = 0; i < world.nodeCount; i++) {
      if (!(snap.nodeFlags[i]! & NODE_ALIVE)) continue;
      const p = snap.positions;
      low = Math.min(low, Math.hypot(p[3 * i]!, p[3 * i + 1]! + RADIUS, p[3 * i + 2]!) - RADIUS);
    }
    const v = world.vesselProps(0);
    const up = v.momentum[1] / v.mass;
    apex = Math.max(apex, low);
    const g = G0 * (RADIUS / (RADIUS + low)) ** 2;
    let want = 0;
    if (s < BURN) want = 1;
    else if (flight.landing && down < 0 && up < 0) {
      // Hold the fall under a braking curve that ends at the ground at TOUCH m/s.
      const brake = PLAN * (THRUST / v.mass - g);
      const target = -Math.sqrt(TOUCH * TOUCH + 2 * brake * Math.max(0, low));
      if (cut || up <= target + 2) {
        cut = true;
        want = Math.min(1, Math.max(0, (v.mass * (g + brake + 3 * (target - up))) / THRUST));
      }
    }
    if (flight.landing && down < 0 && s > BURN && low < 0.25 && up > -4 * TOUCH) {
      down = s;
      touch = -up;
      want = 0;
    }
    if (down >= 0) want = 0;
    want = Math.round(want * 100) / 100;
    const batch = new CommandBatch();
    if (want !== throttle) {
      batch.setThrottle(0, want);
      throttle = want;
    }
    const passes = rec.step(batch);
    if (s >= BURN && down < 0 && want === 0) {
      coastSteps++;
      coastPasses += passes;
      const asleep = world.sleep().asleep;
      const live = world.segments().flags;
      if (asleep.length > 0 && asleep.every((a, i) => a !== 0 || (live[i]! & SEG_NEVER_LIVE) !== 0)) restingSteps++;
    } else if (s < BURN) awakePasses.push(passes);
    if (down < 0 && s > BURN && !flight.landing && low < 0.25) {
      down = s;
      touch = -up;
    }
    if (s % 120 === 0 && process.env['TRACE']) console.log(`  t ${(s * DT).toFixed(0)} h ${low.toFixed(2)} up ${up.toFixed(2)} thr ${want} passes ${passes} asleep ${[...world.sleep().asleep].filter((a) => a !== 0).length}/${world.sleep().asleep.length}`);
    if (down >= 0 && s > down + 420) break;
  }
  const flags = world.snapshot([0, 0, 0]).beams.flags;
  let broken = 0;
  for (const f of flags) if (f & BEAM_BROKEN) broken++;
  const done = rec.finish();
  const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  const report = `${flight.name}${flight.rest ? '' : ' (never rests)'}: ${done.steps} steps, up to ${apex.toFixed(0)} m, coast ${(coastSteps * DT).toFixed(0)} s of which resting ${(restingSteps * DT).toFixed(0)} s, passes ${(coastPasses / Math.max(1, coastSteps)).toFixed(1)} a step coasting and ${mean(awakePasses).toFixed(1)} climbing, down at step ${down} at ${touch.toFixed(1)} m/s, ${broken} of ${flags.length} beams broken`;
  world.free();
  return { bytes: encodeRecording(done), report };
}

for (const [name, landing] of [['coast-land', true], ['coast-hit', false]] as const) {
  for (const rest of (process.env['TRACE'] ? [true] : [false, true])) {
    const r = fly({ name, landing, rest });
    console.log(r.report);
    if (rest) writeFileSync(join(root, 'test', 'fixtures', `planet-${name}.rcrd.gz`), gzipSync(r.bytes, { level: 9 }));
  }
}
