// Plan 034, 34.7: what an anchor line costs a step. Run alone on the machine:
//   ae queue run --exclusive --label "ribcage sky base cost" -- node scripts/sky-base-check.mjs
// Alternates the cases so that a slow spell falls on all of them. About half a minute.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Core } from '../dist/src/core.js';
import { SkyBase } from '../dist/src/sky-base.js';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const cases = [['no line', { mode: 'drift' }], ['8 lengths', { segments: 4 }], ['16 lengths', { segments: 8 }], ['32 lengths', { segments: 16 }], ['line let go', { segments: 8 }]]
  .map(([name, options]) => {
    const base = new SkyBase(core, { mode: 'anchor', windMps: 8, ...options });
    for (let i = 0; i < 900; i++) base.step();
    if (name === 'line let go') {
      base.setMode('hold');
      for (let i = 0; i < 900; i++) base.step();
    }
    return { name, base, ms: [] };
  });
for (let round = 0; round < 12; round++) for (const c of cases) {
  for (let i = 0; i < 150; i++) {
    const t = performance.now();
    c.base.step();
    // The first round warms up.
    if (round) c.ms.push(performance.now() - t);
  }
}
for (const { name, base, ms } of cases) {
  ms.sort((a, b) => a - b);
  const at = (q) => ms[Math.floor(ms.length * q)].toFixed(3);
  console.log(`${name.padEnd(12)} whole step p50 ${at(0.5)} ms, p95 ${at(0.95)} ms`);
  base.free();
}
