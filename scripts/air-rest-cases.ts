// Purpose: Plan 040, phase 40.2: what resting in air does to other craft and to what ends a flight: landings,
// a hit from another craft, a blast, a parachute that opens too fast, gusts, storms, an engine cut.
// Value: each case is flown awake (`park`) and resting (`air`) from the same few starts, a hairline
// apart, so a change made by resting can be told from the spread the awake craft shows by itself.
// Usage (release WebAssembly build; CORE_WASM picks another): node --experimental-strip-types scripts/air-rest-cases.ts <case> [starts]
//   Start k also gets k * WIND m/s of steady side wind (default 0), a nudge that can tip a craft; TRACE=1 prints
//   speed and tilt once a second. EARLY=<step> wakes the resting craft for good at that step, to tell what resting
//   changed before it from what it changed at the hit. HASHES=1 only prints the end hash of modes 0, 1, 2 and 3.
//   Cases: land:<craft>:<m/s>  gust:<craft>  storm:<seed>  torn  chute-land  blast:<kg>  hit  save  (list with no argument)
import { readFileSync } from 'node:fs';
import { CHUTE_LANDING, CHUTE_TORN, chuteCraftFile } from '../src/chute-scene.ts';
import { append, compiled, counts, joinBytes } from '../src/collision-scenes.ts';
import { CommandBatch } from '../src/commands.ts';
import { EVENT_BREAK, EVENT_SLEEP, EVENT_WAKE, EVENT_YIELD } from '../src/core.ts';
import { prepareFlight } from '../src/flight.ts';
import { clearance, PAD, prepareDrop, placeCraft } from '../src/landing.ts';
import { saveCraft } from '../src/parts/craft-file.ts';
import { buildControls, sendControlAction } from '../src/parts/controls.ts';
import { World } from '../src/world.ts';
import { climb, core } from './air-rest-flights.ts';

interface Case {
  setup: CommandBatch;
  steps: number;
  list?(s: number, w: World): CommandBatch | undefined;
  /** Height over the ground, to find the touchdown. */
  clear?(w: World): number;
  /** Steps to run on after touchdown; the run stops there. */
  after?: number;
  /** Save and reload at this step (resting run only): the end hash must match the run without. */
  saveAt?: number;
}

const text = (name: string): string => readFileSync(new URL(`../test/fixtures/${name}.craft.json`, import.meta.url), 'utf8');
const [id = '', startsArg = '3'] = process.argv.slice(2);
const [kind, a = '', b = ''] = id.split(':');
const WIND = Number(process.env.WIND ?? '0');
const TRACE = process.env.TRACE === '1';
const EARLY = Number(process.env.EARLY ?? '-1');

/** Case `id` from start `k`: k = 0 is the plain one, the others are 1 mm/s of touchdown speed apart. */
function build(k: number): Case {
  const nudge = k * 1e-3;
  const drop = (craft: string, speed: number): Case => {
    const f = prepareDrop(text(craft), PAD, speed + nudge, undefined, { stance: craft !== 'plane' });
    if (WIND * k !== 0) f.setup.setWeather({ east: WIND * k, north: 0 });
    return { setup: f.setup, steps: 3000, clear: (w) => clearance(f.loaded.craft, w.positions(), f.field) };
  };
  if (kind === 'land') return { ...drop(a, Number(b)), after: 240 };
  if (kind === 'gust') {
    const c = drop(a, 320);
    c.setup.setWeather({ east: 15 + WIND * k, north: 5, gust: 0.8, seed: 7 });
    return c;
  }
  if (kind === 'storm') {
    const f = climb(false);
    f.setup.setWeather({ east: 30 + nudge + WIND * k, north: 0, gust: 1, seed: Number(a) });
    // 13 s after the engine cut that ends the climb.
    return { setup: f.setup, steps: 1500, list: (s) => (s < f.steps ? f.list(s) : undefined) };
  }
  if (kind === 'torn' || kind === 'chute-land') {
    const base = kind === 'torn' ? CHUTE_TORN : CHUTE_LANDING;
    const plan = { ...base, height: base.height + nudge * 10 };
    const f = prepareFlight(saveCraft(chuteCraftFile(text('hopper'), plan)));
    const built = buildControls(core, f.setup, f.loaded.file, f.loaded.craft);
    return {
      setup: f.setup,
      steps: plan.steps,
      after: 240,
      clear: (w) => clearance(f.loaded.craft, w.positions(), f.field),
      list: (s) => {
        const i = plan.stages.findIndex(([at]) => at === s);
        if (i < 0) return undefined;
        const batch = new CommandBatch();
        sendControlAction(batch, built, `stage${i}`, 1);
        return batch;
      },
    };
  }
  if (kind === 'blast') {
    const c = drop('hopper', 150);
    return {
      ...c,
      steps: 660,
      list: (s, w) => {
        if (s !== 540) return undefined;
        const p = w.positions();
        const batch = new CommandBatch();
        batch.blast(p[0]! + 6, p[1]! - 4, p[2]!, Number(a), 60);
        return batch;
      },
    };
  }
  if (kind === 'hit') {
    // A raft with no air on it starts 60 m over the hopper and catches it up.
    const f = prepareDrop(text('hopper'), PAD, 200 + nudge, undefined, { collide: true });
    const y = f.loaded.file.place.y;
    const records: Uint8Array[] = [];
    const n = counts();
    append(records, f.setup.bytes, n, 'hopper');
    append(records, compiled(placeCraft(text('raft'), { x: 0.3 + WIND * k, y: y + 60, z: 0.2, yaw: 1 })), n, 'raft');
    return { setup: CommandBatch.fromBytes(joinBytes(records)), steps: 900 };
  }
  if (kind === 'save') return { ...drop('hopper', 150), steps: 700, saveAt: 500 };
  throw new Error('cases: land:<craft>:<m/s> gust:<craft> storm:<seed> torn chute-land blast:<kg> hit save');
}

