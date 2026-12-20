// Plan 034. Both worlds, no drawing. Run through the exclusive queue.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { PlumeCrossing } from '../src/plume-crossing.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const cases=[[0,0],[1,0],[1,1]].map(([a,b])=>({a,b,all:[],contact:[],hash:null}));
let done=0;
for (let pass=0;pass<4;pass++) for (const row of pass%2?[...cases].reverse():cases) {
  const {a,b}=row;
  console.log(JSON.stringify({type:'progress',done:done++,total:12,unit:'runs',message:'Engines '+(a+b)+' pass '+pass}));
  const s=new PlumeCrossing(core);
  try {
    while (s.tick<240) {
      const start=performance.now();
      s.step(a,b);
      const ms=performance.now()-start;
      if (pass) {
        row.all.push(ms);
        if (s.intercepted.some(Boolean)) row.contact.push(ms);
      }
    }
    row.hash??=s.vehicle.stateHash;
    assert.equal(s.vehicle.stateHash,row.hash);
  } finally { s.free(); }
}
function stats(samples) {
  samples.sort((a,b)=>a-b);
  const at=q=>Number(samples[Math.floor(samples.length*q)].toFixed(3));
  return samples.length?{ticks:samples.length,median:at(.5),p95:at(.95)}:null;
}
for (const r of cases) console.log(r.a+r.b,{wholeMs:stats(r.all),inJetMs:stats(r.contact)});
