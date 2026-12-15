import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { defaultRock, FractureCity, Ruin } from '../src/fracture.ts';
import type { Member, Structure, Vec } from '../src/structures.ts';
import { CollapseMeter, FracturePlayback } from '../src/fracture-playback.ts';
import { buildVilla } from '../src/villa.ts';
import { corner, openFort } from '../src/fort.ts';
import { town, structure } from '../src/structures.ts';
import { containsPoint, memberSolid, sweepSphere, solidSize, splitSolid } from '../src/split-solid.ts';
import { bearing, connect, socket } from '../src/bearings.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(
  new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

function finish(ruin: Ruin, limit = 1200) {
  for (let t = 0; t < limit && !ruin.finished; t++) {
    ruin.step();
    if (ruin.model.kind==='fort') heartbeat(ruin.age/60);
    // A deck can pass through a wall during a fire and still finish
    // clear of it. Sample the fall as well as the final pile.
    if (ruin.model.kind==='villa' && ruin.fragments.length && ruin.age%15===0) checkClearance(ruin);
  }
  assert.ok(ruin.finished);
  assert.equal(ruin.world, undefined);
  assert.ok(ruin.positions?.every(Number.isFinite));
}

function center(r: Ruin, i: number, axis: number) {
  let x = 0;
  for (let c = 0; c < 8; c++) x += r.positions![(i * 8 + c) * 3 + axis] / 8;
  return x;
}

// Check the visible corners, undoing the same inset as the renderer.
function checkClearance(r: Ruin) {
  const pos = r.positions!;
  const standing = r.model.parts.filter((p,i) => p.role!=='floor' && !r.rows[i*8+7]);
  let depth = 0;
  for (const f of r.fragments) {
    if (f.anchored) continue;
    const pts = f.shape.vertices.map((_,i) => pos.subarray((f.first+i)*3,(f.first+i+1)*3));
    const mean = [0,1,2].map(k => pts.reduce((sum,v)=>sum+v[k],0)/pts.length);
    for (const v of pts) {
      const point = mean.map((x,k)=>x+(v[k]-x)/f.scale);
      depth = Math.max(depth,-point[1]);
      for (const p of standing) {
        const [x,y,z] = point.map((u,k)=>u-p.center[k]);
        const half = p.size.map(s=>s/2);
        if (p.taper) {
          const [width,k] = p.taper;
          half[k] -= (half[k]-width/2)*(.5+y/p.size[1]);
        }
        const dy = p.pitch ? y-x*p.pitch[0]-z*p.pitch[1] : y;
        depth = Math.max(depth,Math.min(half[0]-Math.abs(x),half[1]-dy,
          half[1]+dy-(p.basePitch ?? 0)*z,half[2]-Math.abs(z)));
      }
    }
  }
  assert.ok(depth < .03,`shard intrudes by ${depth} m at step ${r.age}`);
}

test('four shared templates carry their weight and reject invalid support graphs', () => {
  const sites = town();
  assert.equal(sites.length, 1156);
  assert.equal(sites.filter(s => s.model.kind === 'villa').length, 896);
  assert.equal(sites.filter(s => s.model.kind === 'hall').length, 128);
  const models = new Set(sites.map(s => s.model));
  assert.equal(models.size, 4);
  for (const m of models) {
    const copy = m.rows.slice();
    core.resolveSupports(copy);
    assert.deepEqual(copy, m.rows);
    copy[3] = 1;
    assert.throws(() => core.resolveSupports(copy), /Invalid support/);
  }
});

test('villa roof solids meet their bearings without starting inside other members', () => {
  for (const params of [{},{bay:2,depth:3.4,height:2.9,slope:.38},{bay:3,depth:5,height:2.9,slope:.6}]) {
    const {parts} = buildVilla(params);
    const world = parts.map(p=>p.solid!.vertices.map(v=>v.map((x,k)=>x+p.center[k])));
    for (const [i,p] of parts.entries()) {
      if (!p.pitch) continue;
      // A separating plane proves clearance, even if a thin plate cuts
      // through a deck without containing any of its eight corners.
      const [a,b] = p.pitch;
      const axes = [[1,0,0],[0,1,0],[0,0,1],[-a,1,-b]];
      for (const [j,q] of parts.entries()) {
        if (i===j) continue;
        const gap = Math.max(...axes.map(([x,y,z])=>{
          const project = ([u,v,w]: number[])=>x*u+y*v+z*w;
          const l = world[i].map(project), r = world[j].map(project);
          return Math.max(Math.min(...l)-Math.max(...r),Math.min(...r)-Math.max(...l));
        }));
        assert.ok(gap>=-1e-8,`deck ${i} overlaps ${q.role} ${j} by ${-gap}`);
        if (p.supports.includes(j) || q.role==='chimney' && q.supports.includes(i)) {
          assert.ok(Math.abs(gap)<1e-8,'deck must touch its plate, ridge and chimney');
        }
      }
    }
  }
});

test('villa openings stay clear and split gables and sloped decks retain the design volume', () => {
  for (const bay of [2,2.16,3]) {
    const {parts} = buildVilla({bay});
    assert.ok(parts.every((p,i) => p.supports.every(j => j<i) && p.solid!.volume>0));
    for (const [x,y,z] of [[0,1,.82],[bay,1,.82],[bay/2,1,-.9],[bay,1.4,1+bay-.18]]) {
      assert.ok(!parts.some(p => p.center.every((v,k) => Math.abs(v-[x,y,z][k])<p.size[k]/2)));
    }
    for (const p of parts.filter(p => p.pitch || p.taper)) {
      const shards = splitSolid(p,23,7,[0,0,0]);
      assert.equal(shards.length,7);
      assert.ok(Math.abs(shards.reduce((n,c) => n+c.volume,0)-p.solid!.volume)<1e-8);
      for (const v of p.solid!.vertices) assert.ok(shards.some(c=>c.vertices.includes(v)));
    }
  }
});

