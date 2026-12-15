import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Core } from '../src/core.ts';
import { FractureCity } from '../src/fracture.ts';
import { CityWave, sweepCity } from '../src/city-waves.ts';
import { PlotIndex, intactHulls } from '../src/city-contacts.ts';
import { ImpactScene, building, district, type Setup } from '../src/impact-scene.ts';
import { structure, type Vec } from '../src/structures.ts';
import { CommandBatch } from '../src/commands.ts';
import { World } from '../src/world.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const setup:Setup = {source:'meteor',scale:'medium',district:'skyline',detail:'adaptive'};

function release(city:FractureCity, id:number, member:number, wave:Vec) {
  const p = city.sites[id].model.parts[member];
  assert.ok(city.receive(id,[{member,shape:p.solid!,point:p.center,normal:[-1,0,0],
    wave,radius:1,fraction:1,speed:100,impulse:20000}]));
  return city.damaged.get(id)!;
}

test('three villas block outgoing quarters at the surviving half and the next plot, including a turn',()=>{
  const model = building(0,1);
  for (const turn of [false,true]) {
    const city = new FractureCity(core,[0,10,20].map((x,i)=>({x,z:0,turn:i===1 && turn,model})),{sharedSpace:true});
    try {
      const a = release(city,0,1,[20,4,0]);
      const c = release(city,2,0,[20,4,0]);
      let farthest = 0;
      for (let t=0;t<60;t++) {
        city.step();
        for (let j=0;j<24;j+=3) {
          // A corner tipping above the roof is free to overhang it.
          if (a.positions![25+j]<4) farthest = Math.max(farthest,a.positions![24+j]);
          assert.ok(c.positions![j]<.04,'local half was crossed');
        }
      }
      const face = turn ? 7 : 6.8;
      // A fast corner can turn around between samples. Allow one tick
      // short of the wall, but only four centimetres inside it.
      assert.ok(farthest>=face-20/60 && farthest<=face+.04,String(farthest));
      assert.ok(!city.damaged.has(1),'brushing a facade should not activate its whole plot');
    } finally {for (const id of city.damaged.keys()) city.reset(id);}
  }
});

test('two released villa quarters meet across plots and cannot swap sides',()=>{
  const model = building(0,1);
  const city = new FractureCity(core,[0,10].map(x=>({x,z:0,turn:false,model})),{sharedSpace:true});
  try {
    const a = release(city,0,1,[18,4,0]);
    const b = release(city,1,0,[-18,4,0]);
    let nearest = Infinity;
    for (let t=0;t<60;t++) {
      city.step();
      const gap = 10+b.positions![0]-a.positions![27];
      nearest = Math.min(nearest,gap);
    }
    assert.ok(Math.abs(nearest)<.08,String(nearest));
  } finally {city.reset(0);city.reset(1);}
});

test('a grounded piece sleeps independently while its neighbour stays airborne',()=>{
  const model = building(0,1);
  const city = new FractureCity(core,[{x:0,z:0,turn:false,model}],{sharedSpace:true});
  try {
    const r = release(city,0,0,[0,0,0]);
    release(city,0,3,[6,8,6]);
    for (let t=0;t<35;t++) city.step();
    assert.equal(r.sleepingPieces,1);
    const pose = r.positions!.slice(0,24);
    const height = r.positions![73];
    for (let t=0;t<30;t++) {
      city.step();
      assert.equal(r.sleepingPieces,1);
      assert.deepEqual(r.positions!.slice(0,24),pose);
    }
    assert.ok(height>2 && r.positions![73]<height);
  } finally {city.reset(0);}
});

test('an incoming piece wakes sleeping rubble across plots on contact',()=>{
  const model = building(0,1);
  const city = new FractureCity(core,[0,10].map(x=>({x,z:0,turn:false,model})),{sharedSpace:true});
  try {
    const b = release(city,1,0,[0,0,0]);
    for (let t=0;t<35;t++) city.step();
    assert.equal(b.sleepingPieces,1);
    const a = release(city,0,1,[18,4,0]);
    for (let t=0;t<30 && b.sleepingPieces;t++) city.step();
    assert.ok(b.world && !b.finished);
    assert.equal(b.sleepingPieces,0);
    assert.ok(a.positions![27]>6.3 && a.positions![27]<6.95);
  } finally {city.reset(0);city.reset(1);}
});

test('removing the floor wakes a piece resting on it',()=>{
  const city = new FractureCity(core,[{x:0,z:0,turn:false,model:building(2,1)}],{sharedSpace:true});
  try {
    const r = release(city,0,2,[0,0,0]);
    for (let t=0;t<35;t++) city.step();
    assert.equal(r.sleepingPieces,1);
    release(city,0,0,[-15,1,0]);
    assert.equal(r.sleepingPieces,0);
    // The departing floor tips the top section up before it clears.
    for (let t=0;t<75;t++) city.step();
    assert.ok(r.positions![49]<4.5);
  } finally {city.reset(0);}
});

