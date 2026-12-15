/** Direct simultaneous half-building failures in the same Impact Bay district.
 * Run under Node with release Wasm. An optional first argument supplies a
 * prior compatible core, the second can pin a candidate build. Both use the
 * same TS host unless --before-src=<directory> pins a previous host.
 * The second workload runs the actual large meteor preset, including ejecta,
 * then follows the rubble for two extra two-second windows.
 */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cpus} from 'node:os';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Core} from '../src/core.ts';
import {FractureCity} from '../src/fracture.ts';
import {district, ImpactScene} from '../src/impact-scene.ts';
import {heartbeat} from '../test/progress.ts';

const dir = new URL('../artifacts/impacts/stress-'+Date.now()+'/',import.meta.url);
mkdirSync(dir,{recursive:true});
console.log(dir.pathname);
function load() {
  const ticks=cpus().map(c=>c.times);
  return [ticks.reduce((s,t)=>s+t.idle,0),ticks.flatMap(t=>Object.values(t)).reduce((a,b)=>a+b,0)];
}
let previous=load();
function cpuPercent() {
  const [idle,total]=load();
  const pct=100*(1-(idle-previous[0])/(total-previous[1]));
  previous=[idle,total];
  return Math.round(pct);
}
const save = (name,data)=>writeFileSync(new URL(name+'.json',dir),JSON.stringify(data,null,2));
const wasm = readFileSync(process.argv[3] ?? new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url));
const prior = process.argv[2] ? readFileSync(process.argv[2]) : wasm;
const sharedBefore=WebAssembly.Module.exports(new WebAssembly.Module(prior)).some(e=>e.name==='rc_debris_solve');
const sharedSpace=mode=>mode==='now'||sharedBefore;
const digest = data=>createHash('sha256').update(data).digest('hex');
const previousSrc = process.argv.find(a=>a.startsWith('--before-src='))?.slice('--before-src='.length);
const previousFile = name=>pathToFileURL(resolve(previousSrc,name));
const previousCore = previousSrc ? (await import(previousFile('core.ts'))).Core : Core;
const cities = {before:previousSrc ? (await import(previousFile('fracture.ts'))).FractureCity : FractureCity,now:FractureCity};
const scenes = {before:previousSrc ? (await import(previousFile('impact-scene.ts'))).ImpactScene : ImpactScene,now:ImpactScene};
const cores = {before:await previousCore.load(prior), now:await Core.load(wasm)};
const recheck=process.argv.includes('--fine-recheck');
const budget = 1000/60;
const setup = detail=>({district:'city',detail,source:'meteor',scale:'large'});
const quantile = (values,p)=>values.toSorted((a,b)=>a-b)[Math.ceil(p*values.length)-1];
const stats = ms=>({median:quantile(ms,.5),p95:quantile(ms,.95),worst:Math.max(...ms),
  over:ms.filter(t=>t>budget).length});
const report = data=>console.log(JSON.stringify(data,(_,x)=>typeof x==='number' ? +x.toFixed(2) : x));
const progress = (done,message)=>console.log(JSON.stringify({
  type:'progress',done,total:recheck ? 4 : 25,unit:'steps',message:'steps: '+message}));
const summary = {node:process.version,budget,sharedBefore,wasm:{before:digest(prior),now:digest(wasm)},limits:[],matched:[],meteor:[]};
summary.host = {};
for (const file of ['core.ts','fracture.ts','city-contacts.ts','impact-scene.ts']) {
  const current = new URL('../src/'+file,import.meta.url);
  summary.host[file] = {before:digest(readFileSync(previousSrc ? previousFile(file) : current)),now:digest(readFileSync(current))};
}
const plots = new Map();
const details = ['coarse','adaptive','fine'];
for (const detail of details) {
  const sites = district(setup(detail),[0,0,0]);
  // Stable sort retains the adaptive tie break. The exact same half breaks
  // in every detail mode. Keep the other half and intact neighbours in play.
  sites.sort((a,b)=>a.x*a.x+a.z*a.z-b.x*b.x-b.z*b.z);
  const hits = sites.map(({model,x,z})=>{
    const side = x<0 ? 0 : 1;
    return model.parts.flatMap((p,member)=>member%2===side ? [{
      member,shape:p.solid,point:p.center,normal:[side ? -1 : 1,0,0],
      wave:[side ? 12 : -12,5,z<0 ? -3 : 3],radius:1,fraction:1,speed:100,impulse:20000,
    }] : []);
  });
  plots.set(detail,{sites,hits});
}
function live(city,inspect=false) {
  let pieces=0,buildings=0,sleeping=0;
  for (const id of city.active) {
    const r=city.damaged.get(id), n=r.movingPieces;
    if (n) {buildings++;pieces+=n;}
    if (inspect) sleeping+=r.sleepingPieces ?? 0;
  }
  return inspect ? {buildings,pieces,sleeping,awake:pieces-sleeping} : {buildings,pieces};
}

function simultaneous(mode,detail,n,steps) {
  const {sites,hits}=plots.get(detail);
  const city=new cities[mode](cores[mode],sites,{sharedSpace:sharedSpace(mode)});
  const ms=[];
  try {
    const start=performance.now();
    for (let i=0;i<n;i++) city.receive(i,hits[i]);
    city.step();
    const initial=performance.now()-start;
    const first=live(city);
    for (let i=0;i<n;i++) assert.ok(city.damaged.get(i)?.movingPieces>0,'missing fracture '+i);
    let peak=first.pieces,active=first.buildings;
    for (let t=0;t<steps;t++) {
      const t0=performance.now();
      city.step();
      ms.push(performance.now()-t0);
      const {buildings,pieces}=live(city);
      peak=Math.max(peak,pieces);
      active=Math.max(active,buildings);
      heartbeat(t/60);
    }
    return {initial,...stats(ms.length ? ms : [initial]),active,peak,first,ms};
  } finally { for (const id of city.damaged.keys()) city.reset(id); }
}

