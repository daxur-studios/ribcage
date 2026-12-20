import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { WashStand, type WashMode } from '../src/wash.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));

function trial(mode:WashMode,shield=true,vacuum=false,aim=0) {
  const h=new WashStand(core,mode,shield);
  try {
    assert.equal(h.sleeping,3);
    Object.assign(h.source,{aim,vacuum});
    const hash=h.world.stateHash;
    const air=h.source.windAt(1,.4,1.4);
    assert.equal(h.world.stateHash,hash);
    for (let i=0;i<120;i++) {
      h.step();
      let sum=0;
      for (let k=0;k<h.forces.length;k+=3) sum+=Math.hypot(h.forces[k],h.forces[k+1],h.forces[k+2]);
      assert.ok(Math.abs(sum-h.delivered)<1e-8 && sum<=h.source.thrust+1e-8);
      if (!i && !aim) assert.equal(h.sleeping,h.source.thrust ? (shield?2:1) : 3);
    }
    const result={air,left:h.travel(0),right:h.travel(1),far:h.travel(2),hash:h.world.stateHash};
    h.source.power=0;
    h.step();
    assert.equal(h.delivered,0);
    assert.ok(h.forces.every(v=>v===0));
    return result;
  } finally { h.world.free(); }
}

for (const mode of ['Propeller','Rotor','Rocket'] as const) {
  test(mode+' wakes only exposed panels, repeats and cuts out',()=>{
    const a=trial(mode), open=trial(mode,false);
    assert.deepEqual(a,trial(mode));
    assert.ok(a.left<.001 && a.right>.45 && a.far<.001);
    assert.ok(open.left>.45 && open.right>.45 && open.far<.001);
    const space=trial(mode,true,true);
    assert.deepEqual(space.air,[0,0,0]);
    if (mode==='Rocket') assert.equal(space.right,a.right);
    else {
      assert.ok(Math.hypot(...a.air)>0);
      assert.equal(space.right,0);
    }
  });
}

test('steering redirects the plume, without adding it to ambient air',()=>{
  const left=trial('Rocket',false,true,-16), right=trial('Rocket',false,true,16);
  assert.ok(left.left>4 && left.right<.01 && right.right>4 && right.left<.01);
});

test('rotor sends air down and out, with finite reach and a shared thrust cap',()=>{
  const h=new WashStand(core,'Rotor',false);
  try {
    assert.ok(h.source.windAt(0,2,-1.4)[1]<0);
    assert.ok(h.source.windAt(2,.1,-1.4)[0]>0);
    assert.deepEqual(h.source.windAt(15,0,0),[0,0,0]);
    // Exaggerate the stream speed to saturate the shared limit.
    const v=h.source.sample.bind(h.source);
    h.source.sample=(x,y,z)=>v(x,y,z).map(c=>c*10) as [number,number,number];
    h.step();
    let sum=0;
    for (let i=0;i<h.forces.length;i+=3) sum+=Math.hypot(h.forces[i],h.forces[i+1],h.forces[i+2]);
    assert.ok(Math.abs(sum-h.source.thrust)<1e-8);
  } finally { h.world.free(); }
});
