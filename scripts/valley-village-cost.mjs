// After build:web, compare scenes together in one exclusive slot.
// town adds a matched half-size 10× control and the 50× stress case to scale.
import {readFileSync} from 'node:fs';
import {cpus} from 'node:os';
import {Core} from '../src/core.ts';
import {HZ,stats} from '../web/valley-sim.ts';
import {Village} from '../web/valley-village.ts';

const wasm=name=>readFileSync(new URL('../dist/web/'+name+'.wasm',import.meta.url));
const module=new WebAssembly.Module(wasm('valley'));
const core=await Core.load(wasm('beam_core'));
const modes=process.argv.includes('town')?['empty','live','dense','compact','town']:
  process.argv.includes('scale')?['empty','live','dense']:['empty','fixed','live'];
const trials=modes.map(mode=>({
  scene:new Village(module,core,mode), water:[], objects:[], total:[], late:[], playback:[],
}));

function cpu() {
  let total=0, idle=0;
  for(const {times} of cpus()) {
    idle+=times.idle;
    total+=times.user+times.nice+times.sys+times.irq+times.idle;
  }
  return {idle,total};
}

function pass(trial,measure) {
  const {scene}=trial;
  scene.reset({width:10,offset:0});
  const start=scene.run.volume();
  for(let i=0;i<30*HZ;i++) {
    const t=performance.now();
    scene.tick();
    const ms=performance.now()-t;
    if(measure) trial.playback.push(ms);
  }
  if(!(Math.abs(scene.run.volume()-start)<.1)) throw Error('Volume drift');
  if(scene.live && !(scene.impact.houses && scene.impact.trees && scene.impact.cars))
    throw Error('No village damage');
  if(!scene.positions.every(n=>Number.isFinite(n)&&Math.abs(n)<150)) throw Error('Invalid debris position');
  const outcome=JSON.stringify([scene.impact,scene.world.nodeCount,String(scene.world.physicsHash)]);
  if(measure && trial.outcome!==outcome) throw Error('Flood changed between runs');
  trial.outcome=outcome;
  if(measure) {
    const [water,objects,total]=scene.costs;
    trial.water.push(...water);
    trial.objects.push(...objects);
    trial.total.push(...total);
    trial.late.push(...total.slice(20*HZ));
  }
}

function report(name,times) {
  const {mean,p95}=stats(times);
  console.log(name,'mean',mean.toFixed(3),'ms, p95',p95.toFixed(3),'ms');
}

let before;
for(let round=0;round<4;round++) {
  if(round===1) before=cpu();
  for(let j=0;j<trials.length;j++) {
    const trial=trials[(round+j)%trials.length];
    console.log(JSON.stringify({type:'progress',done:round*trials.length+j,total:4*trials.length,unit:'steps',
      message:(round?'Run '+round:'Warm up')+' '+trial.scene.mode}));
    pass(trial,round>0);
  }
}
const after=cpu();
console.log('Mean system CPU use',Math.round(100*(1-(after.idle-before.idle)/(after.total-before.total)))+'%');
for(const {scene,water,objects,total,late,playback} of trials) {
  console.log(scene.mode,total.length,'updates',scene.impact,scene.world.nodeCount/8,'released bodies');
  report('Water',water);
  if(scene.live) report('Objects',objects);
  report('Simulation',total);
  report('Simulation during final 10 s',late);
  report('With replay checkpoints',playback);
  console.log('Playback updates over 16.7 ms:',playback.filter(ms=>ms>1000/60).length,
    'over 33.3 ms:',playback.filter(ms=>ms>1000/HZ).length,'max',Math.max(...playback).toFixed(3),'ms');
  scene.world.free();
}
