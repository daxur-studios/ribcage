import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {HZ,N} from '../web/valley-sim.ts';
import {River} from '../web/valley-river.ts';

const module=new WebAssembly.Module(readFileSync(new URL('../dist/web/valley.wasm',import.meta.url)));

function settle(r:River) {
  const start=r.run.volume()-r.incoming+r.outgoing;
  let peak=0;
  for(let i=0;i<360*HZ && !r.asleep;i++) {
    r.tick();
    peak=Math.max(peak,r.branchFlow);
    if(i%HZ===0) {
      assert.ok(r.run.depth.every(d=>d>=0 && Number.isFinite(d)));
      assert.ok(Math.abs(r.run.volume()-start-r.incoming+r.outgoing)<.05);
    }
  }
  assert.ok(r.asleep);
  return peak;
}

test('a cut river sleeps with current, streams out, wakes for a flood and sleeps on its changed bed',()=>{
  const r=new River(module);
  assert.equal(r.snapshot().cells.length,0);
  assert.equal(r.branchFlow,0);
  const volume=r.run.volume();
  r.cut();
  assert.equal(r.run.volume(),volume);
  assert.throws(()=>r.snapshot(),/stay active/);
  settle(r);
  assert.ok(r.branchFlow>5 && r.branchFlow<8);
  const i=(N/2+15)*N+64, current=r.run.current(i), steps=r.steps;
  assert.ok(current[0]>.5);
  const saved=r.snapshot();
  assert.ok(saved.cells.length<N*N/4);
  for(let j=0;j<100000;j++) r.tick();
  assert.equal(r.steps,steps);
  assert.deepEqual(r.run.current(i),current);
  const restored=new River(module,saved);
  for(const field of ['bed','depth','x','z'] as const)
    assert.deepEqual(restored.run[field],r.run[field]);
  assert.equal(restored.carved,true);
  restored.surge();
  assert.ok(!restored.asleep);
  assert.ok(settle(restored)>2*r.branchFlow);
  assert.ok(Math.abs(restored.branchFlow-r.branchFlow)<.02);
  assert.ok(Math.abs(restored.run.volume()-r.run.volume())<2);
  assert.deepEqual(restored.run.bed,r.run.bed);
});

test('a flood arriving mid-cut keeps the river awake for its entire supply',()=>{
  const r=new River(module);
  r.cut();
  for(let i=0;i<2*HZ;i++) r.tick();
  const before=r.incoming, base=r.inflow;
  r.surge();
  for(let i=0;i<6*HZ;i++) {
    assert.ok(r.flooding && !r.asleep);
    r.tick();
  }
  assert.ok(!r.flooding && !r.asleep);
  assert.ok(Math.abs(r.incoming-before-6*base-480)<1e-8);
  // The pulse can finish at the inlet before the front reaches mid-channel.
  assert.ok(settle(r)>8);
  assert.ok(r.branchFlow>5);
});
