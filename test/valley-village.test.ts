import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {Core} from '../src/core.ts';
import {HZ,N,WALL} from '../web/valley-sim.ts';
import {Village} from '../web/valley-village.ts';

const module=new WebAssembly.Module(readFileSync(new URL('../dist/web/valley.wasm',import.meta.url)));
const core=await Core.load(readFileSync(new URL('../dist/web/beam_core.wasm',import.meta.url)));
const firstWall=59+(N/2+4)*N;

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