interface Out {
  touch: number;
  touchSpeed: number;
  asleepAtTouch: boolean;
  broken: Set<number>;
  yielded: Set<number>;
  speed: number;
  end: Float64Array;
  worstWakes: number;
  worstSleeps: number;
  rested: number;
  substeps: number;
  wakes: string[];
  trace: string[];
  hash: bigint;
}

const worst = (list: number[][]): number => Math.max(0, ...list.filter(Boolean).map((at) => Math.max(...at.map((from) => at.filter((x) => x >= from && x < from + 600).length))));

function run(k: number, mode: boolean | 'park' | 'coast' | 'air', reload = false): Out {
  const c = build(k);
  c.setup.setSleeping(mode);
  let world = new World(core);
  const applied = world.apply(c.setup);
  if (applied.rejected > 0) throw new Error(`${applied.rejected} setup records refused`);
  const out: Out = { touch: -1, touchSpeed: NaN, asleepAtTouch: false, broken: new Set(), yielded: new Set(), speed: 0, end: new Float64Array(), worstWakes: 0, worstSleeps: 0, rested: 0, substeps: 0, wakes: [], trace: [], hash: 0n };
  const wake: number[][] = [];
  const sleep: number[][] = [];
  let steps = 0;
  let stop = c.steps;
  let speed = 0;
  // Tilt: how far the line between the first craft's two farthest nodes at the start has turned.
  const axis = (p: Float64Array): number[] => [0, 1, 2].map((i) => p[3 * hi + i]! - p[3 * lo + i]!);
  let [lo, hi] = [0, 0];
  const p0 = world.positions();
  for (let i = 0; i < p0.length / 3; i++) {
    if (p0[3 * i + 1]! < p0[3 * lo + 1]!) lo = i;
    if (p0[3 * i + 1]! > p0[3 * hi + 1]!) hi = i;
  }
  const from = axis(p0);
  for (let s = 0; s < stop; s++) {
    if (reload && s === c.saveAt) {
      const bytes = world.save();
      world.free();
      world = new World(core);
      world.load(bytes);
    }
    const list = c.list?.(s, world);
    if (list) world.apply(list);
    if (mode === 'air' && s === EARLY) {
      const stay = new CommandBatch();
      stay.setSleeping('park');
      world.apply(stay);
    }
    const asleep = world.sleep().asleep.some((x) => x !== 0);
    const flying = out.touch < 0;
    const sub = world.step();
    if (flying) {
      steps++;
      out.substeps += sub;
      if (asleep) out.rested++;
    }
    const why = new Set<number>();
    for (const e of world.events()) {
      if (e.kind === EVENT_BREAK) out.broken.add(e.index);
      if (e.kind === EVENT_YIELD) out.yielded.add(e.index);
      if (!flying) continue;
      if (e.kind === EVENT_WAKE) {
        (wake[e.index] ??= []).push(s);
        why.add(e.value);
      }
      if (e.kind === EVENT_SLEEP) (sleep[e.index] ??= []).push(s);
    }
    if (why.size > 0) out.wakes.push(`${s}(${[...why].join('+')})`);
    if (flying && c.clear && c.clear(world) <= 0.002) {
      out.touch = s;
      out.touchSpeed = speed;
      out.asleepAtTouch = asleep;
      stop = Math.min(stop, s + 1 + (c.after ?? 0));
    }
    const vp = world.vesselProps(0);
    speed = Math.hypot(...vp.momentum) / vp.mass;
    if (TRACE && s % 60 === 59) {
      const now = axis(world.positions());
      const cos = now.reduce((t, v, i) => t + v * from[i]!, 0) / Math.hypot(...now) / Math.hypot(...from);
      out.trace.push(`${s + 1}:${speed.toFixed(1)}/${((Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI).toFixed(1)}${asleep ? 'z' : ''}`);
    }
  }
  out.speed = speed;
  out.end = world.positions().slice();
  out.worstWakes = worst(wake);
  out.worstSleeps = worst(sleep);
  out.rested /= steps;
  out.substeps /= steps;
  out.hash = world.stateHash;
  world.free();
  return out;
}

