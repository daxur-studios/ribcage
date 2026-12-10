// Purpose: Plan 013's E7 in WebAssembly (phase 13.7, done in Plan 025's 25.3). The core has no clock
// in WebAssembly, so the structural damping pass cannot time itself there; this replays a recording
// in WebAssembly under Node twice per round, as recorded and with every structural damping rate
// command dropped (the pass then never runs), alternating, and reports the median step time of each
// from step `from` on. The second run's motion differs a little (no damping), so the difference is
// an estimate, read beside the spread of the rounds.
// Usage: node --experimental-strip-types scripts/damp-cost-wasm.mjs [runs] [from] <file.rcrd>...
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch, COMMAND_BYTES, CMD_SET_STRUCT_DAMP } = await src('commands.ts');
const { decodeRecording } = await src('recording.ts');
const runs = Number(process.argv[2] ?? 5);
const from = Number(process.argv[3] ?? 70);
const files = process.argv.slice(4);
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

function strip(list) {
  const keep = [];
  const view = new DataView(list.buffer, list.byteOffset, list.byteLength);
  for (let o = 0; o < list.byteLength; o += COMMAND_BYTES) {
    if (view.getUint32(o, true) !== CMD_SET_STRUCT_DAMP) keep.push(list.subarray(o, o + COMMAND_BYTES));
  }
  const out = new Uint8Array(keep.length * COMMAND_BYTES);
  keep.forEach((r, i) => out.set(r, i * COMMAND_BYTES));
  return out;
}

function run(lists, steps) {
  const world = new World(core);
  world.apply(CommandBatch.fromBytes(lists[0]));
  let ms = 0;
  for (let s = 0; s < steps; s++) {
    const list = lists[s + 1];
    if (list.length > 0) world.apply(CommandBatch.fromBytes(list));
    const t = performance.now();
    world.step();
    if (s >= from) ms += performance.now() - t;
  }
  world.free();
  return ms / (steps - from);
}

let done = 0;
const total = files.length * runs;
for (const file of files) {
  const rec = decodeRecording(new Uint8Array(readFileSync(file)));
  const stripped = rec.lists.map(strip);
  const dropped = rec.lists.reduce((n, l, i) => n + (l.length - stripped[i].length) / COMMAND_BYTES, 0);
  run(rec.lists, Math.min(rec.steps, from + 20)); // warm-up
  const on = [], off = [];
  for (let r = 0; r < runs; r++) {
    console.log(JSON.stringify({ type: 'progress', done: done++, total, unit: 'runs', message: `runs: ${basename(file)}` }));
    on.push(run(rec.lists, rec.steps));
    off.push(run(stripped, rec.steps));
  }
  const a = median(on), b = median(off);
  const spread = (v) => (Math.max(...v) - Math.min(...v)) / median(v);
  console.log(`${basename(file)}: ${rec.steps} steps from ${from}, ${dropped} damping commands; with pass ${a.toFixed(3)} ms, without ${b.toFixed(3)} ms, difference ${(100 * (a - b) / a).toFixed(2)}% (spread ${(100 * spread(on)).toFixed(1)}% / ${(100 * spread(off)).toFixed(1)}%)`);
}
