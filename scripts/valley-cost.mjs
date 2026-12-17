// ER 033. Run after build:web, in one isolated timing slot.
// The page and this comparison use identical WASM, bed, gate and clock.
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { Comparison, flowStats, HZ, liquids, models, stats, WALL } from '../web/valley-sim.ts';

const wasm = new WebAssembly.Module(readFileSync(new URL('../dist/web/valley.wasm',import.meta.url)));
// --liquids compares three material presets in the same virtual pipes.
const pouring = process.argv.includes('--liquids');
const names = pouring ? liquids : models;
const opening = {offset:0,width:10};
const {runs} = new Comparison(wasm,pouring);
const times = names.map(()=>[]);
function load() {
  const cpu = cpus().map(c=>c.times);
  return {idle:cpu.reduce((s,c)=>s+c.idle,0), total:cpu.reduce((s,c)=>s+c.idle+c.sys+c.user+c.nice+c.irq,0)};
}

function pass(index,measure) {
  const run=runs[index];
  run.reset(opening);
  const total=run.volume();
  let front10;
  for(let k=0;k<30*HZ;k++) {
    const t=performance.now();
    run.tick();
    const ms=performance.now()-t;
    if (measure) times[index].push(ms);
    if (pouring && k+1===10*HZ) front10=flowStats(run).reach;
  }
  if (pouring && measure) {
    const {mean,p95}=stats(times[index].slice(-30*HZ));
    console.log(JSON.stringify({name:names[index],mean,p95,front10,...flowStats(run),drift:run.volume()-total}));
  }
  if (!(Math.abs(run.volume()-total)<.1 && run.volume(WALL)>0)) throw Error('Invalid flood');
}
for(let i=0;i<3;i++) {
  console.log(JSON.stringify({type:'progress',done:i,total:12,unit:'steps',message:'Warm up '+names[i]}));
  pass(i,false);
}
const before=load();
for(let round=0;round<3;round++) {
  for(let i=0;i<3;i++) {
    const index=(round+i)%3;
    console.log(JSON.stringify({type:'progress',done:3+3*round+i,total:12,unit:'steps',message:names[index]}));
    pass(index,true);
  }
}
const after=load();
console.log('Mean system CPU use during measurement',Math.round(100*(1-(after.idle-before.idle)/(after.total-before.total)))+'%');
for(const [i,name] of names.entries()) {
  const {mean,p95}=stats(times[i]);
  console.log(name, times[i].length,'updates, mean',mean.toFixed(3),'ms, p95',p95.toFixed(3),'ms, downstream',Math.round(runs[i].volume(WALL)),'m³');
}
