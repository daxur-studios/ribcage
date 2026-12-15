/** Run with Node after building release Wasm. Measures simulation time only.
 * Compare a synchronized hit with the next two seconds of falling debris. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { FractureCity } from '../src/fracture.ts';
import { structure, town } from '../src/structures.ts';
import { heartbeat } from '../test/progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(
  new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url))));
const output = new URL('../artifacts/fracture-stress/',import.meta.url);
mkdirSync(output,{recursive:true});
const city = new FractureCity(core,town());
const fort = structure('fort');
const walls: number[] = [], villas: number[] = [];
const limit = 32, budget = 1000/60;
// Replace perimeter placeholders with shared fort assets. Each breach is
// at a different site, so none shares a debris solver with any other.
for (const [i,s] of city.sites.entries()) {
  if (s.model.kind==='villa' && villas.length<limit) villas.push(i);
  if (s.model.kind==='stone' && walls.length<limit) {
    s.model = fort;
    walls.push(i);
  }
}
const cases = {
  chip: {ids:walls, shots:1},
  breach: {ids:walls, shots:4},
  villa: {ids:villas, shots:1},
};
type Scenario = keyof typeof cases;

function run(kind: Scenario, count:number, warm=false) {
  const {ids,shots} = cases[kind];
  const active = ids.slice(0,count);
  const impacts:number[] = [], steps:number[] = [], launches:number[] = [], approach:number[] = [];
  let peak=0, hits=0, peakNodes=0;
  assert.equal(active.length,count);
  assert.equal(city.active.size,0);
  const step = () => {
    const start = performance.now();
    city.step();
    const elapsed = performance.now()-start;
    let moving = 0, nodes = 0;
    for (const id of city.active) {
      const ruin=city.damaged.get(id)!;
      moving+=ruin.movingPieces;
      nodes+=ruin.world?.nodeCount ?? 0;
    }
    peak = Math.max(peak,moving);
    peakNodes = Math.max(peakNodes,nodes);
    heartbeat(city.damaged.get(active[0])!.age/60);
    return elapsed;
  };
  try {
    for (let round=0;round<shots;round++) {
      const start=performance.now();
      const ruins=active.map(id=>city.start(id,'rock')!);
      launches.push(performance.now()-start);
      for (let i=0;i<90 && !ruins[0].ready;i++) {
        const ms = step();
        (ruins[0].ready ? impacts : approach).push(ms);
      }
      for (const r of ruins) {
        const target=r.model.target;
        assert.ok(r.ready && !r.missed && r.contact?.member===target && r.split.has(target));
        assert.ok(r.rows[target*8+5]>0 && r.movingPieces>0);
        if (kind==='breach') assert.equal(r.consumed.has(target),round===shots-1);
        hits++;
      }
    }
    assert.equal(impacts.length,shots);
    for (let i=0;i<120;i++) steps.push(step());
    assert.equal(city.active.size,count);
    assert.equal(city.damaged.size,count);
    const sorted=steps.toSorted((a,b)=>a-b);
    const row={kind,count,hits,peak,peakNodes,launchMs:Math.max(...launches),impactMs:impacts.at(-1)!,
      worstTickMs:Math.max(...approach,...impacts,sorted[119]),
      medianMs:sorted[59],p95Ms:sorted[113],worstMs:sorted[119],overBudget:steps.filter(t=>t>budget).length};
    if (!warm) writeFileSync(new URL(kind+'-'+count+'.json',output),
      JSON.stringify({row,launches,approach,impacts,steps}));
    return row;
  } finally {
    for (const id of active) city.reset(id);
  }
}

const results: ReturnType<typeof run>[]=[];
const scenarios = Object.keys(cases) as Scenario[];
const progress = (done:number,message:string)=>console.log(JSON.stringify({
  type:'progress',done,total:scenarios.length+1,unit:'steps',message:'steps: '+message}));
progress(0,'warm up');
run('breach',1,true);
run('villa',1,true);
console.log('Warmed up with '+city.sites.length+' sites');
for (const [index,kind] of scenarios.entries()) {
  // Find the first sampled p95 over one full simulation tick, then narrow
  // the bracket to adjacent counts. Rendering needs additional headroom.
  let low=0, high=limit+1, count=1;
  while (high-low>1) {
    progress(index+1,kind+' x '+count);
    const row=run(kind,count);
    results.push(row);
    console.log(JSON.stringify(row,(_,v)=>typeof v==='number' ? +v.toFixed(3) : v));
    if (row.p95Ms>budget) high=count;
    else low=count;
    count=high>limit ? Math.min(limit,count*2) : Math.floor((low+high)/2);
  }
}
writeFileSync(new URL('summary.json',output),JSON.stringify({sites:city.sites.length,budget,results},null,2));
progress(scenarios.length+1,'complete');
