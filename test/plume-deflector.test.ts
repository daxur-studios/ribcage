import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, type EngineBurn } from '../src/core.ts';
import { DirectPlume, type Trace } from '../src/direct-plume.ts';
import { Deflector, HardPad, duration, power, sweep, type Setting } from '../src/plume-deflector.ts';
import { groundHit } from '../src/plume-ground.ts';
import { flatTerrain, heightAt } from '../src/terrain.ts';
import { Checkpoints } from './progress.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const close=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-7,a+' differs from '+b);
const burn:EngineBurn={nozzle:[0,3,0],exhaust:[0,-100,0],fuelKg:.01};
const shape={radius:.1,spread:0,reach:6};

test('a ray hits the first crater wall, including diagonal edges and limited reach',()=>{
  const t=flatTerrain(3,3,0,0,1);
  t.heights.fill(-1);
  t.heights[4]=0;
  close(groundHit(t,1,[1.5,2,.5],[0,-1,0],4),3);
  close(groundHit(t,1,[1,2,.5],[0,-1,0],4),2.5);
  // Only the diagonal (x=z) ridge touches this horizontal ray.
  close(groundHit(t,1,[0,-.5,1],[1,0,-1],1),.5);
  assert.equal(groundHit(t,1,[0,-.5,1],[1,0,-1],.49),Infinity);
  assert.equal(groundHit(t,1,[0,1,1],[0,1,0],4),Infinity);
  close(groundHit(t,1,[2,-.25,1],[-1,0,0],2),.75);
});

test('sand tracks both exhaust paths and a melted diagonal opens both faces on the following tick',()=>{
  const cp=new Checkpoints(7,'sand runs');
  function run(mode:Setting,thin:boolean,throttle:number,trace=false) {
    const s=new Deflector(core,mode,{sand:true,thin});
    const bed=s.bed!;
    let deepestHit=0;
    try {
      while (s.tick<duration) {
        const previous=bed.patch.heights;
        if (mode==='sweep') s.offset=sweep(s.tick);
        s.step(throttle,trace);
        if (s.meltedAt && s.tick>s.meltedAt) {
          assert.equal(s.intercepted+s.reaction+s.pad.turned,0);
          close(s.pad.direct,power*throttle);
        } else if (mode==='right' && throttle) {
          assert.equal(s.intercepted,1);
          assert.ok(s.pad.turned>0 && s.pad.direct===0);
        }
        if (trace) {
          const before={...bed.patch,heights:previous};
          const hits=s.traces.filter(r=>r.part===-2);
          assert.equal(hits.length,43);
          for (const {end:[x,y,z]} of hits) {
            close(y,heightAt(before,x,z));
            deepestHit=Math.max(deepestHit,-y);
          }
        }
      }
      if (trace) assert.ok(deepestHit>.3);
      const result={tick:s.meltedAt,depth:bed.depth,mass:bed.mass,centre:-heightAt(bed.patch,0,0),
        side:-heightAt(bed.patch,2.25,0),peak:s.peak,shield:s.shield.stateHash,deck:s.deck.world.stateHash};
      s.step(0,true);
      assert.equal(s.traces.length+s.pad.thrust+s.reaction+s.deck.delivered,0);
      close(bed.mass,result.mass);
      cp.next(mode);
      return result;
    } finally { s.free(); }
  }
  const off=run('right',true,0),open=run('open',false,1),heavy=run('right',false,1,true);
  const light=run('right',true,1,true),half=run('right',true,.5),moving=run('sweep',true,1);
  assert.deepEqual(light,run('right',true,1));
  assert.equal(off.mass+off.depth+off.tick,0);
  assert.ok(open.centre>.5 && open.side===0 && open.mass>heavy.mass);
  assert.ok(!heavy.tick && heavy.side>.7 && heavy.centre===0);
  assert.ok(light.tick>0 && light.peak>=823 && light.side>.4 && light.centre>.2);
  assert.ok(half.tick>light.tick && half.centre<light.centre);
  assert.ok(!moving.tick && moving.side>.05 && moving.centre>.2);
});

