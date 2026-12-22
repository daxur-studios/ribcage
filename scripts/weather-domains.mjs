// Plan 034. Cost of a matched set of active aerodynamic stations in four
// worlds. Run with release WebAssembly in isolation. Excludes drawing and setup.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CommandBatch, Core, World } from '../src/index.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const count=1000;
const motion={
  pivot:[0,500,0],residual:[0,0,0],alpha:[0,0,0],omega:[0,0,-.14],
  cylinder:{axis:'z',radius:500,bearing:0},
};

function setup(domain,mode) {
  const spatial=mode!=='uniform',storm=mode==='storm';
  const b=new CommandBatch();
  if (domain==='sphere') b.setPlanet({centre:[0,-6371000,0],radius:6371000,g0:9.81});
  b.setAir(1.2,storm?8500:0,spatial?[0,0,0]:[5,0,-2],340);
  if (spatial) {
    b.setWeather({east:5,north:2,gust:.4,shear:.3,seed:42});
    b.setThermal({base:[0,0,0],radius:60,rise:7});
    if (storm) b.setVortex({base:[-20,0,20],radius:64,speed:30,east:10});
  }
  // Pin the pair defining each station to remove divergent motion and contacts.
  // First point at the core, last outside. All sample the field every step.
  for (let i=0;i<count;i++) {
    const x=2*(i%25),z=2*Math.floor(i/25);
    const y=domain==='outside'?-50:50;
    b.addNode(x,y,z,0,0);
    b.addNode(x,y-1,z,0,0);
    b.addAeroElement(1,[1,1,0,1,0]);
    b.addAeroNode(i,2*i,1);
    b.setAeroFrame(i,[2*i+1,2*i]);
  }
  const w=new World(core);
  assert.equal(w.apply(b).rejected,0);
  return w;
}

const cases=['flat','sphere','cylinder','outside'].flatMap(domain=>
  ['uniform','spatial','storm'].map(mode=>({domain,mode,times:[],hash:null})));
let done=0;
for (let pass=0;pass<4;pass++) for (const row of pass%2?[...cases].reverse():cases) {
  const {domain,mode}=row;
  console.log(JSON.stringify({type:'progress',done:done++,total:4*cases.length,unit:'runs',
    message:domain+' '+mode+' pass '+pass}));
  const w=setup(domain,mode);
  const frame=domain==='cylinder'?motion:domain==='outside'?
    {...motion,cylinder:{...motion.cylinder,side:'outside'}}:undefined;
  const step=frame?()=>w.stepInFrame(frame):()=>w.step();
  try {
    let probe;
    for (let i=0;i<240;i++) {
      if (i===239) probe=w.windAt(0,domain==='outside'?-50:50,0,frame);
      const start=performance.now();
      step();
      const ms=performance.now()-start;
      if (pass) row.times.push(ms);
    }
    const {flow,force}=w.aero();
    assert.equal(flow.length,3*count);
    assert.deepEqual(Array.from(flow.slice(0,3)),probe);
    if (mode==='storm') assert.ok(Math.abs(flow[1])>7);
    else assert.equal(flow[1],mode==='uniform'?0:domain==='outside'?-7:7);
    for (let i=0;i<count;i++) {
      if (mode!=='storm') assert.ok(flow[3*i]>0);
      assert.ok(Math.hypot(force[3*i],force[3*i+1],force[3*i+2])>0);
    }
    row.hash??=w.stateHash;
    assert.equal(row.hash,w.stateHash);
  } finally { w.free(); }
}
for (const {domain,mode,times} of cases) {
  times.sort((a,b)=>a-b);
  const ms=q=>times[Math.floor(q*times.length)].toFixed(3);
  console.log(domain,mode,count,'stations',times.length,'ticks, median / p95 ms',ms(.5),ms(.95));
}
