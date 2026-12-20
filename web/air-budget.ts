// Plans 034/035. Repeat one crash over sand with independently switchable
// ground excavation and shallow water. Timings never feed the simulation.
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_EXPLOSION, EVENT_FREEZE, EVENT_GROUND_CHANGED, EVENT_SPLIT, EVENT_SPLASH } from '../src/core.ts';
import { CRATER_PRESETS, setCraterRow } from '../src/surface.ts';
import { buildPlaneCrash } from '../src/tank-scenes.ts';
import { preparePlaneFlight } from '../src/plane-flight.ts';
import { World } from '../src/world.ts';
import { Harbour } from '../src/harbour-scene.ts';

const status = document.getElementById('status')!;
const steps=90;
function stats(series:number[]) {
  const sorted=series.slice().sort((a,b)=>a-b);
  const ms=(n:number)=>Number(n.toFixed(4));
  return {
    mean:ms(series.reduce((s,t)=>s+t,0)/series.length),
    p95:ms(sorted[Math.ceil(series.length*.95)-1]), max:ms(sorted.at(-1)!),
  };
}
async function measure() {
  const [module,craft,wind]=await Promise.all([
    fetch('./beam_core.wasm').then(r=>r.arrayBuffer()),
    fetch('./plane.craft.json').then(r=>r.text()),
    fetch('./wind.wasm').then(r=>r.arrayBuffer()).then(b=>WebAssembly.instantiate(b)),
  ]);
  const core=await Core.load(module);
  const {batches}=buildPlaneCrash(craft);
  const {memory,rows,sample}=wind.instance.exports as {
    memory:WebAssembly.Memory; rows:()=>number; sample:(...args:number[])=>number;
  };
  const data=new Float64Array(memory.buffer,rows(),405*11);
  for (let i=0;i<405;i++) data.set([(i%9-4)*20,10+20*Math.floor(i/81),(Math.floor(i/9)%9-4)*20],i*11);

  function run(mode:number) {
    const world=new World(core);
    const apply=(b:CommandBatch)=>{
      if(world.apply(b).rejected) throw Error('Rejected scene setup');
    };
    try {
      for (const b of batches) apply(b);
      const b=new CommandBatch();
      b.setTerrain(65,65,-16,-16,.5,.8);
      b.setSurface(1,5e6,2e4,.55,150e3,.5);
      b.allSurfaceCells(new Array(4096).fill(1));
      b.setDeformGrid(-16,-16);
      if (mode>=1) setCraterRow(b,1,CRATER_PRESETS.sand);
      if (mode>=2) b.setWater(.25);
      apply(b);
      const times:number[]=[], counts=new Map<number,number>();
      let elements=0, moving=false;
      for (let i=0;i<steps;i++) {
        if (i===32) {
          const charge=new CommandBatch();
          charge.blast(0,0,0,100,30);
          apply(charge);
        }
        const start=performance.now();
        world.step();
        times.push(performance.now()-start);
        for (const e of world.events()) counts.set(e.kind,(counts.get(e.kind)??0)+1);
        if (i===3) {
          const {force}=world.aero();
          elements=force.length/3;
          moving=force.some(x=>Math.abs(x)>1);
        }
      }
      const facts={elements,breaks:counts.get(EVENT_BREAK)??0,splits:counts.get(EVENT_SPLIT)??0,
        blasts:counts.get(EVENT_EXPLOSION)??0,splashes:counts.get(EVENT_SPLASH)??0,
        changes:counts.get(EVENT_GROUND_CHANGED)??0,depth:-world.deformGrid()!.heights[64+64*128]};
      if (!moving || counts.has(EVENT_FREEZE) || !facts.breaks || !facts.splits || !facts.blasts ||
          (mode>=1 && !(facts.depth>.1 && facts.changes)) || (mode===2 && !facts.splashes))
        throw Error('Missing workload '+mode+' '+JSON.stringify(facts));
      return {times,facts,hash:world.stateHash.toString(16).padStart(16,'0')};
    } finally {
      world.free();
    }
  }

  const warm=[run(0),run(1),run(2)];
  const times:number[][]=[[],[],[]];
  for (let pass=0;pass<3;pass++) for (let j=0;j<3;j++) {
    const mode=(pass+j)%3;
    const result=run(mode);
    if(result.hash!==warm[mode].hash) throw Error('Replay mismatch');
    times[mode].push(...result.times);
  }
  // Amortise the browser clock across 100 calls per observation. This
  // measures just the field and its output writes, excluding the renderer.
  function field(count:number) {
    const costs=[];
    for (let i=0;i<101;i++) {
      const start=performance.now();
      for(let j=0;j<100;j++) sample(count,i*100+j,173,90,3,.2,7,0,0,0);
      if (i) costs.push((performance.now()-start)/100);
    }
    return stats(costs);
  }
  const {hash,facts}=warm[2];
  // Compare the integrated cost on an ordinary flying plane. A zero-strength
  // field runs both samplers on the exact same trajectory as weather off.
  const flight=preparePlaneFlight(craft,{height:60,aero:'world'});
  function fly(mode:number) {
    const world=new World(core), costs:number[]=[];
    try {
      if(world.apply(flight.setup).rejected) throw Error('Rejected plane');
      if(mode){
        const b=new CommandBatch(), active=mode===2;
        b.setWeather({east:active?3:0,north:0,shear:.5,gust:.3,seed:173});
        b.setThermal({base:[0,0,30],radius:100,rise:active?4:0});
        if(world.apply(b).rejected) throw Error('Rejected weather');
      }
      for(let i=0;i<steps;i++){
        const start=performance.now();
        world.step();
        costs.push(performance.now()-start);
        if(world.events().some(e=>e.kind===EVENT_FREEZE || e.kind===EVENT_BREAK)) throw Error('Damaged plane');
      }
      const positions=world.positions();
      if(!positions.every(Number.isFinite) || positions[2]!<10) throw Error('Plane did not advance');
      return {costs,positions,hash:world.stateHash};
    } finally { world.free(); }
  }
  const flights=[fly(0),fly(1),fly(2)], flightTimes:number[][]=[[],[],[]];
  const same=(i:number)=>flights[i].positions.every((v,k)=>v===flights[0].positions[k]);
  if(!same(1) || same(2)) throw Error('Flight controls failed');
  for(let pass=0;pass<6;pass++) for(let j=0;j<3;j++){
    const mode=(pass+j)%3, result=fly(mode);
    if(result.hash!==flights[mode].hash) throw Error('Flight replay mismatch');
    flightTimes[mode].push(...result.costs);
  }
  // Same streets and fixed ticks. Time the geometry upload separately
  // from contact detection and solving, only on steps with a release.
  function storm(mode:'Tornado'|'Hurricane',town:boolean) {
    const loads:number[]=[], whole:number[]=[], releases:number[]=[], rebuilds:number[]=[];
    let hash:bigint|undefined, outcome;
    for (let pass=0;pass<3;pass++) {
      const h=new Harbour(core,mode,1,{town}), timing={loadsMs:0,rebuildMs:0};
      try {
        const site=h.street!;
        for (let i=0;i<720;i++) {
          const before=site.moving.length, start=performance.now();
          h.step(timing);
          const elapsed=performance.now()-start;
          if (pass) {
            loads.push(timing.loadsMs);
            whole.push(elapsed);
            if (site.moving.length!==before) {
              releases.push(elapsed);
              rebuilds.push(timing.rebuildMs);
            }
          }
        }
        hash??=h.world.stateHash;
        if (hash!==h.world.stateHash || !site.wallsLost || !h.lost || !h.wet.size)
          throw Error(mode+' workload or replay failed');
        outcome={panels:site.pieces.length-3,walls:site.wallsLost,roofs:h.lost,wet:h.wet.size,
          hash:hash.toString(16),steps:whole.length,rebuilds:rebuilds.length};
      } finally { h.world.free(); }
    }
    return {mode,...outcome,ms:{loads:stats(loads),step:stats(whole),
      releaseStep:stats(releases),geometry:stats(rebuilds)}};
  }
  const storms=[storm('Tornado',false),storm('Hurricane',false),storm('Tornado',true),storm('Hurricane',true)];
  status.textContent='hash 0x'+hash;
  document.getElementById('results')!.textContent=JSON.stringify({
    stepsPerMode:steps*3, flightSteps:steps*6, facts, storms, ms:{
      flightOff:stats(flightTimes[0]),flightZero:stats(flightTimes[1]),flightWind:stats(flightTimes[2]),
      crashAndBlast:stats(times[0]),withCrater:stats(times[1]),
      withCraterAndWater:stats(times[2]),sampleWingPoints:field(Math.min(facts.elements,405)),sample405:field(405)},
  });
}
measure().catch(error=>{document.getElementById('plain')!.textContent='Could not start '+String(error);});
