// Purpose: Plan 040, phase 40.2 follow-up: 5x5 2D grid of (dx, dz) offsets around (0.3, 0.2) for
// the mid-air raft-vs-hopper collision, comparing awake (`park`), old resting (OLD_WASM), and
// current opt-in air resting (`air`).
// Value: distinguishes systematic breakage shifts from single-offset sensitivity.
// Usage:
//   node --experimental-strip-types scripts/air-rest-hit-grid.ts
//   OLD_WASM=artifacts/rest-in-air/baseline-n4.wasm node --experimental-strip-types scripts/air-rest-hit-grid.ts
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { append, compiled, counts, joinBytes } from '../src/collision-scenes.ts';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_SLEEP, EVENT_WAKE, EVENT_YIELD } from '../src/core.ts';
import { PAD, placeCraft, prepareDrop } from '../src/landing.ts';
import { World } from '../src/world.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const text = (name: string): string => readFileSync(join(root, 'test', 'fixtures', `${name}.craft.json`), 'utf8');

const curWasmPath = process.env.CORE_WASM ?? join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm');
const oldWasmPath = process.env.OLD_WASM ?? '';

const curCore = await Core.load(new Uint8Array(readFileSync(curWasmPath)));
const oldCore = oldWasmPath ? await Core.load(new Uint8Array(readFileSync(oldWasmPath))) : null;

const dxs = [-0.1, 0.1, 0.3, 0.5, 0.7];
const dzs = [-0.2, 0.0, 0.2, 0.4, 0.6];

const hopperText = text('hopper');
const raftText = text('raft');

interface CellOut {
  dx: number;
  dz: number;
  broken: number;
  yielded: number;
  rested: number;
  substeps: number;
  worstWakes: number;
}

const worst = (list: number[][]): number =>
  Math.max(0, ...list.filter(Boolean).map((at) => Math.max(...at.map((from) => at.filter((x) => x >= from && x < from + 600).length))));

function runCell(core: Core, dx: number, dz: number, mode: 'park' | 'coast' | 'air'): CellOut {
  const f = prepareDrop(hopperText, PAD, 200, undefined, { collide: true });
  const y = f.loaded.file.place.y;
  const records: Uint8Array[] = [];
  const n = counts();
  append(records, f.setup.bytes, n, 'hopper');
  append(records, compiled(placeCraft(raftText, { x: dx, y: y + 60, z: dz, yaw: 1 })), n, 'raft');
  const setup = CommandBatch.fromBytes(joinBytes(records));
  setup.setSleeping(mode);

  const world = new World(core);
  const applied = world.apply(setup);
  if (applied.rejected > 0) throw new Error(`setup rejected: ${applied.rejected}`);

  const broken = new Set<number>();
  const yielded = new Set<number>();
  const wake: number[][] = [];
  let rested = 0;
  let substeps = 0;
  const steps = 900;

  for (let s = 0; s < steps; s++) {
    const asleep = world.sleep().asleep.some((x) => x !== 0);
    if (asleep) rested++;
    substeps += world.step();
    for (const e of world.events()) {
      if (e.kind === EVENT_BREAK) broken.add(e.index);
      if (e.kind === EVENT_YIELD) yielded.add(e.index);
      if (e.kind === EVENT_WAKE) (wake[e.index] ??= []).push(s);
    }
  }
  world.free();
  return { dx, dz, broken: broken.size, yielded: yielded.size, rested: rested / steps, substeps: substeps / steps, worstWakes: worst(wake) };
}

function stats(vals: number[]): string {
  const sorted = [...vals].sort((a, b) => a - b);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const med = sorted.length % 2 === 1 ? sorted[sorted.length >> 1]! : 0.5 * (sorted[(sorted.length >> 1) - 1]! + sorted[sorted.length >> 1]!);
  const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) * (v - mean), 0) / vals.length);
  return `mean=${mean.toFixed(2)} med=${med.toFixed(1)} sd=${sd.toFixed(2)} range=${sorted[0]}..${sorted[sorted.length - 1]}`;
}

const total = dxs.length * dzs.length;
const awake: CellOut[] = [];
const oldRest: CellOut[] = [];
const curRest: CellOut[] = [];

let done = 0;
for (const dx of dxs) {
  for (const dz of dzs) {
    console.log(JSON.stringify({ type: 'progress', done, total, unit: 'steps', message: `steps: dx=${dx.toFixed(1)} dz=${dz.toFixed(1)}` }));
    awake.push(runCell(curCore, dx, dz, 'park'));
    if (oldCore) oldRest.push(runCell(oldCore, dx, dz, 'coast'));
    curRest.push(runCell(curCore, dx, dz, 'air'));
    done++;
  }
}
console.log(JSON.stringify({ type: 'progress', done: total, total, unit: 'steps', message: 'steps: done' }));

console.log('\nPer-cell broken (yielded):');
for (let i = 0; i < total; i++) {
  const a = awake[i]!;
  const c = curRest[i]!;
  const o = oldRest[i];
  const oldStr = o ? ` | old-n4 ${String(o.broken).padStart(2)}(${String(o.yielded).padStart(3)}) sub=${o.substeps.toFixed(1)} z=${(100 * o.rested).toFixed(0)}% w=${o.worstWakes}` : '';
  console.log(
    `  (${a.dx.toFixed(1).padStart(4)}, ${a.dz.toFixed(1).padStart(4)}): awake ${String(a.broken).padStart(2)}(${String(a.yielded).padStart(3)}) sub=${a.substeps.toFixed(1)}${oldStr} | cur ${String(c.broken).padStart(2)}(${String(c.yielded).padStart(3)}) sub=${c.substeps.toFixed(1)} z=${(100 * c.rested).toFixed(0)}% w=${c.worstWakes}`
  );
}

console.log('\nSummary (25 cells):');
const hitCount = awake.filter((x) => x.broken > 0 || x.yielded > 0).length;
console.log(`  hits (awake broken>0 or yielded>0): ${hitCount}/${total}`);
console.log(`  awake broken:   ${stats(awake.map((x) => x.broken))}`);
console.log(`  awake yielded:  ${stats(awake.map((x) => x.yielded))}`);
if (oldCore) {
  console.log(`  old-n4 broken:  ${stats(oldRest.map((x) => x.broken))} | diff vs awake: ${stats(oldRest.map((x, i) => x.broken - awake[i]!.broken))}`);
  console.log(`  old-n4 yielded: ${stats(oldRest.map((x) => x.yielded))} | diff vs awake: ${stats(oldRest.map((x, i) => x.yielded - awake[i]!.yielded))}`);
}
console.log(`  cur broken:     ${stats(curRest.map((x) => x.broken))} | diff vs awake: ${stats(curRest.map((x, i) => x.broken - awake[i]!.broken))}`);
console.log(`  cur yielded:    ${stats(curRest.map((x) => x.yielded))} | diff vs awake: ${stats(curRest.map((x, i) => x.yielded - awake[i]!.yielded))}`);
console.log(`  cur max worstWakes: ${Math.max(...curRest.map((x) => x.worstWakes))} (awake: ${Math.max(...awake.map((x) => x.worstWakes))})`);