test('the pad clips the cone and receives only the residual momentum and heat',()=>{
  // y = 1 - x. A vertical 100 N jet leaves tangentially at (40,-40,0).
  const p=Float64Array.from([-1,2,-1, 1,0,-1, 0,1,1, -2,-1,-2, 2,-1,-2, 0,-1,2]);
  const h=new DirectPlume(6,[
    {name:'buried',triangles:[[3,4,5]]},
    {name:'ramp',triangles:[[0,2,1]],deflect:.8},
  ]);
  const pad=new HardPad(),rays:Trace[]=[];
  assert.equal(h.cast(p,burn,shape,rays,pad),1);
  assert.equal(h.loads[0],0);
  close(h.loads[1],Math.sqrt(5200));
  close(pad.incoming[0],40);
  close(pad.turned,40);
  close(pad.direct,0);
  close(pad.joules,15000*Math.sqrt(.32));
  close(pad.joules+h.heat.pending.reduce((x,y)=>x+y),15000);
  for (let k=0;k<3;k++) {
    let f=pad.incoming[k];
    for (let i=k;i<h.force.length;i+=3) f+=h.force[i];
    close(f,burn.exhaust[k]);
  }
  assert.equal(pad.count,43);
  assert.equal(rays.length,86);
  for (const ray of rays) if (ray.turned) {
    close(ray.end[0],1);
    close(ray.end[1],0);
    assert.equal(ray.part,-2);
  }
  // Move the ramp away. An unobstructed ray stops above the buried piece.
  for (let i=0;i<9;i+=3) p[i]+=20;
  pad.clear();
  assert.equal(h.cast(p,burn,shape,undefined,pad),0);
  assert.equal(h.candidates,1);
  assert.equal(h.loads[0],0);
  close(pad.direct,100);
  close(pad.joules,15000);
  pad.clear();
  h.cast(p,burn,{...shape,reach:2},undefined,pad);
  assert.equal(pad.count+h.candidates,0);
});

test('a second part outside the cone stops a redirected ray, within the remaining reach only',()=>{
  const p=Float64Array.from([-1,2,-1, 1,0,-1, 0,1,1, .6,-1,-2, .6,2,-2, .6,1,2]);
  const h=new DirectPlume(6,[
    {name:'ramp',triangles:[[0,1,2]],deflect:1},
    {name:'stop',triangles:[[3,4,5]],deflect:1},
  ]);
  const pad=new HardPad(),rays:Trace[]=[];
  h.cast(p,burn,{...shape,reach:2.2},rays,pad);
  assert.equal(h.loads[1]+pad.count,0);
  assert.ok(rays.filter(r=>r.turned).every(r=>r.part===-1));
  const j=h.heat.pending.reduce((x,y)=>x+y);
  rays.length=0;
  h.cast(p,burn,shape,rays,pad);
  assert.equal(h.candidates,1);
  close(h.loads[1],Math.sqrt(5000));
  close(h.heat.pending.reduce((x,y)=>x+y)-j,15000);
  assert.equal(pad.count,0);
  assert.equal(rays.filter(r=>r.part===1).length,43);
  assert.equal(rays.length,86);
});

test('a square hit stops on the shield and a second engine can still reach the pad',()=>{
  const p=Float64Array.from([-1,1,-1, 1,1,-1, 0,1,1]);
  const h=new DirectPlume(3,[{name:'flat',triangles:[[0,1,2]],deflect:1}]);
  const pad=new HardPad();
  assert.equal(h.cast(p,burn,shape,undefined,pad),1);
  assert.equal(pad.count,0);
  close(h.loads[0],100);
  close(h.heat.pending.reduce((a,b)=>a+b),15000);
  assert.equal(h.cast(p,{...burn,nozzle:[3,3,0]},shape,undefined,pad),0);
  close(pad.direct,100);
  close(pad.joules,15000);
  close(h.loads[0],100);
});

test('side wash follows the plate, clears at cutoff and replays with the same motion',()=>{
  const cp=new Checkpoints(6,'deflector runs');
  function run(mode:Setting,trace=false,throttle=1) {
    const s=new Deflector(core,mode);
    let edge=false,full=false;
    try {
      while (s.tick<duration) {
        if (mode==='sweep') s.offset=sweep(s.tick);
        s.step(throttle,trace);
        const {pad,intercepted}=s;
        close(pad.direct,power*throttle*(1-intercepted));
        assert.ok(pad.thrust<=power*throttle && s.deck.delivered<=pad.thrust+1e-8);
        if (intercepted>0 && intercepted<1 && pad.turned>0) edge=true;
        if (intercepted===1 && pad.turned>0) full=true;
      }
      cp.next(mode);
      const result={left:s.deck.travel(0),right:s.deck.travel(1),peak:s.peak,
        plate:s.shield.stateHash,deck:s.deck.world.stateHash,edge,full,x:(s.p[0]+s.p[3])/2};
      s.step(0,true);
      assert.equal(s.traces.length+s.pad.count+s.reaction+s.deck.delivered+s.pad.thrust,0);
      return result;
    } finally { s.free(); }
  }
  const off=run('right',false,0),bare=run('open'),a=run('left'),b=run('right'),moving=run('sweep');
  assert.deepEqual(moving,run('sweep',true));
  assert.ok(off.left+off.right<.001 && off.peak===288 && Math.abs(off.x)<.001);
  assert.ok(bare.left>.1 && bare.right>.1 && bare.left+bare.right<.5 && bare.peak===288);
  assert.ok(a.left>7 && a.right<.01 && b.left<.01 && b.right>7);
  assert.ok(a.x>.03 && b.x<-.03 && b.peak>500);
  assert.ok(moving.edge && moving.full && moving.right>1 && moving.left<.2 && moving.peak>300);
});
