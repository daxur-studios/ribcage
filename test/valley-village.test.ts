import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {Core} from '../src/core.ts';
import {HZ,N,WALL} from '../web/valley-sim.ts';
import {Village} from '../web/valley-village.ts';
import {heartbeat,checkpoint} from './progress.ts';

const module=new WebAssembly.Module(readFileSync(new URL('../dist/web/valley.wasm',import.meta.url)));
const core=await Core.load(readFileSync(new URL('../dist/web/beam_core.wasm',import.meta.url)));
const firstWall=59+(N/2+4)*N;

function checkLots(scene:Village) {
  for(const [i,p] of scene.pieces.entries()) {
    assert.ok(p.x-p.w/2>WALL+.5 && p.x+p.w/2<N-1 && p.z-p.d/2>-53 && p.z+p.d/2<33);
    if(p.kind==='roof') continue;
    for(let j=0;j<i;j++) {
      const q=scene.pieces[j];
      if(q.kind==='roof') continue;
      assert.ok(Math.abs(p.x-q.x)>=(p.w+q.w)/2 || Math.abs(p.z-q.z)>=(p.d+q.d)/2);
    }
  }
}

test('50× town and its matched 10× control fit the original valley and replay the breach',t=>{
  const town=new Village(module,core,'town'), control=new Village(module,core,'compact');
  const original=new Village(module,core,'dense');
  for(const scene of [town,control,original]) t.after(()=>scene.world.free());
  assert.deepEqual(town.counts,{houses:300,trees:600,cars:200});
  assert.deepEqual(control.counts,original.counts);
  for(const scene of [town,control]) {
    assert.deepEqual(scene.run.bed,original.run.bed);
    assert.deepEqual(scene.run.depth,original.run.depth);
    assert.equal(scene.run.solid.reduce((a,b)=>a+b,0),scene.counts.houses*6);
    checkLots(scene);
  }
  assert.deepEqual(control.houses,town.houses.filter((_,i)=>i%5===0));
  const pieces=new Set(town.pieces.map(p=>JSON.stringify(p)));
  for(const p of control.pieces) assert.ok(pieces.has(JSON.stringify(p)));
  checkpoint(1,3,'Town lots and matched control');
  const total=town.run.volume();
  for(let i=0;i<30*HZ;i++) {
    town.tick();
    if(i%HZ===HZ-1) {
      heartbeat(town.frame/HZ);
      assert.ok(town.positions.every(n=>Number.isFinite(n)&&Math.abs(n)<150));
      assert.ok(Math.abs(town.run.volume()-total)<.1);
    }
  }
  checkpoint(2,3,'Town flood');
  const {houses,trees,cars}=town.impact;
  assert.ok(houses>48 && trees>93 && cars>39);
  const hash=town.world.physicsHash, depth=town.run.depth.slice();
  town.seekBack(28*HZ);
  while(town.frame<30*HZ) town.tick();
  assert.deepEqual(town.run.depth,depth);
  assert.equal(town.world.physicsHash,hash);
  town.reset({width:0,offset:0});
  assert.equal(town.world.nodeCount,0);
  assert.equal(town.run.solid.reduce((a,b)=>a+b,0),1800);
  checkpoint(3,3,'Town rewind and reset');
});

test('10× village fits the same valley and replays the flood with a crowded debris field',t=>{
  const small=new Village(module,core), scene=new Village(module,core,'dense');
  t.after(()=>{small.world.free();scene.world.free();});
  assert.deepEqual(scene.run.bed,small.run.bed);
  assert.deepEqual(scene.run.depth,small.run.depth);
  assert.deepEqual(scene.counts,{houses:60,trees:120,cars:40});
  assert.equal(scene.pieces.length,10*small.pieces.length);
  assert.equal(scene.run.solid.reduce((a,b)=>a+b,0),60*4*5);
  checkLots(scene);
  const total=scene.run.volume();
  // Pin the entire pre-optimisation flood, including collisions that
  // change a trajectory without changing the final destruction counts.
  // Moved once, by d88972fa (2026-12-20): a loose span resting on one edge stays awake and tips, and one more car is hit.
  const trajectory=createHash('sha256');
  for(let i=0;i<30*HZ;i++) {
    scene.tick();
    trajectory.update(scene.positions);
    trajectory.update(scene.run.depth);
    trajectory.update(JSON.stringify(scene.impact));
    if(i%HZ===HZ-1) {
      assert.ok(scene.positions.every(n=>Number.isFinite(n)&&Math.abs(n)<150));
      assert.ok(Math.abs(scene.run.volume()-total)<.1);
    }
  }
  assert.equal(trajectory.digest('hex'),'0764703329aab7fe5b38e3ed6b6bbf3b8da21bef31a4ad566d02b096336b9f56');
  assert.deepEqual(scene.impact,{houses:48,trees:93,cars:39});
  const hash=scene.world.physicsHash, depth=scene.run.depth.slice();
  scene.seekBack(28*HZ);
  while(scene.frame<30*HZ) scene.tick();
  assert.deepEqual(scene.run.depth,depth);
  assert.equal(scene.world.physicsHash,hash);
  scene.reset({width:0,offset:0});
  assert.equal(scene.world.nodeCount,0);
  assert.equal(scene.run.solid.reduce((a,b)=>a+b,0),1200);
});