test('a burning door head releases the transom and the roof while masonry stays cool', () => {
  const m = structure('villa');
  const r = new Ruin(core,m,'fire');
  try {
    // The fire can cross several rooms before the last debris retires.
    finish(r,1500);
    checkClearance(r);
    assert.ok(r.split.has(m.target));
    const transom = m.parts.findIndex(p => p.supports.includes(m.target));
    assert.ok(r.consumed.has(transom) || r.loose.has(transom));
    assert.ok(m.parts.every((p,i) => p.material !== 'stone' || !r.rows[i*8+5]));
    assert.ok(m.parts.every((p,i) => p.role !== 'pier' || !r.rows[i*8+7]));
    const roof = m.parts.findIndex(p => p.pitch && p.center[0]===0 && p.center[2]>0);
    const chips = r.fragments.filter(f => f.parent===roof);
    assert.equal(chips.length,3);
    assert.ok(chips.some(f => r.positions![f.first*3+1] < m.parts[roof].center[1]-.25));
    assert.ok(m.parts.every((p,i) => !p.pitch || r.split.has(i)));
    let next = m.parts.length*8;
    for (const f of r.fragments) {
      assert.equal(f.first,next);
      next += f.shape.vertices.length;
    }
    assert.equal(r.positions!.length,next*3);
  } finally { r.dispose(); }
});

test('impact splits a jamb, deck or lintel and leaves the opposite wing standing', () => {
  const m = structure('villa');
  const wall = m.parts.findIndex(p => p.role==='wall' && p.center[2]>2.9 && !p.finish);
  const roof = m.parts.findIndex(p => p.pitch && p.center[0]<0 && p.center[2]>0);
  for (const i of [m.target,wall,roof]) {
    const [x,y,z] = m.parts[i].center;
    const r = new Ruin(core,m,'rock',i,i===m.target ? undefined : i===wall ?
      {point:[x,y,z+.18],outward:[0,0,1]} : {point:[x,y+.09,z],outward:[0,1,0]});
    try {
      finish(r);
      checkClearance(r);
      assert.ok(r.split.has(i),'expected '+i+' split, got '+[...r.split]);
      assert.ok(r.fragments.some(f => f.parent===i && !f.anchored));
      if (i===wall) assert.equal([...r.split].filter(j => m.parts[j].role==='roof').length,2);
      assert.ok(m.parts.every((p,j) => (i===wall ? p.center[0]>0 : p.center[0]<1.5) || !r.rows[j*8+7]));
    } finally { r.dispose(); }
  }
});

test('a projecting pier intercepts an oblique throw aimed at a villa wall', () => {
  const m = structure('villa');
  const wall = m.parts.findIndex(p => p.role==='wall' && p.center[2]>2.9 && !p.finish);
  const point: [number,number,number] = [1.77,1,3.16];
  const ray = [-8.6,7.2,10.2].map((v,k)=>v-point[k]);
  const outward = ray.map(v=>v/Math.hypot(...ray)) as [number,number,number];
  const r = new Ruin(core,m,'rock',wall,{point,outward});
  try {
    for (let i=0;i<30 && !r.impact;i++) r.step();
    const i = r.contact!.member;
    assert.equal(m.parts[i].role,'pier');
    assert.ok(r.split.has(i));
    assert.equal(r.rows[wall*8+5],0);
  } finally { r.dispose(); }
});

test('fire weakens a post, overloads its partner and drops the roof without moving the stone', () => {
  const model = structure('hall');
  const r = new Ruin(core, model, 'fire');
  try {
    for (let i = 0; i < 100; i++) r.step();
    assert.ok(r.rows[model.target * 8 + 5] > 0);
    assert.equal(r.world, undefined);
    assert.ok(r.burning.size > 1);
    finish(r);
    assert.ok(r.consumed.has(model.target));
    assert.ok(r.split.has(model.target));
    assert.ok(r.fragments.some(f => f.charred && !f.anchored));
    const partner = model.parts.findIndex(p => p.role === 'post' && p.center[0] > 0 && p.center[2] > 0);
    assert.equal(r.rows[partner * 8 + 7], 3);
    assert.equal(r.rows[partner * 8 + 5], 0);
    for (const [i, p] of model.parts.entries()) {
      if (p.role === 'roof') {
        assert.ok(r.loose.has(i));
        assert.ok(center(r, i, 1) < p.center[1] - 1);
      }
      if (p.material === 'stone') {
        assert.equal(r.rows[i*8 + 5], 0);
        assert.equal(r.rows[i*8 + 7], 0);
        assert.ok(Math.abs(center(r,i,1) - p.center[1]) < 1e-6);
      }
    }
  } finally { r.dispose(); }
});

test('stone resists fire, touching timber spreads it and charred pickets fall', () => {
  const city = new FractureCity(core, town());
  const stone = city.sites.findIndex(s => s.model.kind === 'stone');
  const timber = city.sites.findIndex(s => s.model.kind === 'timber');
  assert.equal(city.start(stone, 'fire'), undefined);
  assert.equal(city.active.size, 0);
  const r = city.start(timber, 'fire')!;
  try {
    finish(r);
    assert.ok(r.loose.size >= 5);
    assert.ok([...r.loose].some(i => center(r, i, 1) < .6));
  } finally { city.reset(timber); }
});

test('seeded cuts conserve volume, close every edge and expose interior faces', () => {
  for (const kind of ['stone','timber','hall'] as const) {
    const m = structure(kind);
    const p = m.parts[m.target];
    const size = solidSize(p);
    for (let seed = 1; seed <= 12; seed++) {
      const pieces = splitSolid(p,seed,9,[.1,.1,.2]);
      assert.equal(pieces.length,9);
      assert.deepEqual(pieces,splitSolid(p,seed,9,[.1,.1,.2]));
      assert.notDeepEqual(pieces,splitSolid(p,seed,9,[-.1,-.1,.2]));
      const total = pieces.reduce((s,c) => s+c.volume,0);
      assert.ok(Math.abs(total - size[0]*size[1]*size[2]) < 1e-9);
      for (const c of pieces) {
        assert.ok(c.volume > 0 && c.center.every(Number.isFinite));
        assert.ok(c.faces.some(f => f.interior));
        const edges = new Set<string>();
        for (const {loop} of c.faces) {
          for (const [i,v] of loop.entries()) {
            const a = c.vertices.indexOf(v), b = c.vertices.indexOf(loop[(i+1)%loop.length]);
            if (!edges.delete(b+','+a)) edges.add(a+','+b);
          }
        }
        assert.equal(edges.size,0);
      }
    }
  }
});

