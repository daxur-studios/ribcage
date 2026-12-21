import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CommandBatch, Core, World } from '../src/index.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));

test('two thrusters share a moving tail and a nearly empty tank, independent of other loads',()=>{
  const w=new World(core), control=new World(core), b=new CommandBatch();
  try {
    b.addNode(3,6,2,.01,.01);
    b.addNode(3,7,2,.01,.01);
    b.addNode(4,6,2,.01,.01);
    b.addThruster(0,1,1200);
    b.addThruster(0,2,800);
    b.setThrottle(0,.5);
    b.setThrottle(1,1);
    b.addTank(5,1.25);
    b.addTankNodes(0,[[0,1]]);
    b.addFeed(0,60,[0]);
    b.addFeed(1,60,[0]);
    b.addForce(0,1000,0,100);
    w.trackEngines(true);
    for (const a of [w,control]) {
      assert.equal(a.apply(b).rejected,0);
      assert.deepEqual(a.engineBurns(),[]);
      a.step();
    }
    assert.deepEqual(control.engineBurns(),[]);
    assert.equal(w.stateHash,control.stateHash);
    assert.deepEqual(w.save(),control.save());
    const first=w.engineBurns();
    assert.deepEqual(first.map(r=>r.nozzle),[[3,6,2],[3,6,2]]);
    assert.deepEqual(first.map(r=>r.fuelKg),[.5,.75]);
    assert.deepEqual(first.map(r=>r.exhaust.map(v=>v+0)),[[0,-600,0],[-600,0,0]]);
    const saved=w.save();
    w.step();
    assert.ok(w.engineBurns().every(r=>!Math.hypot(...r.exhaust) && !r.fuelKg));
    assert.equal(first[1].fuelKg,.75);
    w.load(saved);
    w.step();
    assert.deepEqual(w.engineBurns(),[]);
    control.step();
    assert.equal(w.stateHash,control.stateHash);
  } finally {w.free();control.free()}
});


test('unfed angled exhaust follows moving nodes until the nozzle is replaced',()=>{
  const w=new World(core),b=new CommandBatch();
  try {
    b.addNode(0,6,0,.01,.01);
    b.addNode(0,9,4,.01,.01);
    b.addThruster(0,1,100);
    b.setThrottle(0,1);
    assert.equal(w.apply(b).rejected,0);
    w.trackEngines(true);
    w.step();
    const [r]=w.engineBurns();
    assert.equal(r.fuelKg,0);
    assert.deepEqual(r.exhaust.slice(1),[-60,-80]);
    const p=w.positions().slice(0,3);
    w.step();
    assert.deepEqual(w.engineBurns()[0].nozzle,[...p]);
    b.clear();
    b.deleteNode(0);
    b.addNode(0,6,0,.01,.01);
    assert.equal(w.apply(b).rejected,0);
    w.step();
    assert.equal(Math.hypot(...w.engineBurns()[0].exhaust),0);
    w.trackEngines(false);
    assert.deepEqual(w.engineBurns(),[]);
  } finally {w.free()}
});
