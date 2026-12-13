// Purpose: Plan 030, phase 30.5: what surface loads cost a step in WebAssembly under Node, the
// scene of `core/examples/surface_cost.rs` through the package's TypeScript API: flat ground of the
// regolith preset (sand's compaction row) under the 32 m deform grid, 0, 1, 12 and 432 loads of
// 2 m a step (36 engines × 12 samples on 0.8 m rings, 1 kN down and 0.1 kN outward each). Each
// step's time includes building and applying its batch. WARM steps, then MEASURE steps timed;
// median of `runs` fresh worlds. The native example's hash must match (printed by both).
// Usage: node --experimental-strip-types scripts/surface-cost.mjs [runs]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch } = await src('commands.ts');
const { SAND, EROSION_PRESETS, setErosionRow } = await src('surface.ts');
const runs = Number(process.argv[2] ?? 5);
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const WARM = 60;
const MEASURE = 240;
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

function world() {
  const w = new World(core);
  const b = new CommandBatch();
  b.setTerrain(2, 2, -100, -100, 200, 0.8);
  b.setSurface(1, SAND.kp, SAND.cp, SAND.friction, SAND.bearing, SAND.maxDepth);
  b.surfaceCells(0, [1]);
  b.setDeformGrid(-16, -16);
  setErosionRow(b, 1, EROSION_PRESETS.regolith);
  if (w.apply(b).rejected !== 0) throw new Error('the scene was rejected');
  return w;
}

// The core's own sin/cos are not exported, so the ring's directions come from the native example's
// values only up to rounding: the hash is compared, not assumed.
function batch(count) {
  const b = new CommandBatch();
  let n = 0;
  for (let e = 0; e < 36; e++) {
    const cx = -12.5 + 5 * (e % 6);
    const cz = -12.5 + 5 * Math.floor(e / 6);
    for (let s = 0; s < 12; s++) {
      if (n === count) return b;
      const a = (2 * Math.PI * s) / 12;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      b.surfaceLoad({ x: cx + 0.8 * c, y: 0, z: cz + 0.8 * sn }, { x: 100 * c, y: -1000, z: 100 * sn }, 2);
      n++;
    }
  }
  return b;
}

function time(count) {
  const w = world();
  let ms = 0;
  let kg = 0;
  for (let k = 0; k < WARM + MEASURE; k++) {
    const t = performance.now();
    if (count > 0 && w.apply(batch(count)).rejected !== 0) throw new Error('a load was rejected');
    w.step();
    if (k >= WARM) ms += performance.now() - t;
    kg += w.erosion().reduce((s, r) => s + r.mass, 0);
  }
  const hash = w.stateHash;
  w.free();
  return { ms: ms / MEASURE, hash, kg };
}

time(432); // warm the engine up
const none = median(Array.from({ length: runs }, () => time(0).ms));
console.log(`30.5 wasm, median of ${runs}, ${MEASURE} steps after ${WARM}, 2 m footprints, regolith eroding`);
console.log(`  0 loads: ${none.toFixed(4)} ms a step`);
for (const count of [1, 12, 432]) {
  const all = Array.from({ length: runs }, () => time(count));
  const ms = median(all.map((r) => r.ms));
  const last = all[all.length - 1];
  if (all.some((r) => r.hash !== last.hash)) throw new Error(`${count} loads: two runs gave two hashes`);
  console.log(`  ${count} loads: ${ms.toFixed(4)} ms a step, ${(ms - none).toFixed(4)} ms for the loads; hash 0x${last.hash.toString(16).padStart(16, '0')}, ${last.kg.toFixed(1)} kg eroded`);
}
