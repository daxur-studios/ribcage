import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core, EVENT_BREAK, EVENT_JOINT_BROKEN } from '../src/core.ts';
import { PadYard, type YardMode } from '../src/pad-yard.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const hopper=readFileSync(new URL('fixtures/hopper.craft.json',import.meta.url),'utf8');

test('the same burn moves a rover, breaks weak anchors and is stopped by barriers',()=>{
  const cp=new Checkpoints(5,'landings');
  function run(mode:YardMode,enabled=true) {
    const h=new PadYard(core,hopper,mode);
    h.enabled=enabled;
    let peak=0,shield=0,atCut=0,back=0;
    const releases:number[]=[];
    try {
      for (let i=0;i<300;i++) {
        const before=h.lost,cut=h.touchdown!==null;
        h.step();
        if (i%60===0) heartbeat(i/60);
        if (before!==h.lost) releases.push(h.lost);
        if (!cut && h.touchdown!==null) atCut=h.travel;
        assert.ok(!h.vehicle.events().some(e=>e.kind===EVENT_BREAK || e.kind===EVENT_JOINT_BROKEN));
        const barrier=h.barriers.reduce((n,t)=>n+t.load,0);
        const sum=h.vehicleLoad+barrier+h.shed.reduce((n,t)=>n+t.load,0);
        assert.ok(Math.abs(h.delivered-sum)<1e-7 && sum<=h.jet.thrust+1e-7);
        if (cut || !enabled) assert.equal(sum,0);
        if (mode==='Barriers') assert.equal(sum,barrier);
        if (!before) assert.ok(h.shed.slice(3,6).every(t=>!t.load));
        peak=Math.max(peak,h.vehicleLoad);
        shield=Math.max(shield,barrier);
        back=Math.max(back,...h.shed.slice(3,6).map(t=>t.load));
      }
      cp.next(enabled?mode:'off');
      return {rocket:h.rocket.stateHash,vehicle:h.vehicle.stateHash,rubble:h.rubble.stateHash,
        travel:h.travel,atCut,peak,shield,back,releases,
        causes:h.shed.map((_,i)=>h.rows[8*i+7]),heights:h.shed.slice(6).map(t=>t.center[1])};
    } finally {h.free()}
  }
  const exposed=run('Exposed'),strong=run('Reinforced'),protectedYard=run('Barriers'),off=run('Exposed',false);
  assert.deepEqual(exposed,run('Exposed'));
  for (const other of [strong,protectedYard,off]) assert.equal(exposed.rocket,other.rocket);
  assert.ok(exposed.travel>2 && exposed.travel>exposed.atCut && exposed.peak>0);
  assert.deepEqual(exposed.releases,[2,6]);
  assert.deepEqual(exposed.causes,[1,1,1,0,0,0,2,2,2]);
  assert.ok(exposed.heights.every(y=>y<1.8),JSON.stringify(exposed.heights));
  assert.ok(exposed.back>0,'an opening should expose part of the back wall');
  assert.equal(strong.vehicle,exposed.vehicle);
  assert.equal(strong.back,0);
  for (const safe of [strong,protectedYard,off]) assert.deepEqual(safe.releases,[]);
  assert.ok(protectedYard.shield>0 && protectedYard.travel<.001);
  assert.equal(protectedYard.vehicle,off.vehicle);
});
