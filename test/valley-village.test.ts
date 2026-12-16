import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {Core} from '../src/core.ts';
import {HZ,N,WALL} from '../web/valley-sim.ts';
import {Village} from '../web/valley-village.ts';

const module=new WebAssembly.Module(readFileSync(new URL('../dist/web/valley.wasm',import.meta.url)));
const core=await Core.load(readFileSync(new URL('../dist/web/beam_core.wasm',import.meta.url)));
const firstWall=59+(N/2+4)*N;

test('10× village fits the same valley and replays the flood with a crowded debris field',t=>{
  const small=new Village(module,core), scene=new Village(module,core,'dense');
  t.after(()=>{small.world.free();scene.world.free();});
  assert.deepEqual(scene.run.bed,small.run.bed);
  assert.deepEqual(scene.run.depth,small.run.depth);
  assert.deepEqual(scene.counts,{houses:60,trees:120,cars:40});
  assert.equal(scene.pieces.length,10*small.pieces.length);
  assert.equal(scene.run.solid.reduce((a,b)=>a+b,0),60*4*5);
  for(const [i,p] of scene.pieces.entries()) {
    if(p.kind==='roof') continue;
    for(const q of scene.pieces.slice(0,i)) {
      if(q.kind==='roof') continue;
      assert.ok(Math.abs(p.x-q.x)>=(p.w+q.w)/2 || Math.abs(p.z-q.z)>=(p.d+q.d)/2);
    }
  }
  const total=scene.run.volume();
  // Pin the entire pre-optimisation flood, including collisions that
  // change a trajectory without changing the final destruction counts.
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
  assert.equal(trajectory.digest('hex'),'6c1bea9f0e0d2ce40bce63df5f8cfd332a1bd2e37d706dc08451e98f25b409e5');
  assert.deepEqual(scene.impact,{houses:48,trees:93,cars:38});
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
