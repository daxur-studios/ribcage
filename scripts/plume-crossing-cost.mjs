// Plan 034. Whole trials without drawing. Run through the exclusive
// queue. Add --deflector for the shield, --sand for erosion and failure.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { PlumeCrossing } from '../src/plume-crossing.ts';
import { Deflector, sweep } from '../src/plume-deflector.ts';
import { PlumeDuct } from '../src/plume-duct.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
function trial(id) {
  if (process.argv.includes('--duct')) {
    const s=new PlumeDuct(core,id);
    return {
      step() { s.step(); return s.loaded>0; },
      hash:()=>[s.stand.stateHash,s.rig.stateHash],
      free:()=>s.free(),
    };
  }
  if (typeof id==='string') {
    const sand=process.argv.includes('--sand');
    const s=new Deflector(core,id==='off'?'open':id==='thin'?'right':id,
      {sand,thin:id==='thin' || (sand && id==='sweep')});
    return {
      step() {
        if (id==='sweep') s.offset=sweep(s.tick);
        s.step(id==='off'?0:1);
        return s.intercepted;
      },
      hash:()=>[s.shield.stateHash,s.deck.world.stateHash],
      free:()=>s.free(),
    };
  }
  const s=new PlumeCrossing(core);
  return {
    step() {
      s.step(id>0?1:0,id>1?1:0);
      return s.intercepted.some(Boolean);
    },
    hash:()=>[s.vehicle.stateHash],
    free:()=>s.free(),
  };
}
const ids=process.argv.includes('--duct')?['single','full','gap']:
  process.argv.includes('--sand')?['off','open','sweep','right','thin']:
  process.argv.includes('--deflector')?['off','open','sweep','right']:[0,1,2];
const cases=ids.map(id=>({id,all:[],contact:[],hash:null}));
let done=0;
for (let pass=0;pass<4;pass++) for (const row of pass%2?[...cases].reverse():cases) {
  const {id}=row;
  console.log(JSON.stringify({type:'progress',done:done++,total:4*cases.length,unit:'runs',message:'Case '+id+' pass '+pass}));
  const s=trial(id);
  try {
    for (let i=0;i<240;i++) {
      const start=performance.now();
      const hit=s.step();
      const ms=performance.now()-start;
      if (pass) {
        row.all.push(ms);
        if (hit) row.contact.push(ms);
      }
    }
    row.hash??=s.hash();
    assert.deepEqual(s.hash(),row.hash);
  } finally { s.free(); }
}
function stats(samples) {
  samples.sort((a,b)=>a-b);
  const at=q=>Number(samples[Math.floor(samples.length*q)].toFixed(3));
  return samples.length?{ticks:samples.length,median:at(.5),p95:at(.95)}:null;
}
for (const r of cases) console.log(r.id,{wholeMs:stats(r.all),inJetMs:stats(r.contact)});
