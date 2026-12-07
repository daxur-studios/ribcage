// Purpose: plan 026, phase 26.3: the debug view's cost per frame in WebAssembly under Node on the
// B3 recording (artifacts/timing-m8/b3.rcrd). Per step it times `view.update()` (the core write,
// reading it through the view and filling the line buffer; marking it for upload is a flag) with
// every core category on, and with mask 0, and reports the median over `--runs` of the mean per
// frame. The GPU upload itself is not measured here: it is the bytes printed (two f32 attributes).
// Usage: node --experimental-strip-types scripts/debug-cost-wasm.mjs [runs] [file]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core, DEBUG } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch } = await src('commands.ts');
const { decodeRecording } = await src('recording.ts');
const { createDebugView } = await src('debug-view.ts');
const { Scene } = await import('three');
const runs = Number(process.argv[2] ?? 5);
const file = process.argv[3] ?? join(root, 'artifacts', 'timing-m8', 'b3.rcrd');
const rec = decodeRecording(new Uint8Array(readFileSync(file)));
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
const progress = (done, total) => console.log(JSON.stringify({ type: 'progress', done, total, unit: 'runs', message: 'runs: debug-cost-wasm' }));

function run(mask) {
  const world = new World(core);
  const view = createDebugView(new Scene(), world);
  view.setMask(mask);
  world.apply(CommandBatch.fromBytes(rec.lists[0]));
  let step = 0;
  let upd = 0;
  let segs = 0;
  let sph = 0;
  for (let s = 0; s < rec.steps; s++) {
    const list = rec.lists[s + 1];
    if (list.length > 0) world.apply(CommandBatch.fromBytes(list));
    let t = performance.now();
    world.step();
    step += performance.now() - t;
    t = performance.now();
    view.update();
    upd += performance.now() - t;
    segs += view.segments;
    sph += view.sphereCount;
  }
  const out = { step: step / rec.steps, update: upd / rec.steps, segments: segs / rec.steps, spheres: sph / rec.steps, capacity: view.capacity };
  view.dispose();
  world.free();
  return out;
}

run(DEBUG.core); // warm-up
const off = [], on = [], none = [];
let segments = 0, spheres = 0, capacity = 0;
progress(0, runs);
for (let r = 0; r < runs; r++) {
  const a = run(0);
  none.push(a.step);
  off.push(a.update);
  const b = run(DEBUG.core);
  on.push(b.update);
  segments = b.segments;
  spheres = b.spheres;
  capacity = b.capacity;
  progress(r + 1, runs);
}
const f = (v) => v.map((x) => +x.toFixed(4));
console.log(`26.3 wasm (Node) B3, ${rec.steps} steps, median of ${runs}`);
console.log(`  step: ${median(none).toFixed(3)} ms`);
console.log(`  update() mask 0: ${median(off).toFixed(5)} ms (runs ${f(off)})`);
console.log(`  update() every core category: ${median(on).toFixed(4)} ms (runs ${f(on)}), ${segments.toFixed(0)} line segments a frame, buffer ${capacity} segments`);
console.log(`  spheres a frame: ${spheres.toFixed(0)} instanced (matrix and colour arrays ${(spheres * 19 * 4).toFixed(0)} bytes)`);
const bytes = segments * 2 * 3 * 4 * 2 + spheres * 19 * 4;
console.log(`  upload bytes a frame: ${bytes.toFixed(0)} (${(bytes / 1048576).toFixed(3)} MB: line positions and colours, sphere matrices and colours)`);
