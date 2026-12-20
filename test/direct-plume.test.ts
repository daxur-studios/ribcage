import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core, type EngineBurn } from '../src/core.ts';
import { DirectPlume, type Trace } from '../src/direct-plume.ts';
import { PlumeCrossing } from '../src/plume-crossing.ts';
import { Checkpoints } from './progress.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const close=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-7,a+' differs from '+b);

test('a moving triangle intercepts an oblique jet once, preserving force, moment and heat',()=>{
  const p=Float64Array.from([0,0,2, 4,0,2, 0,4,2, 0,0,1, 4,0,1, 0,4,1]);
  const jet=new DirectPlume(6,[
    {name:'behind',triangles:[[0,2,1]]},
    {name:'front',triangles:[[3,4,5]]},
  ]);
  const shape={radius:.12,spread:0,reach:4};
  const burn:EngineBurn={nozzle:[0,.5,0],exhaust:[30,0,40],fuelKg:.1};
  const cast=()=>jet.cast(p,burn,shape);
  assert.equal(cast(),1);
  assert.equal(jet.loads[0],0);
  close(jet.loads[1],50);
  // Centroid at (.75,.5,1). The three nodes carry 11/16, 3/16 and 2/16.
  for (const [i,w] of [11/16,3/16,2/16].entries()) {
    close(jet.force[9+i*3],30*w);
    close(jet.force[11+i*3],40*w);
    close(jet.heat.pending[3+i],150000*w);
  }
  // An expanding jet's far edge travels further. Compare its actual
  // centre of pressure with the moment delivered to the three nodes.
  shape.spread=.08;
  const spread=new DirectPlume(6,jet.parts),rays:Trace[]=[];
  assert.equal(spread.cast(p,burn,shape,rays),1);
  const meanX=rays.reduce((sum,r)=>sum+r.end[0],0)/rays.length;
  assert.ok(meanX>.75);
  close(4*spread.force[14],40*meanX);
  close(spread.heat.pending.reduce((a,b)=>a+b),150000);
  for (let i=9;i<18;i+=3) p[i]+=10;
  assert.equal(cast(),1);
  close(jet.loads[0],50);
  close(jet.loads[1],50);
  shape.reach=2;
  assert.equal(cast(),0);
  assert.equal(jet.cast(p,{nozzle:[0,0,0],exhaust:[0,0,-10],fuelKg:0},shape),0);
});

test('a driving rover crosses either jet or both, with and without debug rays',()=>{
  const cp=new Checkpoints(6,'crossings');
  function run(a:number,b:number,trace=false) {
    const h=new PlumeCrossing(core);
    let wheel=0,body=0,overlap=0;
    try {
      while (h.tick<240) {
        h.step(a,b,trace);
        const sum=h.loads.reduce((x,y)=>x+y,0);
        const [l,r]=h.intercepted;
        close(sum,4000*(a*l+b*r));
        for (const [i,t] of [a,b].entries()) {
          close(h.burns[i].fuelKg,t*1.6/60);
          if (!t) assert.equal(h.traces[i].length+h.intercepted[i],0);
          if (trace && t) close(h.traces[i].filter(ray=>ray.part>=0).length/h.traces[i].length,h.intercepted[i]);
        }
        if (h.loads[4]) wheel||=h.tick;
        if (h.loads[0]) body||=h.tick;
        if (l && r) overlap++;
        if (h.tick>215) assert.equal(sum,0);
      }
      cp.next(a+' / '+b);
      return {wheel,body,overlap,hash:h.vehicle.stateHash,z:h.z,peak:h.peak,impulses:[...h.impulses]};
    } finally {h.free()}
  }
  const off=run(0,0),left=run(1,0),right=run(0,1),half=run(.5,.5),both=run(1,1);
  assert.deepEqual(run(1,1,true),both);
  assert.ok(Math.abs(off.z)<.001 && off.peak===288 && !off.body && !off.wheel);
  assert.ok(left.wheel>0 && left.wheel<left.body && left.body<right.wheel);
  assert.ok(!left.overlap && !right.overlap && both.overlap>0);
  assert.ok(both.impulses.every(v=>v>0));
  assert.ok(half.z>.3 && half.z<1 && left.z>2 && right.z>3 && both.z>7);
  assert.ok(both.peak>500 && both.peak>half.peak);
});
