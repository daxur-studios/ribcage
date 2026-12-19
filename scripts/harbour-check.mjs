// Time whole fixed steps, including host reads and loads, without rendering.
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { Harbour } from '../src/harbour-scene.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const cases=[['Tornado',true],['Storm',true],['Tornado'],['Storm'],['Sailboat'],['Airship']];
for (const [index,[mode,fracture]] of cases.entries()) {
  console.log(JSON.stringify({type:'progress',done:index,total:cases.length,unit:'steps',
    message:mode+(fracture?' with breakable walls':'')}));
  const samples = [];
  for (let pass=0;pass<3;pass++) {
    const h = new Harbour(core,mode,1,fracture);
    try {
      for (let j=0;j<720;j++) {
        const before=performance.now();
        h.step();
        if (pass) samples.push(performance.now()-before);
      }
      if (pass===2) {
        samples.sort((a,b)=>a-b);
        const ms=q=>samples[Math.floor(samples.length*q)].toFixed(3);
        console.log(mode,'p50',ms(.5),'p95',ms(.95),'ms',h.town?
          {lost:h.lost,travel:h.travel,walls:h.street?.wallsLost,wet:h.wet.size}:h.centreOf(h.bodies[0]));
      }
    } finally { h.world.free(); }
  }
}
