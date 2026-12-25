// Purpose: where a breaking colony's water and soil go, and what each step costs, in WebAssembly on one thread.
// Run: node --experimental-strip-types scripts/spill-cost.ts <orbit|moon> [spin in g, or down speed] [seconds] [water, m]
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { DT, ONE_G_SPIN } from '../src/colony-crash.ts';
import { ColonySpill, type Place } from '../src/colony-spill.ts';

const place = (process.argv[2] ?? 'orbit') as Place;
const [hard = place === 'orbit' ? 8 : 400, seconds = 90, water = 20] = process.argv.slice(3).map(Number);
const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const s = new ColonySpill(core, { place, water, spin: ONE_G_SPIN });
const total = (t: ReturnType<() => ColonySpill['waterTally']>): number => t.aboard + t.flying + t.ground + t.vapour + t.gone;
const water0 = total(s.waterTally), soil0 = total(s.soilTally), cost: number[] = [], start = performance.now();
console.log(`${place}: water ${water0.toExponential(2)} kg, soil ${soil0.toExponential(2)} kg, everything ${s.crash.totalMass.toExponential(2)} kg`);
if (place === 'moon') s.crash.drop(hard, 150); else s.crash.target = ONE_G_SPIN * Math.sqrt(hard);
for (let i = 1; i <= seconds / DT; i++) {
  const t = performance.now();
  s.step();
  cost.push(performance.now() - t);
  if (i % Math.round(10 / DT)) continue;
  const c = cost.splice(0).sort((a, b) => a - b), w = s.waterTally, d = s.soilTally, pc = (v: number, of: number): string => (100 * v / of).toFixed(1).padStart(5);
  const m = s.momentum.map(v => (v / s.crash.totalMass).toFixed(2)).join(',');
  console.log(`${(i * DT).toFixed(0).padStart(4)}s ms ${c[c.length >> 1]!.toFixed(1)}/${c[Math.floor(c.length * 0.95)]!.toFixed(1)}/${c.at(-1)!.toFixed(1)} load ${s.crash.load.toFixed(2)} broken ${s.crash.brokenCount} settled ${s.crash.settledCount} holes ${s.openCount} lumps ${s.flying} air ${pc(s.air, 1.2356e12)}%`
    + ` | water% in ${pc(w.aboard, water0)} fly ${pc(w.flying, water0)} ground ${pc(w.ground, water0)} vap ${pc(w.vapour, water0)} gone ${pc(w.gone, water0)} err ${(total(w) / water0 - 1).toExponential(0)}`
    + ` | soil in ${pc(d.aboard, soil0)} fly ${pc(d.flying, soil0)} ground ${pc(d.ground, soil0)} err ${(total(d) / soil0 - 1).toExponential(0)} | v ${m} deepest ${s.pool.reduce((a, h) => Math.max(a, h), 0).toFixed(0)} m`);
  if (performance.now() - start > 50_000) { console.log('stopped at 50 s of work'); break; }
}
s.dispose();
