// Purpose: plan 015, phases 15.0 and 15.1: replay scale recordings (scripts/scale-recordings.mjs)
// in WebAssembly under Node on one thread, `--runs` times each, and print one JSON line per file:
// the mean milliseconds per step over the timed window (`index.json`'s from..limit), median and
// fastest of the runs, and whether the final hash equals the recording's (the native hash).
// Usage: node --experimental-strip-types scripts/scale-wasm.mjs <dir> <name,name,...|all> [runs]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch } = await src('commands.ts');
const { decodeRecording } = await src('recording.ts');
const dir = process.argv[2];
const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')).filter((e) => e.status === 'ok');
const wanted = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3].split(',') : index.map((e) => e.name);
const runs = Number(process.argv[4] ?? 5);
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));

for (const name of wanted) {
  const e = index.find((x) => x.name === name);
  if (!e) continue;
  const rec = decodeRecording(new Uint8Array(readFileSync(join(dir, `${name}.rcrd`))));
  const means = [];
  let equal = true;
  let hash = 0n;
  for (let r = 0; r < runs; r++) {
    const world = new World(core);
    world.apply(CommandBatch.fromBytes(rec.lists[0]));
    let ms = 0;
    let n = 0;
    for (let s = 0; s < rec.steps; s++) {
      const list = rec.lists[s + 1];
      if (list.length > 0) world.apply(CommandBatch.fromBytes(list));
      const t = performance.now();
      world.step();
      if (s >= e.from && s < e.limit) {
        ms += performance.now() - t;
        n++;
      }
    }
    hash = world.stateHash;
    equal = equal && hash === rec.finalHash;
    means.push(ms / Math.max(n, 1));
    world.free();
  }
  means.sort((a, b) => a - b);
  console.log(JSON.stringify({ name, target: 'wasm', threads: 1, nodes: e.nodes, beams: e.beams, median_ms: +means[Math.floor(means.length / 2)].toFixed(4), fastest_ms: +means[0].toFixed(4), runs_ms: means.map((v) => +v.toFixed(4)), hash_equal: equal, hash: hash.toString(16) }));
}
