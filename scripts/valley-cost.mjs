// ER 033. Run after build:web, in one isolated timing slot.
// The page and this comparison use identical WASM, bed, gate and clock.
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { HZ, models, stats, Valley, valleyBed, WALL } from '../web/valley-sim.ts';

const wasm = new WebAssembly.Module(readFileSync(new URL('../dist/web/valley.wasm',import.meta.url)));
const bed = valleyBed();
const opening = {offset:0,width:10};
const runs = models.map((_,i)=>new Valley(wasm,i,bed));
const times = models.map(()=>[]);
function load() {
  const cpu = cpus().map(c=>c.times);
  return {idle:cpu.reduce((s,c)=>s+c.idle,0), total:cpu.reduce((s,c)=>s+c.idle+c.sys+c.user+c.nice+c.irq,0)};
}

function pass(index,measure) {
  const run=runs[index];
  run.reset(opening);
  const total=run.volume();
  for(let k=0;k<30*HZ;k++) {
    const t=performance.now();
    run.tick();
    const ms=performance.now()-t;
    if (measure) times[index].push(ms);
  }
  if (!(Math.abs(run.volume()-total)<.1 && run.volume(WALL)>0)) throw Error('Invalid flood');
}
for(let i=0;i<3;i++) pass(i,false);
const before=load();
for(let round=0;round<3;round++) {
  for(let i=0;i<3;i++) {
    const index=(round+i)%3;
    console.log(JSON.stringify({type:'progress',done:3*round+i,total:9,unit:'steps',message:models[index]}));
    pass(index,true);
  }
}
const after=load();
console.log('Mean system CPU use during measurement',Math.round(100*(1-(after.idle-before.idle)/(after.total-before.total)))+'%');
for(const [i,name] of models.entries()) {
  const {mean,p95}=stats(times[i]);
  console.log(name, times[i].length,'updates, mean',mean.toFixed(3),'ms, p95',p95.toFixed(3),'ms, downstream',Math.round(runs[i].volume(WALL)),'m³');
}
