// Purpose: step cost and crash progress of the coarse colony (src/colony-crash.ts), in WebAssembly on one thread.
// Run: node --experimental-strip-types scripts/colony-cost.ts [down] [forward] [spin in g] [seconds]
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { ColonyCrash, DT, ONE_G_SPIN } from '../src/colony-crash.ts';

const [down = 400, forward = 150, g = 1, seconds = 60] = process.argv.slice(2).map(Number);
const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const c = new ColonyCrash(core, { spin: ONE_G_SPIN * Math.sqrt(g) });
console.log(`one step covers ${(DT * 1000).toFixed(0)} ms; ${c.hull.mass.length} joints, ${c.hull.beams.length} beams, ${c.totalMass.toExponential(2)} kg`);
const cost: number[] = [];
const run = (steps: number): void => { for (let i = 0; i < steps; i++) { const t = performance.now(); c.step(); cost.push(performance.now() - t); } };
const say = (label: string): void => {
  const s = cost.splice(0).sort((a, b) => a - b), ys: number[] = [];
  for (let n = 1; n < c.pos.length; n += 3) ys.push(c.pos[n]!);
  ys.sort((a, b) => a - b);
  console.log(`${label.padEnd(10)} median ${s[s.length >> 1]!.toFixed(2)} ms, p95 ${s[Math.floor(s.length * 0.95)]!.toFixed(2)}, worst ${s.at(-1)!.toFixed(2)} | spin ${(c.spin / ONE_G_SPIN).toFixed(3)} load ${c.load.toFixed(2)} broken ${c.brokenCount} | low ${ys[0]!.toFixed(0)} mid ${ys[ys.length >> 1]!.toFixed(0)} top ${ys.at(-1)!.toFixed(0)} m`);
};
for (let i = 0; i < 4; i++) { run(5 / DT); say(`space ${(i + 1) * 5}s`); }
c.drop(down, forward);
for (let t = 5; t <= seconds; t += 5) { run(5 / DT); say(`fall ${t}s`); }
if (c.impact) console.log(`impact at ${c.impact.speed.toFixed(0)} m/s, ${(c.impact.energy / 4.184e15).toFixed(0)} Mt`);
c.dispose();
