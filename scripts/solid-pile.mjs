// Plan 031, phase 31.3: `core/examples/solid_pile.rs` in WebAssembly, on one thread: the same 200
// boxes, windows and final hash.
//
// Usage: node scripts/solid-pile.mjs [--boxes N] [--runs R] [--sleep]   (build the wasm first)

import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { World } from '../src/world.ts';

const argv = process.argv.slice(2);
const arg = (name, fallback) => (argv.includes(name) ? Number(argv[argv.indexOf(name) + 1]) : fallback);
const [boxes, runs, sleep] = [arg('--boxes', 200), arg('--runs', 3), argv.includes('--sleep')];
const STEPS = 600;
const WINDOWS = [[1, 60, 'fall'], [61, 240, 'landing'], [481, 600, 'rest']];
const wasm = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(wasm)));

let best, hash;
for (let r = 0; r < runs; r++) {
  console.log(JSON.stringify({ type: 'progress', done: r, total: runs, unit: 'steps', message: 'steps: runs' }));
  const w = new World(core);
  const b = new CommandBatch();
  b.setTerrain(2, 2, -200, -200, 400, 0.5);
  if (sleep) b.setSleeping('park');
  for (let k = 0; k < boxes; k++) {
    const layer = Math.floor(k / 25), cell = k % 25, shift = layer % 2 === 1 ? 0.3 : 0;
    const at = [(cell % 5) * 1.6 - 3.2 + shift + 0.5, 0.05 + layer * 1.5 + 0.5, Math.floor(cell / 5) * 1.6 - 3.2 + shift + 0.5];
    b.addSolid([{ kind: 'box', half: [0.5, 0.5, 0.5], at, mass: 200 }]);
  }
  if (w.apply(b).rejected) throw new Error('a command was refused');
  const ms = [0];
  for (let s = 1; s <= STEPS; s++) {
    const t = performance.now();
    w.step();
    ms.push(performance.now() - t);
  }
  const window = WINDOWS.map(([a, z]) => ms.slice(a, z + 1).reduce((x, y) => x + y) / (z - a + 1));
  const sum = window.reduce((x, y) => x + y);
  if (!best || sum < best.sum) best = { sum, window, worst: Math.max(...ms) };
  hash = w.stateHash;
  w.free();
}
console.log(`boxes ${boxes}, sleeping ${sleep}, WebAssembly: ${WINDOWS.map(([, , n], i) => `${n} ${best.window[i].toFixed(2)} ms`).join(', ')} per step, worst step ${best.worst.toFixed(2)} ms; hash ${hash.toString(16).padStart(16, '0')}`);
