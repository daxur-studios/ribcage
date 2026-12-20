import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { CommandBatch } from '../src/commands.ts';
import { Harbour, type Trial } from '../src/harbour-scene.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

function run(mode: Trial, strength: number) {
  const h = new Harbour(core,mode,strength);
  try {
    let peak = 0, early = 0, wave = 0;
    const roofs = h.bodies.filter(b => b.kind === 'roof');
    const cars = h.bodies.filter(b => b.kind === 'car');
    for (let i = 0; i < 720; i++) {
      h.step();
      for (const car of cars) peak = Math.max(peak,h.centreOf(car)[1]);
      if (i === 179) early = h.lost;
      if (mode === 'Storm') wave = Math.max(wave,h.world.waterSample(0,-20).height+1.4);
      if (mode === 'Sailboat') assert.ok(h.p[25] > .5 && h.p[37] < -.5);
    }
    assert.ok(h.p.every(Number.isFinite));
    for (const r of roofs.filter(r => r.reinforced)) assert.ok(r.ties.every(i => !h.broken.has(i)));
    const moved = cars.map(c => Math.abs(h.centreOf(c)[0]-c.origin[0]));
    return {peak,early,wave,moved,lost:h.lost,broken:h.broken.size,pos:h.centreOf(h.bodies[0]),hash:h.world.stateHash};
  } finally { h.world.free(); }
}

test('calm and weak passes leave every fixing intact', () => {
  for (const mode of ['Tornado','Storm'] as const) for (const s of [0,.2]) {
    const result = run(mode,s);
    assert.equal(result.broken,0);
    assert.ok(result.moved.every(x => x < .1));
  }
});

test('the harbour samples the core vortex once, including the moving eye and outer edge', () => {
  const h = new Harbour(core, 'Tornado', 1, true);
  try {
    for (let i = 0; i < 120; i++) {
      const x = h.centre;
      assert.deepEqual(h.world.windAt(x, 8, 0), [0, 78 * .7, 0]);
      assert.deepEqual(h.wind(x + 8, 8, 0), h.world.windAt(x + 8, 8, 0));
      assert.equal(h.wind(x + 8, 8, 0)[2], 78);
      assert.deepEqual(h.wind(x, 8, 28), [0, 0, 0]);
      h.step();
    }
  } finally { h.world.free(); }
});

test('the moving vortex breaks ties in sequence, lofts cars and repeats', () => {
  const a = run('Tornado',1);
  assert.ok(a.early > 0 && a.early < 8 && a.lost === 8);
  assert.ok(a.peak > 3 && a.moved.every(x => x > 2));
  assert.deepEqual(run('Tornado',1),a);
});

test('coastal gusts pull roofs off while prescribed waves pass the shore', () => {
  const a = run('Storm',1);
  assert.ok(a.lost > 0 && a.wave > .5 && a.moved.some(x => x > 1));
});

test('a passing vortex loads the sail while the submerged keel sees still water', () => {
  const h = new Harbour(core, 'Sailboat', 0);
  try {
    const b = new CommandBatch();
    b.setVortex({base: [-8, 0, 0], radius: 28, speed: 12, east: 10});
    assert.equal(h.world.apply(b).rejected, 0);
    const air = h.world.windAt(0, 2.5, 0);
    h.step();
    const {flow, force} = h.world.aero();
    assert.deepEqual(Array.from(flow.slice(0, 3)), air);
    assert.ok(Math.hypot(...force.slice(0, 3)) > 1);
    assert.equal(Math.hypot(...force.slice(3)), 0);
  } finally { h.world.free(); }
});

test('the sealed boat crosses the wind and stays afloat without a motor', () => {
  assert.ok(Math.abs(run('Sailboat',0).pos[0]) < .05);
  const [x,y,z] = run('Sailboat',1).pos;
  assert.ok(x > 15 && Math.abs(z) < x/2 && y > 0);
});

test('the envelope rises in still air and drifts in wind', () => {
  const [x,y] = run('Airship',0).pos;
  assert.ok(Math.abs(x) < .01 && y > 30);
  const [east,height] = run('Airship',1).pos;
  assert.ok(east > 40 && height > 30);
});