test('a hit replaces the target with independent fragments and leaves attached broken edges', () => {
  for (const kind of ['stone','timber'] as const) {
    const m = structure(kind);
    const r = new Ruin(core, m, 'rock');
    try {
      r.step();
      assert.equal(r.loose.size, 0);
      assert.equal(r.fragments.length,0);
      finish(r);
      assert.ok(r.impact > 0 && r.split.has(m.target));
      assert.ok(!r.loose.has(m.target) && r.consumed.has(m.target));
      assert.ok(r.loose.size + r.consumed.size < m.parts.length / 2);
      assert.ok(r.split.size <= 7);
      const chips = r.fragments.filter(f => f.parent === m.target && !f.anchored);
      assert.ok(chips.length >= 3);
      const z = chips.map(f => r.positions![f.first*3+2]);
      assert.ok(Math.max(...z)-Math.min(...z) > 2);
      const stub = r.fragments.find(f => f.anchored)!;
      const ys = stub.shape.vertices.map((_,j) => r.positions![(stub.first+j)*3+1]);
      assert.ok(Math.abs(ys.reduce((s,y) => s+y,0)/ys.length - m.parts[stub.parent].center[1] -
        stub.shape.vertices.reduce((s,v) => s+v[1],0)/ys.length) < 1e-6);
      assert.equal(r.movingPieces,r.loose.size+r.fragments.filter(f => !f.anchored).length);
    } finally { r.dispose(); }
  }
});

test('moving the impact on a single stone changes its cuts and replaying it repeats them', () => {
  const m = structure('stone');
  function cuts(x: number) {
    const r = new Ruin(core,m,'rock',m.target,[x,2]);
    try {
      for (let i = 0; i < 30 && !r.impact; i++) r.step();
      assert.ok(r.split.has(m.target));
      return r.fragments.filter(f => f.parent === m.target).map(f => f.shape.vertices);
    } finally { r.dispose(); }
  }
  const left = cuts(-.22);
  assert.deepEqual(left,cuts(-.22));
  assert.notDeepEqual(left,cuts(.22));
});

test('normal playback keeps 60 steps per second through fracture, slow motion fills every frame', () => {
  const city = new FractureCity(core,town());
  const id = city.sites.findIndex(s => s.model.kind === 'stone');
  const clock = new FracturePlayback();
  const r = city.start(id,'rock')!;
  try {
    for (let i = 0; i < 60; i++) clock.advance(city,r,1000/60);
    assert.equal(r.age,60);
    const reference = r.positions!;
    const slow = city.start(id,'rock')!;
    clock.slow = true;
    for (let i = 0; i < 30 && !slow.fragments.length; i++) clock.advance(city,slow,1000/60);
    assert.equal(clock.positions(slow),slow.positions); // newly added vertices have no prior pose
    const start = slow.age;
    const n = slow.fragments.find(f => !f.anchored)!.first*3+2;
    const poses = new Set<number>();
    for (let i = 0; i < 30; i++) {
      assert.ok(clock.advance(city,slow,1000/60));
      poses.add(clock.positions(slow)![n]);
    }
    assert.equal(poses.size,30);
    assert.equal(slow.age-start,6);
    clock.slow = false;
    for (let i = slow.age; i < 60; i++) clock.advance(city,slow,1000/60);
    assert.equal(slow.age,60);
    assert.deepEqual(slow.positions,reference);
    assert.equal(clock.positions(city.start(id,'rock')),city.damaged.get(id)!.positions);
  } finally { city.reset(id); }
});

test('a stalled stress frame spreads catch-up across draws without skipping the impact', () => {
  const city = new FractureCity(core,town());
  const ids = city.sites.flatMap((s,i) => s.model.kind === 'villa' ? [i] : []).slice(0,2);
  const clock = new FracturePlayback();
  const ruins = ids.map(id => city.start(id,'rock')!);
  const reference = new Ruin(core,ruins[0].model,'rock');
  try {
    for (let i=0; i<13; i++) clock.advance(city,ruins[0],1000/60,true);
    // Six ticks of wall time in one draw, then four ordinary frames.
    for (const elapsed of [100,1000/60,1000/60,1000/60,1000/60]) {
      const before = ruins[0].age;
      clock.advance(city,ruins[0],elapsed,true);
      assert.equal(ruins[0].age-before,2);
      assert.equal(ruins[1].age,ruins[0].age);
    }
    for (let i=0; i<23; i++) reference.step();
    assert.ok(reference.fragments.length);
    for (const r of ruins) {
      assert.equal(r.age,23);
      assert.deepEqual(r.positions,reference.positions);
    }
    // Replacing both sites must discard time owed to the old collapse.
    clock.advance(city,ruins[0],100,true);
    for (const id of ids) city.reset(id);
    const fresh = ids.map(id => city.start(id,'rock')!);
    clock.advance(city,fresh[0],1000/60,true);
    assert.equal(fresh[0].age,1);
  } finally {
    reference.dispose();
    for (const id of ids) city.reset(id);
  }
});

test('stress meter retains a late collapse and distinguishes lost steps from lost frames', () => {
  const meter = new CollapseMeter();
  meter.frame(0, 100);
  for (let i = 1; i <= 200; i++) meter.frame(10, 100 + Math.floor(i * .6));
  assert.equal(meter.fps, 100);
  assert.equal(meter.hz, 60);
  for (let i = 1; i <= 40; i++) meter.frame(50, 220 + 2*i);
  assert.equal(meter.fps, 20);
  assert.equal(meter.hz, 40);
  for (let i = 1; i <= 300; i++) meter.frame(10, 300 + Math.floor(i * .6));
  assert.equal(meter.fps, 20);
  // The first 10 ms of recovery had no new step yet. The slowest
  // window therefore includes 80 steps over 2010 ms.
  assert.equal(meter.hz, 80000 / 2010);
  assert.equal(meter.worst, 50);
});

test('stress playback interpolates every visible wall independently on a shared clock', () => {
  const city = new FractureCity(core,town());
  const ids = city.sites.flatMap((s,i) => s.model.kind === 'stone' ? [i] : []).slice(0,4);
  const clock = new FracturePlayback();
  const ruins = ids.map((i,j) => city.start(i,'rock',undefined,[j*.07,2])!);
  try {
    for (let t = 0; t < 24; t++) clock.advance(city,ruins[0],1000/60,true);
    const from = ruins.map(r => r.positions!);
    clock.advance(city,ruins[0],25,true);
    ruins.forEach((r,i) => {
      assert.equal(r.age,25);
      assert.ok(r.fragments.length > 0);
      const pose = clock.positions(r)!;
      assert.notDeepEqual(pose,r.positions);
      assert.ok(pose.every((v,j) => Math.abs(v-(from[i][j]+r.positions![j])*.5) < 1e-10));
    });
    assert.equal(city.damaged.size,4);
  } finally { for (const i of ids) city.reset(i); }
});

