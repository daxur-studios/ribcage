// Purpose: Plan 040, phase 40.3: what a craft with joints costs coasting in vacuum around a planet, and
// whether letting it rest there (each side of a joint its own rigid body) changes what happens next.
// Value: decides whether resting jointed craft is worth building. "Awake" is `setSleeping('park')`, the
// rule today; "resting" is `setSleeping('coast')` on the trial build.
// Usage (needs the release WebAssembly build):
//   node --experimental-strip-types scripts/jointed-rest.ts <case>     one comparison, untimed
//   node --experimental-strip-types scripts/jointed-rest.ts list       the case names
//   node --experimental-strip-types scripts/jointed-rest.ts spread <landing case>
//     the same landing from 8 starts a hair apart, awake and resting: how much of a gap is chance
//   ae queue run --exclusive --label "ribcage jointed coast cost" -- node --experimental-strip-types scripts/jointed-rest.ts time
import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_SLEEP, EVENT_WAKE, EVENT_YIELD } from '../src/core.ts';
import { clearance, PAD, prepareDrop } from '../src/landing.ts';
import { compactHopperText, HOPPER_LOCK_BREAK, legMech } from '../src/mech-scenes.ts';
import { World } from '../src/world.ts';

const read = (p: string): Buffer => readFileSync(new URL(`../${p}`, import.meta.url));
const core = await Core.load(new Uint8Array(read('target/wasm32-unknown-unknown/release/beam_core.wasm')));
const craft = (name: string): string => read(`test/fixtures/${name}.craft.json`).toString('utf8');

type Mode = 'park' | 'coast';
interface Case {
  text: () => string;
  /** Touchdown speed, m/s: sets the drop height. */
  speed: number;
  steps: number;
  legs?: boolean;
  /** Button presses on the legs, by step. */
  presses?: Record<number, string>;
  /** Throttle keys for every thruster, by step. */
  throttle?: Record<number, number>;
}
const compact = (): string => compactHopperText(craft('hopper'));
const HIGH = Math.sqrt(2 * 9.81 * 1000);
const land = (speed: number): number => Math.round((speed / 9.81) * 60) + 300;
const cases: Record<string, Case> = {
  'legs-coast': { text: compact, speed: HIGH, steps: 600, legs: true },
  'rover-coast': { text: () => craft('rover'), speed: HIGH, steps: 600 },
  'legs-retract': { text: compact, speed: HIGH, steps: 700, legs: true, presses: { 200: 'retract', 400: 'deploy' } },
  'legs-fold-long': { text: compact, speed: HIGH * 2, steps: 1800, legs: true, presses: { 200: 'retract', 900: 'deploy' } },
  'legs-engine': { text: compact, speed: HIGH, steps: 600, legs: true, throttle: { 240: 0.6, 330: 0 } },
  'legs-long': { text: compact, speed: Math.sqrt(2 * 9.81 * 100_000), steps: 3600, legs: true },
  'rover-long': { text: () => craft('rover'), speed: Math.sqrt(2 * 9.81 * 100_000), steps: 3600 },
};
for (const v of [15, 20, 25]) cases[`legs-land-${v}`] = { text: compact, speed: v, steps: land(v), legs: true };
for (const v of [15, 20, 25]) cases[`rover-land-${v}`] = { text: () => craft('rover'), speed: v, steps: land(v) };

interface Out {
  subs: number[];
  share: number[];
  pos: Float64Array[];
  joints: number[][];
  broken: Set<number>;
  yielded: Set<number>;
  firstYield: number;
  touch: number;
  wakes: number;
  sleeps: number;
  reasons: Map<number, number>;
  ms: number;
}

function play(c: Case, mode: Mode, keep: boolean): Out {
  const f = prepareDrop(c.text(), PAD, c.speed, undefined, { aero: false });
  f.setup.setPlanet({ centre: [0, -600_000, 0], radius: 600_000, g0: 9.81 });
  f.setup.setSleeping(mode);
  const mech = c.legs ? legMech(f.loaded.craft, HOPPER_LOCK_BREAK) : null;
  const w = new World(core);
  const res = w.apply(f.setup);
  if (res.rejected) throw new Error(`setup rejected ${res.rejected}`);
  const o: Out = { subs: [], share: [], pos: [], joints: [], broken: new Set(), yielded: new Set(), firstYield: -1, touch: -1, wakes: 0, sleeps: 0, reasons: new Map(), ms: 0 };
  for (let s = 0; s < c.steps; s++) {
    const b = new CommandBatch();
    mech?.script(b, s);
    if (c.presses?.[s]) mech!.mech.press(b, c.presses[s]!, s);
    if (c.throttle?.[s] !== undefined) for (let t = 0; t < f.thrusterCount; t++) b.setThrottle(t, c.throttle[s]!);
    w.apply(b);
    const t0 = performance.now();
    o.subs.push(w.step());
    if (s >= c.steps / 2) o.ms += performance.now() - t0;
    if (!keep) continue;
    for (const e of w.events()) {
      if (e.kind === EVENT_BREAK) o.broken.add(e.index);
      if (e.kind === EVENT_YIELD) {
        o.yielded.add(e.index);
        if (o.firstYield < 0) o.firstYield = s;
      }
      if (e.kind === EVENT_SLEEP) o.sleeps++;
      if (e.kind === EVENT_WAKE) {
        o.wakes++;
        o.reasons.set(e.value, (o.reasons.get(e.value) ?? 0) + 1);
      }
    }
    const a = [...w.sleep().asleep];
    o.share.push(a.filter((x) => x !== 0).length / a.length);
    o.pos.push(w.positions().slice());
    o.joints.push([...w.joints().angle]);
    if (o.touch < 0 && c.speed < 100 && clearance(f.loaded.craft, w.positions(), f.field) < 0.002) o.touch = s;
  }
  o.ms /= c.steps - Math.ceil(c.steps / 2);
  w.free();
  return o;
}