const centre = (p: Float64Array): number[] => [0, 1, 2].map((k) => p.reduce((sum, v, i) => (i % 3 === k ? sum + v : sum), 0) / (p.length / 3));
const show = (o: Out[]): string =>
  `broken ${o.map((x) => x.broken.size).join(' ')}; yielded ${o.map((x) => x.yielded.size).join(' ')}; touch step ${o.map((x) => x.touch).join(' ')} at ${o.map((x) => x.touchSpeed.toFixed(2)).join(' ')}; end speed ${o.map((x) => x.speed.toFixed(2)).join(' ')}; passes ${o.map((x) => x.substeps.toFixed(1)).join(' ')}`;

if (process.env.HASHES === '1') {
  console.log(`${id} ${([false, true, 'park', 'coast'] as const).map((m) => `${m}:${run(0, m).hash.toString(16)}`).join(' ')}`);
  process.exit(0);
}
const starts = kind === 'save' ? 1 : Number(startsArg);
const live: Out[] = [];
const rest: Out[] = [];
// Sleeping off altogether: tells what resting in flight changed from what `park` itself changes on the ground.
const off: Out[] = [];
for (let k = 0; k < starts; k++) {
  live.push(run(k, 'park'));
  rest.push(run(k, 'air'));
  if (process.env.OFF === '1') off.push(run(k, false));
}
const apart = live.map((l, k) => {
  const [x, y] = [centre(l.end), centre(rest[k]!.end)];
  return Math.hypot(...x.map((v, i) => v - y[i]!)).toFixed(2);
});
console.log(
  `${id}\n  awake   ${show(live)}\n  resting ${show(rest)}\n${off.length > 0 ? `  off     ${show(off)}\n` : ''}  rested ${rest.map((r) => `${(100 * r.rested).toFixed(0)}%`).join(' ')} of the flight; most on one part in 10 s: wakes ${rest.map((r) => r.worstWakes).join(' ')}, sleeps ${rest.map((r) => r.worstSleeps).join(' ')}; (awake run: ${live.map((l) => `${l.worstWakes}/${l.worstSleeps}`).join(' ')}); ends apart ${apart.join(' ')} m; asleep at touchdown ${rest.map((r) => (r.asleepAtTouch ? 'yes' : 'no')).join(' ')}\n  wakes in flight, step(reasons): ${rest[0]!.wakes.slice(0, 14).join(' ')}${rest[0]!.wakes.length > 14 ? ` and ${rest[0]!.wakes.length - 14} more` : ''}${kind === 'save' ? `\n  save and reload: ${run(0, 'air', true).hash === rest[0]!.hash ? 'same hash' : 'DIFFERENT HASH'}` : ''}`,
);
if (TRACE) live.forEach((l, k) => console.log(`  start ${k}, step:speed/tilt (z resting)\n    awake   ${l.trace.join(' ')}\n    resting ${rest[k]!.trace.join(' ')}`));
