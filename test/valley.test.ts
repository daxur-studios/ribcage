import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {Comparison, HZ, models, N, stats, Valley, valleyBed, WALL} from '../web/valley-sim.ts';

const module = new WebAssembly.Module(readFileSync(new URL('../dist/web/valley.wasm', import.meta.url)));
const bed = valleyBed();

for (const [model,name] of models.entries()) {
  test(name+' keeps the sealed lake at rest',()=>{
    const run = new Valley(module,model,bed);
    run.reset({offset:0,width:0});
    const initial = run.depth.slice();
    for(let t=0;t<3*HZ;t++) run.tick();
    assert.equal(run.volume(WALL),0);
    assert.deepEqual(run.depth,initial);
    assert.ok(run.x.every(v=>v===0) && run.z.every(v=>v===0));
  });

  test(name+' floods both arms, preserves volume and replays the same opening',()=>{
    const run = new Valley(module,model,bed);
    const total = run.volume();
    const reached = [false,false];
    for(let t=1;t<=30*HZ;t++) {
      run.tick();
      if (t%HZ!==0) continue;
      assert.ok(Math.abs(run.volume()-total)<0.1);
      assert.ok(run.depth.every(h=>h>=0 && h<12));
      assert.ok(run.x.every(Number.isFinite) && run.z.every(Number.isFinite));
      for(let z=0;z<N;z++) if(run.depth[z*N+80]>.02) reached[Number(z>=N/2)]=true;
    }
    assert.deepEqual(reached,[true,true]);
    assert.ok(run.volume(90)>100);
    const opening={offset:9,width:4};
    run.reset(opening);
    run.tick();
    const result=run.depth.slice();
    // The second shallow-water half step can already wet one lateral neighbour.
    const reach=model===2 ? 1 : 0;
    for(let z=0;z<N;z++) {
      if (z>=71 && z<75) assert.ok(result[z*N+WALL+1]>0);
      if (z<71-reach || z>=75+reach) assert.equal(result[z*N+WALL+1],0);
      if (model===2) assert.equal(result[z*N+WALL+2]>0,z>=71 && z<75);
    }
    run.reset(opening);
    run.tick();
    assert.deepEqual(run.depth,result);
  });
}

test('comparison stays aligned through rewind and a new dam opening',()=>{
  const lab=new Comparison(module);
  assert.deepEqual(lab.runs[0].depth,lab.runs[2].depth);
  for(let i=0;i<91;i++) lab.tick();
  const snapshots=lab.runs.map(v=>v.depth.slice());
  assert.equal(new Set(lab.runs.map(v=>Math.round(v.volume(WALL)))).size,3);
  lab.seekBack(73);
  while(lab.frame<91) lab.tick();
  lab.runs.forEach((v,i)=>assert.deepEqual(v.depth,snapshots[i]));
  assert.ok(lab.costs.every(times=>times.length===91));
  lab.reset({offset:-9,width:18});
  assert.ok(lab.costs.every(times=>times.length===0));
  assert.ok(lab.runs.every(v=>v.volume(WALL)===0 && v.start===46 && v.end===64));
});

test('timing summary uses the nearest rank for p95',()=>{
  const t=Array.from({length:20},(_,i)=>20-i);
  assert.deepEqual(stats(t),{mean:10.5,p95:19});
  assert.equal(t[0],20);
});