test('simultaneous sites give the same result, retire and leave the other halls intact', () => {
  const city = new FractureCity(core, town());
  for (let i = 0; i < 60; i++) city.step();
  assert.equal(city.damaged.size, 0);
  const a = city.start(0, 'fire')!, b = city.start(8, 'fire')!;
  assert.equal(city.active.size, 2);
  for (let i = 0; i < 650; i++) city.step();
  assert.equal(city.active.size, 0);
  assert.equal(city.damaged.size, 2);
  assert.deepEqual(a.positions, b.positions);
  assert.equal(a.world, undefined);
  assert.equal(b.world, undefined);
  assert.ok(city.sites[1].model.rows.every((v, i) => i % 8 < 5 || v === 0));
  city.reset(0);
  assert.equal(city.damaged.size, 1);
  city.reset(1000);
});

test('fort gate fills a clear arch and burns away without carrying the stone gallery', () => {
  const closed=structure('fort'), open=openFort(closed);
  const gate=closed.parts.findIndex(p=>p.role==='gate');
  assert.deepEqual(closed.parts.slice(0,gate),open.parts.slice(0,gate));
  assert.equal(closed.parts.length,gate+8);
  assert.equal(open.parts.length,closed.parts.length);
  for (const m of [open,closed]) {
    const copy=m.rows.slice();
    core.resolveSupports(copy);
    assert.deepEqual(copy,m.rows);
  }
  let width=0;
  for (const [i,p] of closed.parts.entries()) {
    const vs=p.solid!.vertices;
    if (i<gate) {
      assert.ok(Math.abs(p.center[0])-p.size[0]/2>=2.2-1e-8 ||
        vs.every(v=>v[1]+p.center[1]>=3.2-1e-8),'clear opening through the entire depth');
    } else {
      assert.equal(p.role,'gate');
      const swung=open.parts[i];
      assert.ok(swung.solid!.vertices.every(v=>Math.abs(swung.center[0]+v[0])>=1.82-1e-8));
      assert.ok(Math.abs(swung.solid!.volume-p.solid!.volume)<1e-8);
      const arch=open.parts.find(q=>q.role==='arch' && q.center[0]===p.center[0])!;
      assert.equal(p.size[0],arch.size[0]);
      for (const k of [0,1]) {
        assert.ok(Math.abs(p.center[1]+vs[k+2][1]-arch.center[1]-arch.solid!.vertices[k][1])<1e-8);
      }
      width+=p.size[0];
    }
    if (!p.widths && !p.rises && !p.footprint) continue;
    const shards=splitSolid(p,1345,5,[0,0,0]);
    assert.ok(Math.abs(shards.reduce((vol,s)=>vol+s.volume,0)-p.solid!.volume)<1e-8);
  }
  assert.ok(Math.abs(width-4.4)<1e-8);
  const r=new Ruin(core,closed,'fire',gate+3);
  try {
    finish(r);
    assert.equal(r.burning.size,0);
    assert.equal(r.consumed.size,8);
    assert.ok(closed.parts.every((p,i)=>r.consumed.has(i)===(p.role==='gate') && !r.loose.has(i)));
  } finally {r.dispose();}
});

test('the gate can change pose on a damaged fort without replacing the ruin or repairing a broken leaf',()=>{
  const closed=structure('fort'), open=openFort(closed);
  const city=new FractureCity(core,[{model:closed,x:0,z:0,turn:false}]);
  const r=city.start(0,'rock')!;
  const aim={point:[0,2,2.7] as Vec,outward:[0,0,1] as Vec};
  try {
    assert.equal(city.repose(0,open),false,'no change in flight');
    land(r);
    const damage=r.rows.slice(), fragments=r.fragments.slice();
    assert.ok(city.repose(0,open));
    assert.equal(Ruin.preview(core,open,r,open.target,aim).contact,undefined);
    const side=Ruin.preview(core,open,r,open.target,{point:[2,2,4.6],outward:[0,0,1]});
    assert.equal(open.parts[side.contact!.member].role,'gate','open leaves still collide');
    assert.equal(city.start(0,'rock',open.target,aim),r);
    assert.equal(land(r),undefined);
    assert.ok(r.missed);
    finish(r);
    assert.ok(city.repose(0,closed));
    assert.deepEqual(r.rows,damage);
    assert.deepEqual(r.fragments,fragments);
    assert.equal(city.start(0,'rock',closed.target,aim),r);
    const hit=land(r)!;
    assert.equal(closed.parts[hit.member].role,'gate');
    assert.ok(r.split.has(hit.member));
    assert.equal(city.repose(0,open),false);
    assert.equal(city.sites[0].model,closed);
    assert.deepEqual(closed.rows,structure('fort').rows);
  } finally { city.reset(0); }
});

function land(r: Ruin) {
  for (let i=0; i<100 && !r.ready; i++) r.step();
  assert.ok(r.ready);
  heartbeat(r.age/60);
  return r.contact;
}

function releaseAll(r: Ruin) {
  for (let i=0; i<60 && r.pendingCollapse; i++) r.step();
  assert.equal(r.pendingCollapse,0);
}

function specimen(material: Member['material']='stone', size: Vec=[3,3,3]): Structure {
  const p: Member = {role:'block',material,center:[0,size[1]/2,0],size,
    weight:10,capacity:120,supports:[],required:0};
  p.solid = memberSolid(p);
  return {parts:[p],rows:Uint32Array.of(10,120,0,0,0,0,0,0),kind:'hall',target:0};
}