function street(mode:'Tornado'|'Storm'|'Hurricane', strength:number) {
  const h=new Harbour(core,mode,strength,true), site=h.street!;
  try {
    const track=[];
    assert.equal(h.world.nodeCount,24); // three cars only
    let height=0;
    for (let i=0;i<720;i++) {
      h.step();
      for (const p of h.bodies) if (p.kind==='car') height=Math.max(height,h.centreOf(p)[1]);
      if (i%60===59) track.push([h.lost,site.wallsLost,h.world.stateHash]);
    }
    assert.ok(h.p.every(Number.isFinite));
    assert.ok(h.bodies.filter(p=>p.reinforced).every(p=>p.start===-1));
    assert.equal(h.world.nodeCount,24+8*(site.wallsLost+h.lost));
    if (mode==='Tornado') assert.equal(site.tested,0); // out of range again
    return {walls:site.wallsLost, unsupported:site.unsupported, roofs:h.lost,
      wet:h.wet.size, travel:h.travel, height, track};
  } finally { h.world.free(); }
}

test('hurricane wind reverses through a calm eye while the incoming sea persists',()=>{
  const h=new Harbour(core,'Hurricane',1,true);
  try {
    const advance=(tick:number)=>{
      while (h.tick<tick) h.step();
      return h.world.windAt(0,6,0);
    };
    assert.ok(advance(240)[2]>45);
    assert.ok(h.onshore>.6 && h.offshore===0);
    assert.ok(Math.hypot(...advance(360))<1e-8);
    const first=h.street!.wallsLost;
    assert.ok(first>0 && h.lost===8 && h.onshore>.5);
    assert.ok(Math.hypot(...h.world.waterSample(0,-30).velocity)>.1);
    assert.ok(advance(480)[2]<-45);
    assert.ok(h.offshore>.5 && h.onshore>.2);
    assert.ok(h.street!.wallsLost>first);
    advance(720);
    assert.ok(h.wet.size>0);
  } finally { h.world.free(); }
});

test('the hurricane repeats, spares reinforced houses and scales down to still water',()=>{
  const a=street('Hurricane',1);
  assert.deepEqual(street('Hurricane',1),a);
  const weak=street('Hurricane',.2);
  assert.equal(weak.walls+weak.roofs,0);
  const calm=new Harbour(core,'Hurricane',0,true);
  try {
    for (let i=0;i<720;i++) calm.step();
    assert.equal(calm.world.waterSample(0,-30).height,-1.4);
    assert.equal(calm.onshore+calm.offshore+calm.lost+calm.street!.wallsLost,0);
  } finally { calm.world.free(); }
});

test('standing walls shelter the interior until they fail, in either direction',()=>{
  for (const sign of [-1,1]) {
    const h=new Harbour(core,'Tornado',0,true), site=h.street!;
    try {
      const probe=()=>site.sheltered(-20,1,-7,[0,0,sign*50])[2]*sign;
      assert.ok(probe()<25);
      // Only load one wall. Losing its support releases the roof as well.
      const p=site.houses[0].panels[sign>0?0:1];
      const load=(speed:number)=>site.load((x,y,z)=>
        x===p.origin[0] && z===p.origin[2] ? [0,0,sign*speed] : [0,0,0]);
      for (let i=0;i<600;i++) assert.equal(load(40),0);
      assert.equal(load(50),2);
      assert.equal(site.unsupported,1);
      assert.equal(probe(),50);
      assert.equal(load(50),0);
    } finally { h.world.free(); }
  }
});

