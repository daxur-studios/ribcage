import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core, type EngineBurn } from '../src/core.ts';
import { type Trace } from '../src/direct-plume.ts';
import { power } from '../src/plume-deflector.ts';
import { PlumeDuct, exitX, exitY, joints, retention, shields, type DuctMode } from '../src/plume-duct.ts';
import { availablePerKg } from '../src/exhaust-heat.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const close=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-7,a+' differs from '+b);
const fraction=retention*Math.sqrt(2+Math.sqrt(2))/2; // cos 22.5 degrees

test('each leg carries only its remaining heat and force, including through an opened gap',()=>{
  const s=new PlumeDuct(core,'full');
  try {
    const h=s.plume, burn:EngineBurn={nozzle:[exitX,exitY,0],exhaust:[0,-power,0],fuelKg:.1};
    const shape={radius:.14,spread:0,reach:14};
    function cast(maxTurns?:number,reach=14) {
      h.force.fill(0);
      h.heat.pending.fill(0);
      h.loads.fill(0);
      s.pad.clear();
      const rays:Trace[]=[];
      h.cast(s.p,burn,{...shape,maxTurns,reach},rays,s.pad);
      assert.ok(h.heat.pending.every(j=>j>=0));
      if (!rays.some(r=>r.part===-1)) {
        close(h.heat.pending.reduce((a,b)=>a+b)+s.pad.joules,burn.fuelKg*availablePerKg);
        const net=[...s.pad.incoming];
        h.force.forEach((f,i)=>net[i%3]+=f);
        net.forEach((f,i)=>close(f,burn.exhaust[i]));
      }
      return rays;
    }
    for (const n of [-1,1.5,17,NaN,Infinity]) assert.throws(()=>cast(n),RangeError);
    assert.deepEqual(cast(),cast(1));
    close(h.loads[1],power*fraction);
    assert.equal(cast(0).length,43);
    close(h.loads[0],power);
    const rays=cast(shields);
    assert.equal(rays.length,43*(shields+1));
    for (const [i,r] of rays.entries()) {
      assert.equal(r.part,i%(shields+1));
      if (r.turned) assert.deepEqual(r.origin,rays[i-1].end);
    }
    close(h.loads[shields],power*fraction**shields);
    close(h.heat.pending.slice(-4).reduce((a,b)=>a+b),burn.fuelKg*availablePerKg*fraction**shields);
    const short=cast(shields,4);
    assert.equal(short.filter(r=>r.part===-1).length,43);
    assert.equal(h.loads[shields],0);
    // Remove a shield on the next cast.
    h.parts[2].triangles=[];
    assert.equal(cast(shields).filter(r=>r.part===-2).length,43);
    close(s.pad.joules,burn.fuelKg*availablePerKg*fraction**2);
    close(s.pad.turned,power*fraction**2/Math.SQRT2);
    assert.equal(h.loads[shields],0);
  } finally {s.free()}
});

test('the returning jet lifts a spring-mounted plate and stops loading it on cutoff',()=>{
  function run(mode:DuctMode,trace=false) {
    const s=new PlumeDuct(core,mode);
    try {
      function step(throttle:number,debug=trace) {
        s.step(throttle,debug);
        for (let i=s.p.length-11;i<s.p.length;i+=3) assert.ok(s.p[i]>joints[shields][1]+.15);
      }
      for (let i=0;i<180;i++) step(1);
      const {lift,down,rise,loaded}=s;
      close(down+s.pad.turned-lift,power);
      assert.equal(loaded,mode==='full'?shields:2);
      assert.ok(Math.max(...s.temperatures)>300);
      if (mode==='full') {
        close(lift,power*fraction**shields);
        assert.ok(rise>1 && rise<1.05);
      } else {
        close(rise,0);
        close(lift,0);
        assert.equal(s.pad.count,mode==='gap'?43:0);
      }
      step(0,true);
      assert.equal(s.traces.length+s.lift+s.down+s.pad.count,0);
      for (let i=0;i<120;i++) step(0);
      assert.ok(Math.abs(s.rise)<.01);
      return [s.stand.stateHash,s.rig.stateHash];
    } finally {s.free()}
  }
  run('single');
  run('gap');
  assert.deepEqual(run('full'),run('full',true));
});