test('a dropped stone punches through timber only on a hard landing, independent of role',()=>{
  // A small burning side support releases a solid over a suspended panel.
  // The drop and panel share no links.
  for (const drop of [.2,4]) {
    const parts: Member[]=[];
    function block(center:Vec,size:Vec,material:Member['material'],weight:number,capacity:number,supports:number[]=[]) {
      const p:Member={role:'block',center,size,material,weight,capacity,supports,required:supports.length};
      p.solid=memberSolid(p);
      return parts.push(p)-1;
    }
    const ends=[-1,1].map(x=>block([x,.95,0],[.25,1.9,1],'stone',2,32));
    const panel=block([0,2,0],[2,.2,1.6],'wood',2,12,ends);
    const brace=block([0,2.4+drop,.7],[.4,.3,.2],'wood',1,13);
    const stone=block([0,2.4+drop,0],[.6,.6,1.2],'stone',12,32,[brace]);
    const rows=new Uint32Array(parts.length*8);
    parts.forEach((p,i)=>rows.set([p.weight,p.capacity,p.required,...p.supports.map(j=>j+1)],8*i));
    const r=new Ruin(core,{kind:'hall',target:brace,parts,rows},'fire');
    try {
      for (let t=0;t<24;t++) r.step();
      assert.ok(r.loose.has(stone));
      assert.equal(r.strength(panel),12);
      finish(r);
      assert.equal(r.contact,undefined);
      assert.ok(ends.every(i=>r.strength(i)===32));
      if (drop<1) {
        assert.equal(r.strength(panel),12,'resting weight must not accumulate impact damage');
        assert.equal(r.secondaryBreaks.length,0);
        assert.ok(Math.abs(center(r,stone,1)-2.4)<.02);
      } else {
        assert.deepEqual(r.secondaryBreaks.map(b=>[b.source,b.target]),[[stone,panel]]);
        assert.ok(r.consumed.has(panel) && r.fragments.some(f=>f.parent===panel && !f.anchored));
        assert.ok(center(r,stone,1)<1,'the detached panel no longer holds the stone up');
      }
    } finally { r.dispose(); }
  }
});

test('masonry breaks a surviving lower board after the original bastion impact',()=>{
  const m=structure('fort');
  const i=m.parts.findIndex(p=>p.role==='bastion' && p.center[0]===corner && p.center[2]>2.5 && p.center[1]===3.35);
  const rock={...defaultRock,radius:.61,mass:340*(.61/.46)**3};
  const r=new Ruin(core,m,'rock',i,undefined,rock);
  try {
    const direct=land(r), tick=r.age;
    const lower=m.parts.flatMap((p,j)=>p.fastened && p.center[0]===corner && p.center[1]<2 ? [j] : []);
    assert.equal(direct?.member,i);
    assert.ok(lower.length && lower.every(j=>r.strength(j)===m.parts[j].capacity));
    for (let t=0;t<100 && !r.secondaryBreaks.length;t++) r.step();
    const first=r.secondaryBreaks[0];
    assert.ok(first && first.tick>tick+30 && lower.includes(first.target));
    assert.equal(m.parts[first.source].material,'stone');
    assert.ok(r.consumed.has(first.target));
    assert.ok(lower.some(j=>r.strength(j)>0));
    assert.equal(r.contact,direct);
    assert.equal(r.impact,direct!.impulse);
  } finally { r.dispose(); }
});

test('a cut cap transmits support through intact faces but never across an exposed edge',()=>{
  // Two subdivisions on each side of one vertical cut. The lower left
  // and upper right pieces only share an edge after the others fall.
  const joint = {}, crosscut = {};
  function cube(x:number,y:number) {
    const s = specimen('stone',[1,1,1]).parts[0].solid!;
    for (const v of s.vertices) { v[0]+=x; v[1]+=y; }
    const side = s.faces[x<0 ? 1 : 0], end = s.faces[y<0 ? 3 : 2];
    side.interior = end.interior = true;
    side.joint = joint;
    end.joint = crosscut;
    return s;
  }
  const foot=cube(-.5,-.5), bridge=cube(.5,-.5), top=cube(.5,.5);
  const roots = new Set([foot]);
  connect([foot,top],roots);
  assert.ok(!roots.has(top));
  connect([foot,top,bridge],roots);
  assert.ok(roots.has(bridge) && roots.has(top));
});

test('a sloped villa roof retains only the length still seated on its cut eave',()=>{
  const {parts} = buildVilla();
  const deck = parts.find(p=>p.pitch && p.center[0]===0 && p.center[2]>0)!;
  const beam = parts[deck.supports[0]];
  const chips = splitSolid(beam,927,12,[0,0,0]);
  const fractions = chips.map(s=>bearing(deck,[deck.solid!],new Set(),beam,[s]));
  assert.ok(fractions.some(x=>x>0 && x<1));
  assert.ok(fractions.some(x=>x===0));
  assert.ok(Math.abs(fractions.reduce((a,b)=>a+b,0)-1)<1e-7);
  const roots = new Set<typeof chips[number]>();
  assert.equal(bearing(deck,[deck.solid!],roots,beam,[]),0);
  assert.equal(roots.size,0);
});

test('equal damage at different heights can spare, undermine or unseat a loaded wall',()=>{
  const m=structure('fort'), i=m.target;
  const [x,y]=m.parts[i].center;
  const radius=.61, rock={...defaultRock,radius,mass:defaultRock.mass*(radius/defaultRock.radius)**3};
  const original=m.rows.slice();
  let damage: number | undefined;
  for (const [dx,dy] of [[0,0],[0,-1],[-.5,1]]) {
    const r=new Ruin(core,m,'rock',i,[x+dx,y+dy],rock);
    try {
      assert.equal(land(r)?.member,i);
      damage ??= r.rows[i*8+5];
      assert.equal(r.rows[i*8+5],damage);
      assert.equal(r.rows[(i+1)*8+5],0,'no direct damage to the upper course');
      const causes=[i,i+1,i+2].map(j=>r.rows[j*8+7]);
      assert.deepEqual(causes,dy===0 ? [0,0,0] : dy<0 ? [3,2,2] : [0,3,2]);
      if (!dy) {
        assert.ok(r.strength(i+1)>0 && r.strength(i+1)<m.parts[i+1].capacity);
      } else {
        assert.ok(r.pendingCollapse>0);
        releaseAll(r);
        assert.ok(r.split.has(i+1) && !r.loose.has(i+1));
        const above=r.fragments.filter(f=>f.parent===i+1);
        assert.ok(above.length>1 && above.every(f=>!f.anchored));
        assert.equal(r.consumed.has(i),dy<0);
        assert.ok(m.parts[i+1].seams!.every(j=>r.rows[j*8+5]===Math.round(m.parts[j].capacity*.14)));
        const initial=above.map(f=>r.positions![f.first*3+1]);
        for (let t=0;t<25;t++) r.step();
        assert.ok(above.some((f,j)=>r.positions![f.first*3+1]<initial[j]-.05));
      }
      assert.deepEqual(m.rows,original);
    } finally { r.dispose(); }
  }
});