test('shelter cells match all standing walls across wind reversals and demolition',()=>{
  const h=new Harbour(core,'Hurricane',1,true), site=h.street!;
  try {
    function check() {
      for (const x of [-31.5,-25,-22.5,-18,-3.5,0,4.5,13.5,22.5,25,31.5]) {
        for (const z of [-13.5,-9,-7,-4.5,0,4.5,7,9,13.5]) {
          for (const u of [-12,0,12]) for (const w of [-5,0,5]) {
            const speed=Math.hypot(u,w);
            let distance=9;
            for (const p of site.pieces) {
              if (p.kind!=='wall' || p.start>=0) continue;
              const alongZ=p.size[0]>p.size[2], normal=alongZ?w:u;
              if (!normal) continue;
              const t=(alongZ?z-p.origin[2]:x-p.origin[0])/normal;
              const offset=alongZ?x-t*u-p.origin[0]:z-t*w-p.origin[2];
              if (t>0 && Math.abs(offset)<=p.size[alongZ?0:2]/2) distance=Math.min(distance,t*speed);
            }
            const scale=.25+distance/12;
            assert.deepEqual(site.sheltered(x,1,z,[u,2,w]),[u*scale,2,w*scale]);
          }
        }
      }
    }
    check();
    assert.ok(site.load(()=>[60,0,-60])>0);
    check();
  } finally { h.world.free(); }
});

test('weak winds leave the fracture street intact, full gusts damage it',()=>{
  for (const mode of ['Tornado','Storm'] as const) for (const strength of [0,.2]) {
    const a=street(mode,strength);
    assert.equal(a.walls+a.roofs,0);
    assert.ok(a.travel<.1);
  }
  const storm=street('Storm',1);
  assert.ok(storm.walls>0 && storm.walls<32 && storm.roofs>0 && storm.travel>1);
});

test('vortex tears walls and roofs free in sequence, with repeatable debris and car motion',()=>{
  const a=street('Tornado',1);
  assert.ok(a.track[2][1]>0 && a.track[2][1]<a.walls);
  assert.equal(a.walls,32);
  assert.equal(a.roofs,8);
  assert.ok(a.unsupported>0 && a.unsupported<a.roofs);
  assert.ok(a.wet>0 && a.height>2 && a.travel>10);
  assert.deepEqual(street('Tornado',1),a);
});

test('the town visits nearby plots in order, including a wall just inside the wind radius',()=>{
  const h=new Harbour(core,'Tornado',1,{town:true}), site=h.street!;
  try {
    assert.equal(site.houses.length,200);
    assert.equal(site.pieces.length,1003);
    const checked:number[]=[];
    // The eye is 30 m from the first column. Its east wall is in range.
    site.load((x,y,z)=>{
      if (z===-7 && y===1.7) checked.push(x);
      return [0,0,0];
    },-60);
    assert.deepEqual(checked,[-90,-80,-70,-60,-50,-40,-30].flatMap(x=>[x-3.35,x+3.35]));
    assert.equal(site.tested,105);
    site.load(()=>assert.fail('distant source sampled a panel'),1000);
    assert.equal(site.tested,0);
    // Global flow must still reach every plot.
    site.load(()=>[0,0,0]);
    assert.equal(site.tested,1000);
  } finally { h.world.free(); }
});

test('a sleeping town matches every release and physics tick of an exhaustive wind pass',()=>{
  const cp=new Checkpoints(3,'town wind strengths');
  for (const strength of [0,.2,1]) {
    const local=new Harbour(core,'Tornado',strength,{town:true});
    const all=new Harbour(core,'Tornado',strength,{town:true,alwaysSample:true});
    try {
      const a=local.street!, b=all.street!;
      let previous=3;
      for (let i=0;i<720;i++) {
        local.step();
        all.step();
        heartbeat(local.tick/60);
        assert.equal(local.world.stateHash,all.world.stateHash);
        assert.equal(a.moving.length,b.moving.length);
        for (;previous<a.moving.length;previous++) {
          assert.deepEqual(a.moving[previous],b.moving[previous]);
        }
        assert.ok(a.tested<=(strength ? 105 : 0));
        assert.ok(b.tested>=1000-(b.moving.length-3));
      }
      assert.equal(local.travel,all.travel);
      assert.equal(local.wet.size,all.wet.size);
      if (strength===1) {
        assert.ok(a.wallsLost>32 && local.lost>8 && local.travel>1);
        assert.ok(a.moving.every(p=>Math.abs(p.origin[2])<=28 && !p.reinforced));
      } else assert.equal(local.world.nodeCount,24);
      cp.next(strength*100+'%');
    } finally { local.world.free(); all.world.free(); }
  }
});
