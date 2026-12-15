/** Headless, fixed-step town probe. Run on the exclusive queue after building wasm.
 * Times include the support and world updates, exclude render, loading and template creation. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { FractureCity } from '../src/fracture.ts';
import { town } from '../src/structures.ts';

const core = await Core.load(new Uint8Array(readFileSync(
  new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const city = new FractureCity(core, town());
function idle() {
  const start = performance.now();
  for (let t = 0; t < 10000; t++) city.step();
  return (performance.now() - start) / 10000;
}

function run(count: number, kind: 'hall' | 'stone' = 'hall') {
  const times: number[] = [];
  let peak = 0, releaseMs = 0;
  const ids = city.sites.flatMap((s,i) => s.model.kind === kind ? [i] : []).slice(0,count);
  for (const i of ids) city.start(i, kind === 'hall' ? 'fire' : 'rock');
  for (let t = 0; t < 650 && city.active.size; t++) {
    const start = performance.now();
    city.step();
    const ms = performance.now() - start;
    let pieces = 0;
    for (const id of city.active) pieces += city.damaged.get(id)!.movingPieces;
    if (pieces && !peak) releaseMs = ms;
    if (pieces) times.push(ms);
    peak = Math.max(peak, pieces);
  }
  assert.equal(city.active.size, 0);
  assert.ok(peak > 0);
  times.sort((a,b) => a - b);
  const result = {
    sites: city.sites.length, kind, count, peakPieces: peak, movingSteps: times.length,
    releaseMs, medianMs: times[Math.floor(times.length*.5)], p95Ms: times[Math.floor(times.length*.95)],
    worstMs: times.at(-1), retiredMs: idle(),
  };
  for (const i of ids) city.reset(i);
  return result;
}

run(1); // Warm WebAssembly and JS before measuring.
run(1,'stone');
console.log(JSON.stringify({idleMs: idle()}));
for (const count of [1,4]) {
  console.log(JSON.stringify(run(count)));
  console.log(JSON.stringify(run(count,'stone')));
}