test('sweeps hit faces, edges and corners without filling the gaps outside them',()=>{
  const s = specimen('stone',[2,2,2]).parts[0].solid!;
  const cast = (x:number,y:number)=>sweepSphere(s,[x,y,5],[0,0,-12],.5);
  assert.deepEqual(cast(0,0)?.point,[0,0,1]);
  assert.deepEqual(cast(1.3,0)?.point,[1,0,1]);
  assert.deepEqual(cast(1.2,1.2)?.point,[1,1,1]);
  assert.ok(Math.abs(cast(1.3,0)!.fraction-.3)<1e-9);
  assert.equal(cast(1.4,1.4),undefined);
  assert.equal(cast(1.51,0),undefined);
  assert.equal(sweepSphere(s,[0,0,5],[0,0,5],.5),undefined);
});

test('material, volume, speed and mass change damage independently of the template and role',()=>{
  function impact(m:Structure,rock=defaultRock) {
    const r = new Ruin(core,m,'rock',0,undefined,rock);
    try {
      assert.equal(land(r)?.member,0);
      return {damage:r.rows[5],cuts:r.fragments.map(f=>[f.anchored,f.shape.vertices]),pos:r.positions};
    } finally {r.dispose();}
  }
  const stone = impact(specimen());
  const renamed = specimen();
  renamed.kind='villa';
  renamed.parts[0].role='chimney';
  assert.deepEqual(impact(renamed),stone);
  assert.ok(stone.cuts.length>1 && stone.cuts.some(([bonded])=>bonded));
  assert.ok(impact(specimen('wood')).damage>stone.damage);
  assert.ok(impact(specimen('stone',[2,2,2])).damage>stone.damage);
  assert.ok(impact(specimen(),{...defaultRock,speed:12}).damage<stone.damage);
  assert.ok(impact(specimen(),{...defaultRock,mass:510}).damage>stone.damage);
  assert.ok(impact(specimen(),{...defaultRock,speed:180}).damage===120,'no tunnelling');
});

test('a clear arch passes the rock, while a closed gate intercepts it instead of the selected stone',()=>{
  for (const open of [true,false]) {
    const m=structure('fort',open);
    const r=new Ruin(core,m,'rock',m.target,{point:[0,2,1.84],outward:[0,0,1]});
    try {
      const hit=land(r);
      assert.equal(r.rows[m.target*8+5],0);
      if (open) {
        assert.equal(hit,undefined);
        assert.ok(r.missed && r.finished && !r.world);
        assert.deepEqual(r.rows,m.rows);
      } else {
        assert.equal(m.parts[hit!.member].material,'wood');
        assert.ok(r.split.has(hit!.member));
      }
    } finally {r.dispose();}
  }
});

test('the sight follows the live throw through a breach without damaging the site or moving debris',()=>{
  const m=structure('fort');
  const r=new Ruin(core,m,'rock');
  try {
    for (let i=0;i<5;i++) {
      const age=r.age, before=r.rows.slice(), pose=r.positions?.slice();
      const sight=Ruin.preview(core,m,i ? r : undefined);
      assert.equal(r.age,age);
      assert.deepEqual(r.rows,before);
      assert.deepEqual(r.positions,pose);
      if (i) assert.ok(r.attack('rock',m.target));
      assert.deepEqual(r.projectile,sight.path[0]);
      const hit=land(r);
      assert.equal(r.age-age,sight.path.length-1);
      assert.equal(hit?.member,sight.contact?.member);
      assert.deepEqual(hit?.point,sight.contact?.point);
      assert.equal(hit?.shape,sight.contact?.shape);
      if (i<4) assert.equal(hit?.member,m.target);
      else {
        assert.ok(!hit && r.missed);
        assert.deepEqual(r.rows,before);
        assert.ok(sight.path.at(-1)![2]<-m.parts[m.target].size[2]/2);
      }
    }
    const next=m.parts[m.target].seams![0];
    const sight=Ruin.preview(core,m,r,next);
    assert.equal(sight.contact?.member,next);
    assert.ok(r.attack('rock',next));
    assert.equal(land(r)?.member,next);
  } finally { r.dispose(); }
});

test('bastions and gate towers enclose empty rooms with timber decks on real bearing faces',()=>{
  const {parts}=structure('fort');
  for (const x of [corner,4.6,-corner,-4.6]) {
    const at=(y:number)=>parts.filter(p=>containsPoint(p.solid!,[x-p.center[0],y-p.center[1],-p.center[2]]));
    for (const y of [1,3.5,6.5]) assert.deepEqual(at(y),[]);
    for (const y of Math.abs(x)===corner ? [2,4.7,7.7] : [3,6,9]) {
      const deck=at(y-.09);
      assert.equal(deck.length,1);
      assert.equal(deck[0].role,'deck');
      assert.equal(deck[0].required,2);
      for (const id of deck[0].supports) assert.equal(parts[id].role,'joist');
    }
  }
  for (const p of parts) if (p.role==='deck' || p.role==='joist') {
    assert.equal(p.material,'wood');
    for (const j of p.supports) {
      assert.equal(bearing(p,[p.solid!],new Set(),parts[j],[]),0,'no fallback ties across gaps');
    }
  }
});

test('loss of one bastion face drops the floors above it and exposes the far wall across the room',()=>{
  const m=structure('fort');
  const i=m.parts.findIndex(p=>p.role==='bastion' && p.center[0]>0 && p.center[2]>2.5 && p.center[1]===3.35);
  const aim={point:[corner,3.35,3.2] as Vec,outward:[0,-.17,1] as Vec};
  const r=new Ruin(core,m,'rock',i,aim,{...defaultRock,mass:800});
  try {
    const first=land(r)!;
    assert.equal(first.member,i);
    assert.ok(r.split.has(i) && r.consumed.has(i));
    const dropped:number[]=[];
    for (const [j,p] of m.parts.entries()) {
      if (p.center[0]<20 || (p.role!=='deck' && p.role!=='joist')) continue;
      assert.equal(r.rows[j*8+7],p.center[1]>2 ? 2 : 0);
      if (p.center[1]>2) dropped.push(j);
    }
    assert.ok(dropped.length>0);
    const sight=Ruin.preview(core,m,r,i,aim);
    assert.ok(r.attack('rock',i,aim));
    const second=land(r)!;
    assert.equal(second.member,sight.contact?.member);
    assert.notEqual(second.member,i);
    assert.equal(m.parts[second.member].role,'bastion');
    assert.ok(second.point[2]<-2 && r.rows[second.member*8+5]>0);
    assert.ok(dropped.some(j=>r.positions![j*24+1]<m.parts[j].center[1]-.4 ||
      r.fragments.some(f=>f.parent===j && r.positions![f.first*3+1]<m.parts[j].center[1]-.4)));
    assert.ok(m.parts.every((p,j)=>p.center[0]>0 || !r.rows[j*8+5]));
  } finally {r.dispose();}
});

