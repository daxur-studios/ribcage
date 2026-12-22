// Purpose: Plan 040, phase 40.0: what a coasting craft costs with and without a planet (around one it
// may not sleep in flight, Plan 020 D4), and how loaded a rocket climbing in air is.
// Value: decides whether letting craft rest in flight is worth building. The coast with no planet
// stands in for the result, since the same craft may sleep there today.
// Usage (needs the release WebAssembly build):
//   node --experimental-strip-types scripts/coast-cost.ts record <dir>
//     writes <dir>/<scene>.rcrd and index.json, which core/examples/m8_bench.rs and
//     scripts/scale-browser.mjs read, and prints the climb's loads. Not timed.
//   ae queue run --exclusive --label "ribcage coast cost" -- node --experimental-strip-types scripts/coast-cost.ts time <dir> [runs]
//     times WebAssembly in Node, one thread, the scenes interleaved.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { PAD, prepareDrop } from '../src/landing.ts';
import { decodeRecording, encodeRecording, Recorder } from '../src/recording.ts';
import { warpCostScene } from '../src/warp-cost-scenes.ts';
import { World } from '../src/world.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [mode, dir, runsArg = '7'] = process.argv.slice(2);
if ((mode !== 'record' && mode !== 'time') || !dir) throw new Error('usage: coast-cost.ts record|time <dir> [runs]');
const fixture = (name: string): string => readFileSync(join(root, 'test', 'fixtures', `${name}.craft.json`), 'utf8');
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));

const CRAFT = ['tall-rocket', 'two-stage', 'hopper'];
/** A 10 s fall from about 1000 m; the last 5 s are timed, long after a craft that may sleep has. */
const STEPS = 600;
const FROM = 300;
const SPEED = Math.sqrt(2 * 9.81 * 1000);

interface Entry {
  name: string;
  label: string;
  status: 'ok';
  steps: number;
  from: number;
  limit: number;
  nodes: number;
  hash: string;
}

/** Steps a world through its lists, records it and reads the loads over the timed window. */
function record(name: string, label: string, setup: CommandBatch, steps: number, from: number, list?: (step: number) => Uint8Array): Entry {
  const world = new World(core);
  const rec = new Recorder(world);
  const res = rec.setup(setup);
  if (res.rejected !== 0) throw new Error(`${name}: setup rejected ${res.rejected} commands`);
  let [peak, jump, quiet, loaded, count] = [0, 0, 0, 0, 0];
  let before: number[] = [];
  for (let s = 0; s < steps; s++) {
    const bytes = list?.(s);
    rec.step(bytes && bytes.byteLength > 0 ? CommandBatch.fromBytes(bytes) : undefined);
    const now = [...world.sleep().ratio];
    if (s >= from) {
      now.forEach((r, i) => {
        const d = Math.abs(r - (before[i] ?? r));
        peak = Math.max(peak, r);
        jump = Math.max(jump, d);
        count++;
        // `SLEEP_LEVEL` and `QUIET_CHANGE` in core/src/sleep.rs.
        if (r >= 0.25) loaded++;
        else if (d <= 0.005) quiet++;
      });
    }
    before = now;
  }
  const asleep = [...world.sleep().asleep].filter((a) => a !== 0).length;
  const done = rec.finish();
  writeFileSync(join(dir!, `${name}.rcrd`), encodeRecording(done));
  const pct = (n: number): string => ((100 * n) / count).toFixed(1);
  console.log(`${name}: ${asleep} of ${before.length} segments asleep at the end; from step ${from}: peak load ${peak.toFixed(3)} of yield, largest change ${jump.toFixed(4)} a step, quiet ${pct(quiet)}% and over the sleep level ${pct(loaded)}% of segment steps`);
  const entry: Entry = { name, label, status: 'ok', steps, from, limit: steps, nodes: world.nodeCount, hash: done.finalHash.toString(16) };
  world.free();
  return entry;
}

if (mode === 'record') {
  mkdirSync(dir, { recursive: true });
  const index: Entry[] = [];
  for (const craft of CRAFT) {
    for (const where of ['flat', 'planet', 'coast'] as const) {
      const f = prepareDrop(fixture(craft), PAD, SPEED, undefined, { aero: false });
      if (where !== 'flat') f.setup.setPlanet({ centre: [0, -600_000, 0], radius: 600_000, g0: 9.81 });
      // Phase 40.1: the same planet coast with rest in flight.
      if (where === 'coast') f.setup.setSleeping('coast');
      index.push(record(`${craft}-${where}`, `${craft} coasting, ${where === 'flat' ? 'no planet' : where === 'planet' ? 'planet' : 'planet, rest in flight'}`, f.setup, STEPS, FROM));
    }
  }
  const none = new Uint8Array(0);
  for (const id of ['rocket-air', 'rocket-vacuum'] as const) {
    const sc = warpCostScene(id, { rocket: fixture('tall-rocket'), hopper: '', planeCircuit: none, parked: none });
    index.push(record(id, sc.label, CommandBatch.fromBytes(sc.setup), sc.steps, sc.from, (s) => sc.list(s)));
  }
  writeFileSync(join(dir, 'index.json'), JSON.stringify(index, null, 1));
} else {
  const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as Entry[];
  const recs = index.map((e) => decodeRecording(new Uint8Array(readFileSync(join(dir, `${e.name}.rcrd`)))));
  const ms: number[][] = index.map(() => []);
  const subs: number[] = index.map(() => 0);
  const runs = Number(runsArg);
  for (let r = 0; r <= runs; r++) {
    console.log(JSON.stringify({ type: 'progress', done: r, total: runs + 1, unit: 'steps', message: `steps: run ${r}` }));
    // Every other run goes backwards, so a drift in machine load does not favour one scene.
    for (const k of r % 2 ? [...index.keys()].reverse() : index.keys()) {
      const e = index[k]!;
      const lists = recs[k]!.lists;
      const world = new World(core);
      world.apply(CommandBatch.fromBytes(lists[0]!));
      let [t, sub] = [0, 0];
      for (let s = 0; s < e.steps; s++) {
        const l = lists[s + 1]!;
        if (l.byteLength > 0) world.apply(CommandBatch.fromBytes(l));
        const t0 = performance.now();
        const n = world.step();
        if (s >= e.from) {
          t += performance.now() - t0;
          sub += n;
        }
      }
      const hash = world.stateHash.toString(16);
      if (hash !== e.hash) throw new Error(`${e.name}: hash ${hash}, recorded ${e.hash}`);
      world.free();
      // Run 0 warms the compiler up.
      if (r > 0) ms[k]!.push(t / (e.steps - e.from));
      subs[k] = sub / (e.steps - e.from);
    }
  }
  index.forEach((e, k) => {
    const a = ms[k]!.sort((x, y) => x - y);
    const m = a[a.length >> 1]!;
    console.log(`wasm-node ${e.name}: median ${m.toFixed(3)} ms a step (min ${a[0]!.toFixed(3)}, max ${a[a.length - 1]!.toFixed(3)}), ${subs[k]!.toFixed(1)} substeps, ${Math.floor(12 / m)} steps in 12 ms`);
  });
}