test('retired rubble only submits nearby hulls, in plot and member order, until reset',()=>{
  const model = building(0,1);
  const sites = [0,10].map(x=>({x,z:0,turn:false,model}));
  const index = new PlotIndex(sites);
  const [a,b,c] = intactHulls(model);
  const far = {...b,xyz:b.xyz.map((x,i)=>i%3===0 ? x+30 : x)};
  const near = {...b,xyz:b.xyz.map((x,i)=>i%3===0 ? x-10 : x)};
  index.settle(0,sites[0],[a,far,c]);
  index.settle(1,sites[1],[near]);
  function query() {
    const found = new Set<number>();
    index.query(0,sites[0],a.xyz,0,8,found);
    return index.ordered(found).flatMap(key=>index.pile(key)?.hulls ?? []);
  }
  assert.deepEqual(query(),[near,a,c]);
  index.forget(0);
  assert.deepEqual(query(),[near]);
  index.forget(1);
  assert.deepEqual(query(),[]);
});

test('a retired section still blocks later debris without waking its plot',()=>{
  const model = building(0,1);
  const city = new FractureCity(core,[0,10].map(x=>({x,z:0,turn:false,model})),{sharedSpace:true});
  try {
    const b = release(city,1,0,[0,0,0]);
    for (let t=0;t<370 && city.active.size;t++) city.step();
    assert.ok(b.finished && !b.world);
    const before = b.positions!.slice();
    const a = release(city,0,1,[18,4,0]);
    let farthest = 0;
    for (let t=0;t<55;t++) {
      city.step();
      farthest = Math.max(farthest,a.positions![27]);
    }
    assert.ok(farthest>6 && farthest<6.95,String(farthest));
    assert.deepEqual(b.positions,before);
    assert.ok(!b.world);
  } finally {city.reset(0);city.reset(1);}
});

test('adaptive cut faces stay outside the attached half on the release tick',()=>{
  const sim = new ImpactScene(core,{...setup,district:'villas'});
  let checked = 0;
  try {
    for (let t=0;t<75;t++) {
      sim.step();
      for (const r of sim.city.damaged.values()) {
        for (const f of r.fragments) {
          if (f.anchored) continue;
          for (const [member] of r.remaining) {
            if (r.split.has(member)) continue;
            const p = r.model.parts[member];
            for (let j=0;j<f.shape.vertices.length;j++) {
              const k = (f.first+j)*3;
              const depth = Math.min(...p.center.map((x,i)=>p.size[i]/2-Math.abs(r.positions![k+i]-x)));
              assert.ok(depth<.05,`tick ${sim.tick}, embedded by ${depth} m`);
              checked++;
            }
          }
        }
      }
    }
    assert.ok(checked>0);
  } finally {sim.dispose();}
});

test('falling tower masonry transfers a solved landing to a neighbouring villa',()=>{
  const city = new FractureCity(core,[{x:0,z:0,turn:false,model:building(4,1)},
    {x:10,z:0,turn:true,model:building(0,1)}],{sharedSpace:true});
  try {
    // Lift clear of the lower floor before falling onto the next roof.
    release(city,0,7,[6,3,0]);
    for (let i=0;i<115;i++) city.step();
    assert.ok(city.damaged.get(1)?.rows.some((d,i)=>i%8===5 && d>0));
  } finally {city.reset(0);city.reset(1);}
});

test('a core explosion reaches local solids once, at their own distance, inside the cutoff',()=>{
  const w = new World(core);
  const model = building(0,1);
  const city = new FractureCity(core,[10,20,31].map((x,i)=>({x,z:0,turn:i===0,model})));
  try {
    const batch = new CommandBatch();
    batch.blast(0,0,0,600,24);
    assert.equal(w.apply(batch).rejected,0);
    w.step();
    const wave = new CityWave(city,core.blasts(w.host)[0]);
    for (let i=0;i<8;i++) wave.advance(city);
    assert.equal(city.damaged.size,0);
    for (let i=0;i<6;i++) wave.advance(city);
    assert.deepEqual([...city.damaged.keys()],[0]);
    const first = city.damaged.get(0)!;
    assert.equal(first.loose.size,4);
    assert.equal(first.movingPieces,4);
    assert.equal(first.fragments.length,0);
    const rows = first.rows.slice();
    while (!wave.done) wave.advance(city);
    assert.deepEqual(first.rows,rows);
    assert.deepEqual([...city.damaged.keys()],[0,1]);
    assert.equal(wave.arrivals.size,0);
  } finally {
    for (const id of city.damaged.keys()) city.reset(id);
    w.free();
  }
});

