// ER 034. One occupied cabin per tick, including Wasm and host copies.
// Run in an exclusive slot. Leave setup, hashing and rendering outside.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { Core } from '../src/core.ts';
import { Decompression, initial } from '../web/decompression-sim.ts';
import { HZ } from '../web/pressure-sim.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const trials = [
  ['equal', {outside:100_000}], ['hatch', {}], ['window', {opening:'window'}], ['restraint', {strapped:true}],
].map(([name,options]) => ({name, options, times:[], end:null}));

function load() {
  let total = 0, idle = 0;
  for (const {times} of cpus()) {
    idle += times.idle;
    total += Object.values(times).reduce((a,b) => a+b,0);
  }
  return {total,idle};
}

function pass(t,measure) {
  const s = new Decompression(core,{...initial,...t.options});
  try {
    for (let tick=0; tick<HZ; tick++) {
      const start = performance.now();
      s.tick();
      const ms = performance.now()-start;
      if (measure) t.times.push(ms);
    }
    const end = [s.world.stateHash, s.gas.kg, s.impulse, s.clearAt, s.contactAt];
    if (t.end) assert.deepEqual(end,t.end);
    t.end = end;
  } finally {
    s.world.free();
  }
}

for (const t of trials) pass(t,false);
const before = load();
const runs = 20;
for (let run=0; run<runs; run++) {
  if (run%4 === 0) console.log(JSON.stringify({type:'progress',done:run,total:runs,unit:'passes',message:'Occupied cabin comparison'}));
  for (let i=0; i<trials.length; i++) pass(trials[(i+run)%trials.length],true);
}
const after = load();
console.log(process.version, 'system CPU %', (100*(1-(after.idle-before.idle)/(after.total-before.total))).toFixed(1));
console.table(trials.map(({name,times}) => {
  times.sort((a,b)=>a-b);
  const n = times.length, q = p => times[Math.ceil(p*n)-1].toFixed(4);
  return {name,n,mean_ms:(times.reduce((a,b)=>a+b,0)/n).toFixed(4),p95_ms:q(.95),p99_ms:q(.99),peak_ms:q(1)};
}));