test('the wall, joists and unfastened decks release in support order, allocating nodes on demand',()=>{
  const m=structure('fort');
  for (const p of m.parts) p.fastened=false;
  const i=m.parts.findIndex(p=>p.role==='bastion' && p.center[0]>0 && p.center[2]>2.5 && p.center[1]===3.35);
  const joist=m.parts.findIndex(p=>p.role==='joist' && p.supports.includes(i));
  const deck=m.parts.findIndex(p=>p.role==='deck' && p.supports.includes(joist));
  const upper=m.parts.findIndex(p=>p.role==='joist' && p.supports.includes(i+1));
  const r=new Ruin(core,m,'rock',i,undefined,{...defaultRock,mass:800});
  try {
    assert.equal(land(r)?.member,i);
    const failed=r.rows.slice(), start=r.age;
    const released=new Map<number,number>();
    for (let t=0;t<45;t++) {
      for (const id of [i,i+1,joist,deck,upper]) {
        if (!released.has(id) && (r.loose.has(id) || r.consumed.has(id))) released.set(id,r.age-start);
      }
      const anchors=3*r.world!.joints().angle.length;
      assert.equal(r.world!.nodeCount,anchors+8*r.loose.size+r.fragments.reduce((n,f)=>n+(f.anchored?0:f.shape.vertices.length),0));
      if (!r.pendingCollapse) break;
      if (!released.has(deck)) assert.equal(center(r,deck,1).toFixed(6),m.parts[deck].center[1].toFixed(6));
      r.step();
    }
    assert.equal(r.pendingCollapse,0);
    assert.equal(released.get(i),0);
    assert.ok(released.get(joist)!>0 && released.get(deck)!>released.get(joist)!);
    assert.ok(released.get(upper)!>released.get(i+1)! && released.get(upper)!>released.get(joist)!);
    assert.deepEqual(r.rows,failed);
  } finally {r.dispose();}
});

test('timber floors pivot from either surviving wall, then tear free with their momentum',()=>{
  for (const [x,y,side] of [[corner,3.35,1],[4.6,4.5,-1]]) {
    const m=structure('fort');
    const i=m.parts.findIndex(p=>Math.abs(p.center[0]-x)<.01 && p.center[2]*side>2 && p.center[1]===y);
    const j=m.parts.findIndex(p=>p.role==='joist' && p.supports.includes(i));
    const beam=m.parts[j];
    const base=m.parts[beam.supports.find(k=>k!==i)!];
    assert.ok(socket(beam,base,[base.solid!]));
    assert.equal(socket(beam,base,[]),undefined);
    const deck=m.parts.findIndex(p=>p.fastened && p.supports.includes(j) && p.center[2]*side>1);
    // The support geometry determines the pivot, independent of labels.
    beam.role='rail';
    const aim={point:m.parts[i].center,outward:[0,0,side] as Vec};
    const r=new Ruin(core,m,'rock',i,aim,{...defaultRock,mass:800});
    try {
      assert.equal(land(r)?.member,i);
      assert.equal(r.hanging,0);
      const near=side>0 ? 4 : 0, far=4-near;
      const height=(corner:number)=>r.positions![(8*j+corner)*3+1];
      const start=height(far);
      const span=()=>Math.hypot(...[0,1,2].map(k=>center(r,deck,k)-center(r,j,k)));
      const distance=span();
      for (let t=0;t<23;t++) r.step();
      assert.equal(r.hanging,4);
      assert.ok(r.loose.has(deck) && r.loose.has(j));
      assert.ok(Math.abs(height(far)-start)<.002);
      assert.ok(height(near)<start-.35);
      assert.ok(center(r,deck,1)<m.parts[deck].center[1]-.3);
      assert.ok(Math.abs(span()-distance)<1e-6);
      for (let t=0;t<24;t++) r.step();
      assert.equal(r.hanging,0);
      assert.ok(height(far)<start-.1);
      assert.ok(Math.abs(span()-distance)>.001);
      assert.ok(r.positions!.every(Number.isFinite));
    } finally {r.dispose();}
  }
});

test('breaking the last socket before or during the swing leaves no floating pivot',()=>{
  for (const delay of [0,13]) {
    const m=structure('fort');
    const i=m.parts.findIndex(p=>p.role==='bastion' && p.center[0]>0 && p.center[2]>2.5 && p.center[1]===3.35);
    const j=m.parts.findIndex(p=>p.role==='joist' && p.supports.includes(i));
    const rear=m.parts[j].supports.find(k=>k!==i)!;
    const r=new Ruin(core,m,'rock',i,undefined,{...defaultRock,mass:800});
    try {
      land(r);
      for (let t=0;t<delay;t++) r.step();
      assert.equal(r.hanging,delay ? 4 : 0);
      // Aim through the first hole. The returning curtain meets the rear wall.
      const aim={point:m.parts[i].center,outward:[0,0,1] as Vec};
      assert.ok(r.attack('rock',rear,aim,{...defaultRock,speed:180}));
      assert.equal(land(r)?.member,rear);
      assert.equal(r.hanging,0);
      for (let t=0;t<14;t++) r.step();
      assert.equal(r.hanging,0);
      assert.equal(r.world!.joints().angle.length,delay ? 4 : 0);
      assert.ok(r.positions![j*24+1]<m.parts[j].center[1]-.2);
    } finally {r.dispose();}
  }
});

