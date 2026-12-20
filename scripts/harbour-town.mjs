// Plan 034.6. Run with release WebAssembly, without rendering. Each pair
// uses the same shelter, fixed contacts, three cars and moving debris.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { Harbour } from '../src/harbour-scene.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const cases=[0,.2,1];
const passes=3;
let done=0;
function stats(samples) {
  samples.sort((a,b)=>a-b);
  const at=q=>Number(samples[Math.min(samples.length-1,Math.floor(samples.length*q))].toFixed(3));
  return {median:at(.5),p95:at(.95),p99:at(.99),max:at(1)};
}

for (const strength of cases) {
  let reference;
  const series=['all','local'].map(mode=>({mode,loads:[],whole:[],rebuild:[]}));
  for (let pass=0;pass<passes;pass++) {
    for (const s of pass%2 ? [...series].reverse() : series) {
      console.log(JSON.stringify({type:'progress',done:done++,total:cases.length*passes*2,unit:'steps',
        message:`town ${strength*100}% ${s.mode} ${pass?'measured '+pass:'warmup'}`}));
      const h=new Harbour(core,'Tornado',strength,{town:true,alwaysSample:s.mode==='all'});
      try {
        const site=h.street, clock={loadsMs:0}, hashes=[], releases=[];
        const ids=new Map(h.bodies.map((p,i)=>[p,i]));
        let tested=0, peak=0;
        for (let i=0;i<720;i++) {
          const count=site.moving.length, start=performance.now();
          h.step(clock);
          const total=performance.now()-start;
          if (pass) {
            s.whole.push(total);
            s.loads.push(clock.loadsMs);
            if (site.moving.length!==count) s.rebuild.push(total);
          }
          tested+=site.tested;
          peak=Math.max(peak,site.tested);
          for (let k=count;k<site.moving.length;k++) releases.push([i,ids.get(site.moving[k])]);
          if (i%60===59) hashes.push(h.world.stateHash);
        }
        const outcome={roofs:h.lost,walls:site.wallsLost,travel:h.travel,wet:h.wet.size};
        const record={...outcome,hashes,releases};
        reference??=record;
        assert.deepEqual(record,reference);
        s.result={...outcome,tested,peak};
      } finally { h.world.free(); }
    }
  }
  for (const s of series) console.log(JSON.stringify({strength,mode:s.mode,...s.result,
    loadsMs:stats(s.loads),wholeMs:stats(s.whole),releaseStepMs:s.rebuild.length?stats(s.rebuild):null}));
}
