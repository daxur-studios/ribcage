// Plan 034. Compare the entire headless step with the same rocket and
// unpowered rover. The exposed run includes fracture and moving debris.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { PadYard } from '../src/pad-yard.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const hopper=readFileSync(new URL('../test/fixtures/hopper.craft.json',import.meta.url),'utf8');
const guards=['Bare','Thin','Aluminium','Steel'];
const modes=process.argv.includes('--strike')?['Sand',...guards]:['Off','Exposed','Sand','Slab'];
const cases=modes.map(mode=>({mode,steps:[],burn:[]}));
const passes=4;
let done=0;
for (let pass=0;pass<passes;pass++) {
  let hash;
  for (const row of pass%2 ? [...cases].reverse() : cases) {
    console.log(JSON.stringify({type:'progress',done:done++,total:passes*cases.length,unit:'steps',
      message:row.mode+' '+(pass?'pass '+pass:'warmup')}));
    const guard=guards.includes(row.mode)?row.mode:undefined;
    const surface=guard?'Sand':['Sand','Slab'].includes(row.mode)?row.mode:undefined;
    const h=new PadYard(core,hopper,'Exposed',surface,guard);
    h.enabled=row.mode!=='Off';
    try {
      while (h.tick<300) {
        const begin=performance.now();
        h.step();
        const elapsed=performance.now()-begin;
        if (pass) {
          row.steps.push(elapsed);
          if (h.jet.thrust>0) row.burn.push(elapsed);
        }
      }
      hash??=h.rocket.stateHash;
      assert.equal(h.rocket.stateHash,hash);
      if (guard) {
        assert.equal(h.site.strike.burning,guard==='Thin'||guard==='Bare');
        assert.equal(h.site.strike.strips.some(s=>s.open),guard==='Thin'||guard==='Aluminium');
        assert.ok(h.site.mass>0);
        continue;
      }
      assert.equal(h.lost,h.enabled?6:0);
      assert.ok(h.enabled?h.travel>2:h.travel<.001);
      if (surface) {
        assert.ok(Math.max(...h.site.temperatures)>295);
        assert.equal(h.site.mass>0,surface==='Sand');
      }
    } finally { h.free(); }
  }
}
function stats(values) {
  values.sort((a,b)=>a-b);
  const at=q=>Number(values[Math.floor(q*values.length)].toFixed(3));
  return {ticks:values.length,median:at(.5),p95:at(.95),p99:at(.99)};
}
for (const row of cases) console.log(row.mode,{wholeMs:stats(row.steps),activeMs:stats(row.burn)});