test('a real villa accepts the same event and a swept rock can hit its roof',()=>{
  const city = new FractureCity(core,[{x:5,z:3,turn:true,model:structure('villa')}]);
  const w = new World(core);
  try {
    const contact = sweepCity(city,[5,10,3],[0,-12,0],.5,150);
    assert.ok(contact);
    assert.ok(contact.hit.point[1]>2);
    assert.equal(sweepCity(city,[14,10,3],[0,-12,0],.5,150),undefined);
    const batch = new CommandBatch();
    batch.blast(0,1,3,90,5);
    w.apply(batch);
    w.step();
    const wave = new CityWave(city,core.blasts(w.host)[0]);
    while (!wave.done) wave.advance(city);
    assert.ok(city.damaged.get(0)!.split.size>0);
  } finally {city.reset(0); w.free();}
});

test('unsupported upper sections drop when a middle section fails, the other side remains seated',()=>{
  const city = new FractureCity(core,[{x:0,z:0,turn:false,model:building(5,1)}]);
  try {
    const contact = sweepCity(city,[-7,12,0],[8,0,0],.55,300);
    assert.ok(contact);
    assert.equal(contact.hit.member,4);
    city.receive(0,[contact.hit]);
    const r = city.damaged.get(0)!;
    assert.equal(r.pendingCollapse,2);
    for (let i=0;i<30;i++) city.step();
    assert.deepEqual([...r.loose],[4,6,8]);
    assert.ok(r.positions![8*24+1]<20);
    assert.equal(r.positions![9*24+1],20);
  } finally {city.reset(0);}
});

test('resolution depends on the scene and target, with four whole pieces per coarse villa',()=>{
  const sites = district({...setup,district:'city'},[0,0,0]);
  assert.equal(sites.length,224);
  assert.equal(sites.filter(s=>s.model.maxPieces===4).length,3);
  for (const s of sites) if (s.model.kind==='villa') assert.equal(s.model.parts.length,4);
  const fine = district({...setup,detail:'fine'},[0,0,0]);
  assert.ok(fine.every(s=>s.model.maxPieces===4));
});

test('meteor hits before the wave, ejecta strike other plots and two runs match through settling',()=>{
  function run() {
    const sim = new ImpactScene(core,{...setup,district:'villas',scale:'small'});
    const hash = createHash('sha256');
    try {
      while (!sim.done && sim.tick<900) {
        sim.step();
        if (sim.tick===30) assert.equal(sim.explosions,0);
        if (sim.tick===65) assert.equal(sim.explosions,1);
        hash.update(JSON.stringify([sim.tick,sim.stones,sim.explosions,sim.ejectaHits]));
        for (const [id,r] of sim.city.damaged) {
          hash.update(String(id)+':'+String(r.world?.stateHash)+':'+r.sleepingPieces);
          hash.update(r.rows);
          if (r.positions) hash.update(r.positions);
        }
      }
      assert.ok(sim.done);
      assert.equal(sim.city.active.size,0);
      assert.ok(sim.ejectaHits>0);
      assert.ok([...sim.city.damaged.values()].some(r=>r.split.size || r.loose.size));
      return hash.digest('hex');
    } finally {sim.dispose();}
  }
  assert.equal(run(),run());
});

test('falling ejecta alone can break a rooftop outside the wave',()=>{
  const sim = new ImpactScene(core,{...setup,source:'burst',scale:'small',district:'villas',detail:'coarse'});
  try {
    for (let i=0;i<30;i++) sim.step();
    assert.equal(sim.waves.length,0);
    assert.ok(!sim.city.damaged.has(0));
    const {x,z} = sim.city.sites[0];
    sim.stones.push({pos:[x+1.5,6,z+1.5],velocity:[0,-23,0],radius:.9,meteor:false});
    for (let i=0;i<6;i++) sim.step();
    assert.ok(sim.ejectaHits>0);
    assert.deepEqual([...sim.city.damaged.get(0)!.loose],[3]);
  } finally {sim.dispose();}
});

test('eruptions send successive fronts and falling rock, a larger burst breaks more sites',()=>{
  function play(source:'burst'|'volcano',scale:'small'|'large') {
    const sim = new ImpactScene(core,{...setup,district:'villas',detail:'coarse',source,scale});
    try {
      for (let i=0;i<110;i++) sim.step();
      assert.equal(sim.explosions,source==='volcano'?3:1);
      assert.ok(sim.stones.length>0);
      return [...sim.city.damaged.values()].filter(r=>r.loose.size).length;
    } finally {sim.dispose();}
  }
  assert.ok(play('volcano','small')>0);
  assert.ok(play('burst','large')>play('burst','small'));
});
