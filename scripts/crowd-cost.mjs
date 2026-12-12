// Purpose: the cost per step of the 50-character crowd of plan 028, phase 28.7, in WebAssembly on one
// thread: all walking, and all parked. Median of 5 runs. Needs `pnpm build:wasm`.
// Usage: daxur queue run --exclusive --label "ribcage crowd cost" -- node --experimental-strip-types scripts/crowd-cost.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core, EVENT_CHARACTER_FELL, EVENT_PARK } = await src('core.ts');
const { crowdScene } = await src('crowd-scenes.ts');
const { CommandBatch } = await src('commands.ts');
const { World } = await src('world.ts');

const RUNS = 5;
const COUNT = 50;
const SETTLE = 240;
const TIMED = 300;

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const parked = [];
const moving = [];
let fell = 0;
for (let r = 0; r < RUNS; r++) {
  console.log(JSON.stringify({ type: 'progress', done: r, total: RUNS, unit: 'runs', message: 'crowd cost' }));
  const w = new World(core);
  const step = (n) => {
    let parks = 0;
    const from = performance.now();
    for (let s = 0; s < n; s++) {
      w.step();
      for (const e of w.events()) {
        if (e.kind === EVENT_PARK) parks++;
        if (e.kind === EVENT_CHARACTER_FELL) fell++;
      }
    }
    return { ms: (performance.now() - from) / n, parks };
  };
  const setup = new CommandBatch();
  crowdScene(setup, COUNT);
  if (w.apply(setup).rejected !== 0) throw new Error('setup refused');
  const settled = step(SETTLE);
  if (settled.parks !== COUNT) throw new Error(`${settled.parks} of ${COUNT} parked`);
  parked.push(step(TIMED).ms);
  const walk = new CommandBatch();
  for (let c = 0; c < COUNT; c++) walk.setCharacterMove(c, 0, 0, 1, 1.2);
  w.apply(walk);
  step(120);
  moving.push(step(TIMED).ms);
  w.free();
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const show = (name, a) => console.log(`${name}: median ${median(a).toFixed(3)} ms/step (${a.map((x) => x.toFixed(3)).join(', ')})`);
show(`${COUNT} walking`, moving);
show(`${COUNT} parked`, parked);
console.log(`parked over walking: ${(median(parked) / median(moving)).toFixed(3)}; fell ${fell}`);