test('sealed gate does not activate the village or release water',t=>{
  const scene=new Village(module,core);
  t.after(()=>scene.world.free());
  scene.reset({width:0,offset:0});
  for(let i=0;i<5*HZ;i++) scene.tick();
  assert.equal(scene.run.volume(WALL),0);
  assert.equal(scene.world.nodeCount,0);
  assert.deepEqual(scene.impact,{houses:0,trees:0,cars:0});
  assert.equal(scene.run.solid.reduce((a,b)=>a+b,0),120);
});

test('adaptive samples leave the flood and releases unchanged and replay slow drift',t=>{
  const scene=new Village(module,core,'live',true), full=new Village(module,core);
  for(const v of [scene,full]) t.after(()=>v.world.free());
  let reduced=0, bodySteps=0;
  for(let i=0;i<20*HZ;i++) {
    const existing=scene.positions.length/24;
    scene.tick();
    full.tick();
    assert.ok(scene.reduced<=2*existing);
    reduced+=scene.reduced;
    bodySteps+=2*existing;
    assert.equal(scene.world.nodeCount,full.world.nodeCount);
  }
  assert.ok(reduced>0 && reduced<bodySteps);
  assert.deepEqual(scene.run.depth,full.run.depth);
  assert.equal(scene.impact.houses,full.impact.houses);
  assert.equal(scene.impact.trees,full.impact.trees);
  assert.ok(scene.impact.cars>0);
  const hash=scene.world.physicsHash, positions=scene.positions.slice();
  scene.seekBack(16*HZ);
  while(scene.frame<20*HZ) scene.tick();
  assert.equal(scene.world.physicsHash,hash);
  assert.deepEqual(scene.positions,positions);
});

test('sealed houses shelter their footprint, breaking a support opens it and drops the roof',t=>{
  const live=new Village(module,core), fixed=new Village(module,core,'fixed'), empty=new Village(module,core,'empty');
  const start=live.run.volume();
  for(const scene of [live,fixed,empty]) t.after(()=>scene.world.free());
  let backedUp=false;
  for(let i=0;i<9*HZ;i++) {
    for(const scene of [live,fixed,empty]) scene.tick();
    assert.equal(fixed.run.depth[firstWall],0);
    assert.equal(fixed.run.x[firstWall-1],0);
    if(fixed.run.depth[firstWall-1]>empty.run.depth[firstWall-1]+.2) backedUp=true;
    if(live.run.solid[firstWall]) assert.equal(live.run.depth[firstWall],0);
  }
  assert.ok(backedUp);
  assert.ok(live.run.depth[firstWall]>.3 && empty.run.depth[firstWall]>.3);
  assert.equal(live.houses[0].rows[23],2); // lost a required support
  assert.equal(fixed.world.nodeCount,0);
  assert.equal(empty.pieces.length,0);
  for(const scene of [live,fixed,empty]) assert.ok(Math.abs(scene.run.volume()-start)<.1);
});

test('debris, trees and cars move, conserve water and rewind through fracture',t=>{
  const scene=new Village(module,core);
  t.after(()=>scene.world.free());
  const total=scene.run.volume();
  for(let i=0;i<30*HZ;i++) {
    scene.tick();
    if(i%HZ===0) {
      assert.ok(scene.positions.every(n=>Number.isFinite(n)&&Math.abs(n)<150));
      assert.ok(Math.abs(scene.run.volume()-total)<.1);
    }
  }
  const {houses,trees,cars}=scene.impact;
  assert.ok(houses>0 && houses<6 && trees>0 && cars===4);
  const p=scene.pieces.find(p=>p.kind==='car')!;
  assert.ok(scene.positions[3*p.first]>p.x+20);
  const hash=scene.world.physicsHash, depth=scene.run.depth.slice(), positions=scene.positions.slice();
  scene.seekBack(2*HZ+1);
  assert.equal(scene.run.solid[firstWall],1);
  while(scene.frame<14*HZ) scene.tick();
  scene.seekBack(10*HZ+1);
  assert.ok(scene.world.nodeCount>0);
  while(scene.frame<30*HZ) scene.tick();
  assert.deepEqual(scene.run.depth,depth);
  assert.equal(scene.world.physicsHash,hash);
  assert.deepEqual(scene.positions,positions);
  scene.reset({width:4,offset:-9});
  assert.equal(scene.world.nodeCount,0);
  assert.equal(scene.positions.length,0);
  assert.equal(scene.run.solid[firstWall],1);
  assert.equal(scene.run.volume(WALL),0);
  assert.ok(scene.costs.every(a=>a.length===0));
  for(let i=0;i<9*HZ;i++) scene.tick();
  assert.ok(scene.impact.houses<3);
});