// Bracket both limits separately. Repeat the boundary on each side to
// reduce sensitivity to GC and cold starts. Save all samples for inspection.
function search(mode,detail,instant,done) {
  const key=instant ? 'initial' : 'p95';
  const cache=new Map(),max=plots.get(detail).sites.length;
  const sample=(n,reps)=>{
    if (recheck && n>=24) reps=Math.max(3,reps);
    if (!cache.has(n)) cache.set(n,[]);
    const rows=cache.get(n);
    if (rows.length<reps) {
      progress(done,[mode,detail,key,n].join(' '));
      while (rows.length<reps) {
        const row=simultaneous(mode,detail,n,instant ? 0 : 120);
        if (recheck) row.cpuPercent=cpuPercent();
        rows.push(row);
      }
      save([mode,detail,key,n].join('-'),rows);
    }
    return quantile(rows.map(x=>x[key]),.5);
  };
  const passes=n=>{
    const t=sample(n,instant ? 5 : 1);
    return (instant || t<budget*.8 || t>budget*1.2 ? t : sample(n,3))<=budget;
  };
  let low=0,high=max+1;
  for (let n=4;high-low>1;) {
    if (passes(n)) low=n;
    else high=n;
    n=high>max ? Math.min(max,n*2) : Math.floor((low+high)/2);
  }
  if (!instant) {
    while (low && sample(low,3)>budget) low--;
    while (low<max && sample(low+1,3)<=budget) low++;
  }
  const at=n=>n>0 && n<=max ? {n,ms:sample(n,1),trials:cache.get(n).map(r=>r[key]),
    pieces:cache.get(n)[0].peak,active:cache.get(n)[0].active,
    towers:plots.get(detail).sites.slice(0,n).filter(s=>s.model.kind==='tower').length} : null;
  const result={mode,detail,key,pass:at(low),fail:at(low+1),cpuPercent:cpuPercent()};
  if (recheck) result.cpuPercent=cache.get(low)?.map(r=>r.cpuPercent);
  if (!instant) {
    // Compare identical loads even if both builds hit the district cap.
    const n=detail==='fine' ? 32 : max;
    const p95=sample(n,3);
    const trials=cache.get(n);
    const matched={mode,detail,n,p95,trials:trials.map(t=>t.p95),first:trials[0].first,peak:trials[0].peak};
    summary.matched.push(matched);
    report(matched);
    cpuPercent();
  }
  summary.limits.push(result);
  save('summary',summary);
  report(result);
}

function meteor(mode,detail,trial) {
  // Only the oldest local-only solver needs the current wave sampler.
  const sim=new scenes[mode](sharedSpace(mode) ? cores[mode] : cores.now,setup(detail));
  if (!sharedSpace(mode)) {
    const core=cores.before;
    core.fractureWave=cores.now.fractureWave.bind(cores.now);
    sim.city=new FractureCity(core,sim.city.sites);
  }
  const rows=[];
  try {
    while (!sim.explosions || rows.length<480) {
      assert.ok(sim.tick<600);
      const t=performance.now();
      sim.step();
      const ms=performance.now()-t;
      if (sim.explosions) rows.push({tick:sim.tick,ms,...live(sim.city,true)});
      heartbeat(sim.tick/60);
    }
    const window=(start,end)=>{
      const sample=rows.slice(start,end);
      return {...stats(sample.map(r=>r.ms)),peak:Math.max(...sample.map(r=>r.buildings)),
        pieces:Math.max(...sample.map(r=>r.pieces)),peakAsleep:Math.max(...sample.map(r=>r.sleeping)),
        meanAwake:sample.reduce((s,r)=>s+r.awake,0)/sample.length};
    };
    const result={mode,detail,trial,...window(0,240),settling:window(240,360),retiring:window(360,480),
      ejectaHits:sim.ejectaHits,cpuPercent:cpuPercent()};
    save([mode,detail,'meteor',trial].join('-'),rows);
    summary.meteor.push(result);
    save('summary',summary);
    report(result);
  } finally {sim.dispose();}
}

try {
  progress(0,'warm up both solvers');
  for (const mode of ['before','now']) for (const detail of details) simultaneous(mode,detail,5,40);
  let done=1;
  if (recheck) {
    for(const mode of ['now','before']) search(mode,'fine',false,done++);
    progress(done++,'repeat 48 buildings on the candidate');
    const rows=[];
    for(let i=0;i<3;i++) {
      const row=simultaneous('now','fine',48,120);
      rows.push({...row,cpuPercent:cpuPercent()});
    }
    save('repeat-48',rows);
    report(rows.map(({p95,cpuPercent})=>({p95,cpuPercent})));
  } else {
    for (const [i,detail] of details.entries()) {
      const modes=i%2 ? ['now','before'] : ['before','now'];
      for (const mode of modes) {
        search(mode,detail,true,done);
        search(mode,detail,false,done++);
      }
    }
    for (const detail of details) for (let trial=1;trial<=3;trial++) {
      for (const mode of trial%2 ? ['before','now'] : ['now','before']) {
        progress(done++,mode+' '+detail+' meteor '+trial);
        meteor(mode,detail,trial);
      }
    }
  }
  progress(done,'complete');
} catch (e) {
  writeFileSync(new URL('failure.log',dir),String(e.stack));
  throw e;
}