const [what = 'list', runsArg = '5'] = process.argv.slice(2);
if (what === 'list') console.log(Object.keys(cases).join('\n'));
else if (what === 'time') {
  const ms: Record<string, number[]> = {};
  for (let r = 0; r <= Number(runsArg); r++) {
    for (const n of ['legs-coast', 'rover-coast']) {
      for (const m of (r % 2 ? ['coast', 'park'] : ['park', 'coast']) as Mode[]) {
        const o = play(cases[n]!, m, false);
        // Run 0 warms the compiler up.
        if (r > 0) (ms[`${n} ${m}`] ??= []).push(o.ms);
      }
    }
  }
  for (const [k, v] of Object.entries(ms)) {
    v.sort((a, b) => a - b);
    console.log(`${k}: median ${v[v.length >> 1]!.toFixed(3)} ms a step (${v[0]!.toFixed(3)} to ${v[v.length - 1]!.toFixed(3)})`);
  }
} else if (what === 'spread') {
  const c = cases[runsArg]!;
  const row = { park: [] as Out[], coast: [] as Out[] };
  // 0.02 m/s moves the start by 3 to 5 cm.
  for (let k = 0; k < 8; k++) for (const m of ['park', 'coast'] as const) row[m].push(play({ ...c, speed: c.speed + 0.02 * k }, m, true));
  for (const [n, o] of [['awake  ', row.park], ['resting', row.coast]] as const) {
    const mid = (x: number[]): string => `${(x.reduce((p, q) => p + q, 0) / x.length).toFixed(1)} (${Math.min(...x)} to ${Math.max(...x)})`;
    console.log(`${runsArg} ${n} broken ${mid(o.map((x) => x.broken.size))}, yielded ${mid(o.map((x) => x.yielded.size))}, first yield step ${o.map((x) => x.firstYield).join(' ')}`);
  }
} else {
  const c = cases[what];
  if (!c) throw new Error(`no case ${what}`);
  const [a, b] = [play(c, 'park', true), play(c, 'coast', true)];
  const mean = (x: number[]): string => (x.reduce((p, q) => p + q, 0) / x.length).toFixed(2);
  const centre = (p: Float64Array, k: number): number => {
    let t = 0;
    for (let i = k; i < p.length; i += 3) t += p[i]!;
    return (3 * t) / p.length;
  };
  const gap = (s: number): [number, number] => {
    const [p, q] = [a.pos[s]!, b.pos[s]!];
    let worst = 0;
    for (let i = 0; i < p.length; i += 3) worst = Math.max(worst, Math.hypot(p[i]! - q[i]!, p[i + 1]! - q[i + 1]!, p[i + 2]! - q[i + 2]!));
    return [Math.hypot(...[0, 1, 2].map((k) => centre(p, k) - centre(q, k))), worst];
  };
  let jointGap = 0;
  a.joints.forEach((j, s) => j.forEach((x, k) => (jointGap = Math.max(jointGap, Math.abs(x - b.joints[s]![k]!)))));
  console.log(`== ${what}`);
  for (const [n, o] of [['awake  ', a], ['resting', b]] as const) {
    // Before touchdown, or the second half of a run that does not land.
    const cut = <T>(x: T[]): T[] => (o.touch > 0 ? x.slice(0, o.touch) : x.slice(c.steps >> 1));
    const [subs, share] = [cut(o.subs), cut(o.share)];
    console.log(`${n} substeps ${mean(subs)} (last ${subs.at(-1)}), asleep share ${mean(share)} (last ${share.at(-1)!.toFixed(2)}), touch ${o.touch}, first yield ${o.firstYield}, yielded ${o.yielded.size}, broken ${o.broken.size}, sleeps ${o.sleeps}, wakes ${o.wakes} ${JSON.stringify([...o.reasons])}`);
  }
  for (const s of a.touch > 0 ? [a.touch - 1, c.steps - 1] : [c.steps - 1]) {
    const [m, n] = gap(s);
    console.log(`step ${s}: centre apart ${m.toExponential(2)} m, worst node ${n.toExponential(2)} m`);
  }
  // Runs of steps at the floor of 4 substeps, resting.
  const runs: string[] = [];
  b.subs.forEach((n, s) => {
    if (n === 4 && b.subs[s - 1] !== 4) runs.push(`${s}-`);
    if (n !== 4 && b.subs[s - 1] === 4) runs[runs.length - 1] += s;
  });
  console.log(`resting at 4 substeps over steps ${runs.join(', ')}`);
  console.log(`largest joint difference ${jointGap.toExponential(2)} (rad or m)`);
}