test('a second rock can knock a failing span loose early or pass through after it drops',()=>{
  const m=structure('fort'), i=m.target, [x,y]=m.parts[i].center;
  for (const fast of [false,true]) {
    const r=new Ruin(core,m,'rock',i,[x,y-1],{...defaultRock,radius:.61,mass:793});
    try {
      land(r);
      assert.equal(r.pendingCollapse,2);
      const rock=fast ? {...defaultRock,speed:180} : defaultRock;
      const sight=Ruin.preview(core,m,r,i+1,undefined,rock);
      assert.equal(sight.contact?.member,fast ? i+1 : undefined);
      assert.ok(!r.split.has(i+1) && r.pendingCollapse===2);
      const start=r.age;
      assert.ok(r.attack('rock',i+1,undefined,rock));
      assert.equal(land(r)?.member,sight.contact?.member);
      assert.equal(r.age-start,sight.path.length-1);
      assert.equal(r.pendingCollapse,fast ? 1 : 0);
      assert.ok(r.consumed.has(i+1));
      releaseAll(r);
      for (const j of m.parts[i+1].seams!) assert.equal(r.rows[j*8+5],Math.round(m.parts[j].capacity*.14));
      assert.ok(r.consumed.has(i+2));
    } finally {r.dispose();}
  }
});

test('only loose solids need solver nodes, including after retirement and a new release',()=>{
  for (const kind of ['fort','villa'] as const) {
    const model=structure(kind);
    const r=new Ruin(core,model,'rock');
    const count=()=>r.loose.size*8+r.fragments.reduce((n,f)=>n+(f.anchored ? 0 : f.shape.vertices.length),0);
    try {
      land(r);
      const initial=count();
      assert.ok(initial>0 && initial<model.parts.length*8);
      assert.equal(r.world!.nodeCount,initial);
      assert.ok(r.positions!.length>=model.parts.length*24);
      if (kind==='fort') {
        finish(r);
        for (let shot=0;shot<3;shot++) {
          assert.ok(r.attack('rock',model.target));
          land(r);
          assert.ok(count()>initial);
          assert.equal(r.world!.nodeCount,count()-initial);
        }
        assert.ok(r.consumed.has(model.target));
      }
    } finally {r.dispose();}
  }
});

test('stationary and rapid hits share one set of cuts, break only declared seams and leave misses harmless',()=>{
  const m=structure('fort'), a=m.target, p=m.parts[a];
  const city=new FractureCity(core,[{model:m,x:0,z:0,turn:false}]);
  const r=city.start(0,'rock',a)!;
  function shoot() {
    assert.equal(city.start(0,'rock',a),r);
    for (let j=0;j<100 && !r.ready;j++) city.step();
    heartbeat(r.age/60);
  }
  const volume=()=>r.fragments.filter(f=>f.parent===a && !f.anchored).reduce((v,f)=>v+f.shape.volume,0);
  try {
    assert.equal(city.start(0,'rock',a),undefined);
    for (let j=0;j<420;j++) city.step();
    assert.equal(city.active.size,0);
    assert.equal(r.world,undefined);
    const first=volume(), total=p.solid!.volume;
    assert.ok(first>0 && first<total*.4);
    const original=r.fragments.slice();
    const old=original.find(f=>!f.anchored)!.first*3;
    const pos=r.positions!.slice(old,old+3);
    const strength=r.rows[a*8+5];
    shoot();
    assert.ok(r.contact && original.some(f=>f.shape===r.contact?.shape));
    assert.ok(volume()>first && volume()<total);
    assert.ok(r.rows[a*8+5]>strength);
    for (let j=0;j<8 && !r.consumed.has(a);j++) shoot();
    releaseAll(r);
    assert.ok(r.consumed.has(a) && r.consumed.has(a+1) && r.consumed.has(a+2));
    assert.ok(original.every(f=>!f.anchored));
    assert.ok(Math.abs(volume()-total)<1e-8);
    const affected=new Set([a,a+1,a+2]);
    for (const j of p.seams!) for (const i of [j,j+1]) {
      affected.add(i);
      assert.ok(r.rows[i*8+5]>0 && !r.rows[i*8+7]);
      const pieces=r.fragments.filter(f=>f.parent===i);
      assert.ok(pieces.some(f=>f.anchored) && pieces.some(f=>!f.anchored));
    }
    assert.deepEqual(r.split,affected);
    const after=r.rows.slice();
    shoot();
    assert.ok(r.missed && !r.contact && !r.impact);
    assert.deepEqual(r.rows,after);
    for (let j=0;j<420;j++) city.step();
    assert.equal(city.active.size,0);
    assert.equal(r.movingPieces,0);
    assert.deepEqual(r.positions!.slice(old,old+3),pos);
    assert.ok(r.positions!.every(Number.isFinite));
    assert.deepEqual(m.rows,structure('fort').rows);
  } finally {city.reset(0);}
});

test('a side footing loses support under lateral impact and the gallery depends on its jambs',()=>{
  const m=structure('fort');
  const foot=m.parts.findIndex(p=>p.role==='wall' && p.center[0]<0 && p.center[2]===-5 && !p.supports.length);
  const tower=m.parts.findIndex(p=>p.role==='tower' && p.center[0]>2 && p.center[0]<3 && p.center[1]===4.5);
  const front=m.parts.findIndex(p=>p.role==='tower' && p.center[0]>0 && p.center[2]>0 && p.center[1]===4.5);
  for (const i of [foot,tower]) {
    const [x,y,z]=m.parts[i].center;
    const aim=i===foot ? {point:[x-1.35,y,z] as Vec,outward:[-1,0,0] as Vec} : undefined;
    const rock={...defaultRock,mass:1800};
    const r=new Ruin(core,m,'rock',i===tower ? front : i,aim,rock);
    try {
      if (i===tower) {
        assert.equal(land(r)?.member,front);
        assert.ok(!r.rows[tower*8+7],'the exposed jamb still carries the arch');
        assert.ok(r.attack('rock',tower,undefined,rock));
      }
      assert.equal(land(r)?.member,i);
      assert.ok(r.consumed.has(i) && r.rows[(i+1)*8+7]===2);
      assert.ok(r.fragments.filter(f=>f.parent===i).every(f=>!f.anchored));
      if (i===tower) {
        assert.ok(m.parts.some((p,j)=>p.role==='parapet' && p.center[0]===0 && r.rows[j*8+7]===2));
        for (const [j,p] of m.parts.entries()) {
          if (p.role==='gate') assert.equal(r.rows[j*8+7],p.center[0]>0 ? 2 : 0);
        }
      } else {
        releaseAll(r);
        assert.ok(r.consumed.has(i+2) && r.consumed.has(i+3));
        assert.ok(m.parts.every((p,j)=>p.center[0]<0 || !r.rows[j*8+7]));
      }
    } finally {r.dispose();}
  }
});
