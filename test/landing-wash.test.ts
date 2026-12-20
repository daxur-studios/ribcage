import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_FLAMEOUT } from '../src/core.ts';
import { LandingWash, PadJet, sites } from '../src/landing-wash.ts';
import { tiltDegrees } from '../src/landing.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const hopper=readFileSync(new URL('fixtures/hopper.craft.json',import.meta.url),'utf8');

function land(enabled:boolean,kg=6) {
  const h=new LandingWash(core,hopper,100,kg);
  try {
    h.enabled=enabled;
    assert.equal(h.deck.sleeping,sites.length);
    let peak=0,minSleep=sites.length;
    for (let tick=0;tick<300;tick++) {
      const landed=h.touchdown!==null, fuel=h.fuel;
      h.step();
      assert.ok(!h.rocket.events().some(e=>e.kind===EVENT_BREAK));
      assert.ok(Math.abs((fuel-h.fuel)*60/32*80000-h.jet.engine)<.01);
      assert.ok(h.deck.delivered<=h.jet.thrust+1e-7 && h.jet.thrust<=h.jet.engine);
      if (landed) assert.equal(h.jet.engine,0);
      if (landed || !enabled) assert.equal(h.deck.delivered,0);
      assert.equal(h.deck.travel(4),0);
      peak=Math.max(peak,h.deck.delivered);
      minSleep=Math.min(minSleep,h.deck.sleeping);
    }
    const travel=sites.map((_,id)=>h.deck.travel(id));
    assert.ok(h.touchdown!==null && Math.abs(h.touchdown)<2);
    assert.ok(Math.abs(h.height)<.02 && tiltDegrees(h.flight.loaded.craft,h.p)<1);
    return {travel,touchdown:h.touchdown,rocket:h.rocket.stateHash,deck:h.deck.world.stateHash,peak,minSleep};
  } finally {h.free()}
}

test('same flight with and without wash, only the four nearby panels move',()=>{
  const on=land(true),off=land(false),heavy=land(true,12);
  assert.deepEqual(on,land(true));
  assert.equal(on.rocket,off.rocket);
  assert.equal(on.rocket,heavy.rocket);
  assert.equal(on.minSleep,1);
  assert.equal(off.minSleep,5);
  assert.ok(off.travel.every(x=>x===0));
  assert.ok(on.travel.slice(0,4).every((x,i)=>x>1 && x>heavy.travel[i]));
});

test('gimbal slew and final partial burn feed the deck once, then flameout cuts it off',()=>{
  const h=new LandingWash(core,hopper);
  try {
    for (let i=0;i<110;i++) h.step();
    const b=new CommandBatch();
    b.setFuel(0,.01);
    assert.equal(h.rocket.apply(b).rejected,0);
    h.step(.1);
    assert.ok(h.rocket.events().some(e=>e.kind===EVENT_FLAMEOUT));
    assert.equal(h.fuel,0);
    assert.ok(Math.abs(h.jet.engine-1500)<.01);
    assert.ok(Math.abs(h.jet.axis[0]+.01)<.001);
    assert.ok(h.jet.x<h.jet.nozzle[0]-.01);
    assert.ok(h.deck.delivered>0 && h.deck.delivered<h.jet.thrust);
    h.step();
    assert.equal(h.jet.thrust,0);
    assert.equal(h.deck.delivered,0);
  } finally {h.free()}
});

test('the hard pad redirects only downward exhaust in range',()=>{
  const jet=new PadJet();
  for (const [y,dir] of [[-1,-1],[1,1],[1,0],[5,-1]]) {
    jet.update([0,y,0],[dir?0:1,dir,0],1000);
    assert.equal(jet.thrust,0);
  }
  jet.update([2,1,3],[0,-1,0],1000);
  assert.ok(jet.sample(2,.3,4)[2]>0 && jet.sample(1,.3,3)[0]<0);
  assert.deepEqual(jet.sample(2,.3,10),[0,0,0]);
  assert.deepEqual(jet.sample(2,2,4),[0,0,0]);
});
