import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Core} from '../src/core.ts';
import {HZ} from '../web/valley-sim.ts';
import {Village} from '../web/valley-village.ts';

// Separate diagnostic run. Keep timers and checksums out of the cost benchmark.
const wasm=name=>readFileSync(new URL('../dist/web/'+name+'.wasm',import.meta.url));
const module=new WebAssembly.Module(wasm('valley'));
const core=await Core.load(wasm('beam_core'));
const scene=new Village(module,core,'dense');
const elapsed={};
function time(target,method) {
  const original=target[method];
  elapsed[method]=0;
  target[method]=function(...args) {
    const start=performance.now();
    const result=original.apply(this,args);
    elapsed[method]+=performance.now()-start;
    return result;
  };
}
time(core,'debrisContacts');
time(core,'ruinStep');
time(scene,'apply');
time(scene,'contacts');
time(scene.world,'positions');
scene.reset({width:10,offset:0});
const hash=createHash('sha256');
for(let sec=0;sec<30;sec++) {
  if(sec%10===0) console.log(JSON.stringify({type:'progress',done:sec/10,total:3,unit:'steps',message:'Flood '+sec+'–'+(sec+10)+' s'}));
  for(let i=0;i<HZ;i++) {
    scene.tick();
    hash.update(scene.positions);
    hash.update(scene.run.depth);
    hash.update(JSON.stringify(scene.impact));
  }
  if(sec%10===9) {
    const total=scene.costs[1].slice(-10*HZ).reduce((a,b)=>a+b,0);
    console.log(sec+1,'s',scene.world.nodeCount/8,'released, ms per update',
      Object.fromEntries(Object.entries({...elapsed,objects:total}).map(([k,v])=>[k,+(v/(10*HZ)).toFixed(3)])));
    for(const k in elapsed) elapsed[k]=0;
  }
}
console.log('Dense trajectory',hash.digest('hex'),'final physics',String(scene.world.physicsHash));
scene.world.free();
