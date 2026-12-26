// Headless release WebAssembly, 2 stock rovers, 60 Hz. Compare step and install separately.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import assert from 'node:assert/strict';
import { Core } from '../src/core.ts';
import { centre, drive, tunnel } from '../web/terrain-drive.ts';
const cpu = () => cpus().reduce(([idle,total],{times})=>
  [idle+times.idle,total+Object.values(times).reduce((x,y)=>x+y,0)],[0,0]);
const start = cpu();
const core = await Core.load(new Uint8Array(readFileSync('target/wasm32-unknown-unknown/release/beam_core.wasm')));
const stats = values => {
  const a = values.slice().sort((a,b)=>a-b);
  return [0.5,0.95,1].map(f=> +a[Math.ceil(f*a.length)-1].toFixed(3));
};
const rows = {};
let done = 0;
for (const pass of [0,1,2]) {
  const cases = [0,1,4].flatMap(n=>[false,true].map(planet=>({planet,n})));
  for (const {planet,n} of pass===2 ? cases.reverse() : cases) {
    const mesh = n ? tunnel(planet,n) : null;
    const label = (planet?'planet':'flat')+'-'+(mesh ? mesh.indices.length/3 : 0);
    const {world,step} = drive(core,planet,mesh);
    const row = rows[label] ??= {build:[],swap:[],ticks:[],hashes:[]};
    try {
      if (mesh) {
        for (let i=0; i<10; i++) {
          const t = performance.now();
          const ticket = world.prepareTerrainMesh(mesh);
          const built = performance.now();
          world.activateTerrainMesh(ticket);
          const end = performance.now();
          if (pass) { row.build.push(built-t); row.swap.push(end-built); }
        }
      }
      let under = 0;
      for (let tick=0; tick<570; tick++) {
        const t = performance.now();
        step(tick);
        const dt = performance.now()-t;
        if (tick>=150 && tick<510 && pass) row.ticks.push(dt);
        if (tick%10===0) {
          const p = world.positions(), [x,y] = centre(p);
          assert.ok(Math.abs(centre(p,1)[1]-(mesh?5.45:0.45))<0.02);
          if (Math.abs(x)<3) {
            under++;
            assert.ok(Math.abs(y-(mesh?-0.35:0.45))<0.08);
          }
        }
      }
      assert.ok(under>2 && centre(world.positions())[0]>22);
      row.hashes.push(world.stateHash.toString(16));
      assert.equal(row.hashes[0],row.hashes.at(-1));
      row.saveBytes = core.saveWorld(world.host).length;
    } finally { world.free(); }
    console.log(JSON.stringify({type:'progress',done:++done,total:18,unit:'drives',message:label}));
  }
}
const end = cpu();
const cpuBusy = +(100*(1-(end[0]-start[0])/(end[1]-start[1]))).toFixed(1);
mkdirSync('artifacts/terrain',{recursive:true});
writeFileSync('artifacts/terrain/drive.json',JSON.stringify({cpuBusy,rows}));
console.log('CPU busy %',cpuBusy,'median / p95 / max ms');
for (const [label,r] of Object.entries(rows)) {
  console.log(label,'step',stats(r.ticks),'build',r.build.length?stats(r.build):'-','swap',r.swap.length?stats(r.swap):'-','save',r.saveBytes,r.hashes[0]);
}
