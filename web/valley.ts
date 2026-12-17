import { writeNav } from './nav.ts';
import { Comparison, flowStats, HZ, liquids, models, stats, WALL } from './valley-sim.ts';
import { valleyView } from './valley-view.ts';
import { Village } from './valley-village.ts';
import { River } from './valley-river.ts';
import { Core } from '../src/core.ts';

writeNav();
const el = (id:string) => document.getElementById(id)!;
const play = el('play') as HTMLButtonElement;
const seek = el('seek') as HTMLInputElement;
const arrows = el('arrows') as HTMLInputElement;
const value = (id:string) => Number((el(id) as HTMLSelectElement).value);
const choices = Array.from(document.querySelectorAll<HTMLButtonElement>('.model'));
const descriptions = [
  'Each patch shares water with lower neighbours. Watch how quickly the flow loses speed on flat ground.',
  'Each connection remembers its flow. Watch the rush through the opening and how far it carries.',
  'Water carries momentum around bends. Look for waves bouncing off the banks and meeting below the island.',
];

async function riverPage(module:WebAssembly.Module) {
  let river=new River(module);
  const stage=el('stage');
  stage.querySelector('canvas')!.ariaLabel='A river flowing from left to right. Drag to orbit and scroll to zoom.';
  const view=await valleyView(stage,river.run.bed,undefined,true);
  document.title=document.querySelector('h1')!.textContent='Sleeping river';
  el('intro').textContent='Cut a channel and watch it fill. Once the river sleeps, send a flood. The current arrows still show what a boat would feel.';
  el('river-link').setAttribute('aria-current','page');
  el('comparison').hidden=el('opening').hidden=seek.hidden=true;
  el('river-actions').hidden=false;
  el('tips').textContent='Drag to orbit · Scroll to zoom · Try 16× to see the river settle faster.';
  const cut=el('cut') as HTMLButtonElement, surge=el('surge') as HTMLButtonElement;
  const reload=el('reload') as HTMLButtonElement, speed=el('speed') as HTMLSelectElement;
  for(const n of [4,8,16,32]) speed.add(new Option(n+'×',String(n)));
  speed.value='16';
  arrows.checked=true;
  let paused=false, dirty=true, last=performance.now(), carry=0, samples=0, cost=0, elapsed=0;
  function changed() {
    paused=false;
    dirty=true;
    carry=cost=samples=0;
    el('storage').textContent='';
  }
  cut.onclick=()=>{river.cut();view.updateBed!(river.run.bed);changed();};
  surge.onclick=()=>{river.surge();changed();};
  reload.onclick=()=>{
    const saved=river.snapshot();
    river=new River(module,saved);
    changed();
    const bytes=saved.cells.byteLength+saved.values.byteLength;
    el('storage').textContent='Restored from '+(bytes/1024).toFixed(1)+' KiB of cell data and the channel layout.';
  };
  el('reset').onclick=()=>{
    river=new River(module);
    elapsed=0;
    view.updateBed!(river.run.bed);
    changed();
  };
  play.onclick=()=>{paused=!paused;dirty=true;};
  arrows.onchange=()=>{dirty=true;};
  el('view').onclick=view.home;
  function frame(now:number) {
    const dt=Math.max(0,Math.min(.1,(now-last)/1000));
    last=now;
    if(!paused && !river.asleep) {
      carry+=dt*HZ*value('speed');
      const start=performance.now();
      while(carry>=1 && !river.asleep && performance.now()-start<10) {
        river.tick();
        carry--;
        samples++;
        elapsed++;
        dirty=true;
      }
      cost+=performance.now()-start;
      carry=Math.min(carry,HZ);
    }
    if(dirty) {
      view.update(river.run,false,arrows.checked);
      el('active').textContent=river.asleep?'Sleeping · steady flow':paused?'Paused':river.flooding?'Flood entering':'Settling';
      el('volume').textContent=river.run.volume().toFixed(1)+' m³ in reach';
      el('fps').textContent=river.asleep?'0 solver steps/s':'30 steps/sim s';
      el('flow').textContent='Inflow '+river.inflow.toFixed(2)+' m³/s · Side channel '+river.branchFlow.toFixed(2)+' m³/s';
      el('solve').textContent=samples?samples+' updates at '+(cost/samples).toFixed(3)+' ms each on average, excluding drawing.':'No updates since loading.';
      el('time').textContent=(elapsed/HZ).toFixed(1)+' s';
      cut.disabled=river.carved;
      surge.disabled=river.flooding;
      reload.disabled=!river.asleep;
      play.disabled=river.asleep;
      play.textContent=river.asleep?'Asleep':paused?'Resume':'Pause';
      dirty=false;
    }
    view.draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

async function start() {
  const response = await fetch('./valley.wasm');
  if (!response.ok) throw new Error('Missing valley solver');
  const module=await WebAssembly.compile(await response.arrayBuffer());
  const params=new URLSearchParams(location.search), mode=params.get('village');
  if(params.has('river')) return riverPage(module);
  const village=mode==='live'||mode==='dense'||mode==='compact'||mode==='town'||mode==='fixed'||mode==='empty'
    ? new Village(module,await Core.load(new Uint8Array(await (await fetch('./beam_core.wasm')).arrayBuffer())),mode,
      mode==='town' && params.has('adaptive'))
    : undefined;
  const pouring=!village && params.has('liquids');
  const lab=village??new Comparison(module,pouring);
  if(pouring) {
    document.title=document.querySelector('h1')!.textContent='Liquid valley';
    document.querySelector('header small')!.textContent='Virtual pipes · 30 Hz';
    el('intro').textContent='Breach one dam. Switch liquids at the same instant with 1, 2 or 3. Drag the timeline to compare the fronts.';
    el('comparison').classList.add('pours');
    el('comparison').ariaLabel='Liquid and cost';
    el('note').textContent='Front distance, deepest point and mean speed are measured downstream. Times exclude drawing. 95% of updates finish within p95. FPS includes all three pours.';
    choices.forEach((button,i)=>{
      button.querySelector('b')!.textContent=(i+1)+'  '+liquids[i];
      button.append(document.createElement('output'));
    });
  }
  const view = await valleyView(el('stage'),lab instanceof Village ? lab.run.bed : lab.runs[0].bed,village);
  const links=document.querySelectorAll<HTMLAnchorElement>('.modes a');
  for(const id of ['location','width']) {
    const select=el(id) as HTMLSelectElement;
    if(Array.from(select.options).some(o=>o.value===params.get(id))) select.value=params.get(id)!;
  }
  if(village) {
    el('intro').textContent=mode==='town'?'300 houses, 600 trees and 200 cars at half size. Compare with 10× small on the same streets.':
      mode==='compact'?'60 houses, 120 trees and 40 cars at half size. This fills every fifth lot of the 50× town.':
      mode==='dense'?'Flood 60 houses, 120 trees and 40 cars. Watch the cost climb as debris fills the streets.':
      mode==='live'?'Breach the dam. Watch the first cottage split and the cars drift around the island.':
      mode==='fixed'?'Houses stay sealed under load. Compare the water behind them with the live village.':
      'Water alone on the same terrain. Compare its cost with the live village.';
    el('active').textContent='Virtual pipes · '+({live:'Village',dense:'10× village',compact:'10× small',town:'50× small',fixed:'Fixed',empty:'Empty'})[village.mode];
    if(village.adaptive) {
      el('intro').textContent='Same 50× town. Slow debris samples water at four corners at a time. Fast pieces use all eight. Collisions stay at 60 Hz.';
      el('active').textContent='Virtual pipes · 50× adaptive';
    }
    el('impact').hidden=!village.live;
    el('street').hidden=false;
    el('street').onclick=view.street;
    el('view').textContent='Valley';
    el('description').hidden=true;
    el('reset-note').textContent='Changing scenes or the opening restarts the flood.';
    el('tips').textContent='Drag to orbit · Scroll to zoom · Space to play or pause';
    el('note').textContent='30 updates per second. '+(village.live?'Object cost includes damage, forces and two physics steps. ':'')+
      'Times exclude replay snapshots and drawing. FPS covers the whole page.';
    choices.forEach((button,i)=>{
      button.classList.add('reading');
      button.removeAttribute('aria-pressed');
      button.disabled=true;
      button.querySelector('b')!.textContent=['Water','Objects','Total'][i];
    });
  }
  let model=1, running=false, goal:number|null=null, accumulator=0;
  let redraw=true, last=performance.now(), lastStats=0, frames=0, elapsed=0;
  const end = +seek.max;

  function updateStats() {
    const measured = lab.costs.map((t,i)=>t.length && !(village && !village.live && i===1) ? stats(t) : null);
    const max = Math.max(.01,...measured.map(m=>m?.mean??0));
    choices.forEach((b,i)=>{
      const m=measured[i], [mean,p95]=b.querySelectorAll('span');
      mean.textContent=m?m.mean.toFixed(2):'—';
      p95.textContent=m?m.p95.toFixed(2):'—';
      if(pouring && lab instanceof Comparison) {
        const {reach,depth,speed,remaining}=flowStats(lab.runs[i]);
        const out=b.querySelector('output')!;
        const front=document.createElement('strong');
        front.textContent=reach+' m';
        out.replaceChildren(front,' · '+depth.toFixed(2)+' m deep · '+speed.toFixed(2)+' m/s',
          document.createElement('br'),Math.round(remaining).toLocaleString()+' m³ left in reservoir');
      }
      b.style.setProperty('--cost', (m?100*m.mean/max:0)+'%');
    });
    el('fps').textContent=running && elapsed>0 ? Math.round(frames/elapsed)+' FPS' :
      goal!==null?'Seeking…':lab.frame?'Paused':'Ready';
    frames=elapsed=0;
  }

  function select(i:number) {
    if(village) return;
    model=i;
    choices.forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));
    el('active').textContent=(pouring?liquids:models)[i];
    el('description').textContent=pouring ? [
      'Water surges around the island and rebounds off the banks.',
      'Runny lava slows at the shallow edges. Watch for a faster channel in the middle.',
      'Thick lava can stop on a slope until enough piles up behind it.',
    ][i] : descriptions[i];
    redraw=true;
  }

  function pause() {
    running=false;
    goal=null;
    accumulator=0;
    lastStats=0;
    redraw=true;
  }
  function reset() {
    pause();
    links.forEach(a=>{
      const url=new URL(a.href);
      if(!url.searchParams.has('river') && url.searchParams.has('liquids')===pouring && url.searchParams.get('village')===mode &&
        url.searchParams.has('adaptive')===!!village?.adaptive) a.setAttribute('aria-current','page');
      url.searchParams.set('location',String(value('location')));
      url.searchParams.set('width',String(value('width')));
      a.href=url.href;
    });
    lab.reset({offset:value('location'),width:value('width')});
  }
  function toggle() {
    if (running || goal!==null) return pause();
    if (lab.frame===end) reset();
    running=true;
    last=performance.now();
    lastStats=last;
    el('fps').textContent='Running';
    frames=elapsed=0;
    play.textContent='Pause';
  }

  choices.forEach((button,i)=>button.onclick=()=>select(i));
  play.onclick=toggle;
  el('reset').onclick=reset;
  el('view').onclick=view.home;
  el('settings').onchange=reset;
  arrows.onchange=()=>{redraw=true;};
  seek.oninput=()=>{
    pause();
    goal=+seek.value;
    if (goal<lab.frame) lab.seekBack(goal);
  };
  window.addEventListener('keydown',e=>{
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || (e.target instanceof HTMLSelectElement)) return;
    if (e.code==='Space' && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      toggle();
    }
    if (['1','2','3'].includes(e.key)) select(+e.key-1);
  });
  document.addEventListener('visibilitychange',()=>{if (document.hidden) pause();});
  select(pouring?0:1);
  reset();
  play.disabled=false;

  function frame(now:number) {
    const dt=Math.max(0,(now-last)/1000);
    last=now;
    if (goal!==null) {
      // Bound scrubbing work per paint, even on a slow device.
      const stop=performance.now()+12;
      while (lab.frame<goal && performance.now()<stop) lab.tick();
      if (lab.frame===goal) pause();
      redraw=true;
    } else if (running) {
      frames++;
      elapsed+=dt;
      accumulator+=Math.min(.15,dt)*HZ*value('speed');
      while (accumulator>=1 && lab.frame<end) {
        lab.tick();
        accumulator--;
        redraw=true;
      }
      if (lab.frame===end) pause();
    }
    if (redraw) {
      const run=lab instanceof Village ? lab.run : lab.runs[model];
      if(village?.live) {
        const {houses,trees,cars}=village.impact, n=village.counts;
        el('impact').textContent=houses+'/'+n.houses+' broken · '+trees+'/'+n.trees+' uprooted · '+cars+'/'+n.cars+' cars moved over 1 m';
        if(village.adaptive && village.positions.length)
          el('impact').textContent+=' · '+Math.round(100*village.reduced/(village.positions.length/12))+'% of body steps at four samples';
      }
      view.update(run,lab.frame>0,arrows.checked);
      if (goal===null) seek.value=String(lab.frame);
      el('time').textContent=(lab.frame/HZ).toFixed(1)+' s';
      el('volume').textContent=Math.round(run.volume(WALL)).toLocaleString()+' m³ downstream';
      play.textContent=goal!==null?'Stop seeking':running?'Pause':!lab.frame?'Breach dam':lab.frame===end?'Replay':'Resume';
      redraw=false;
    }
    if (lastStats===0 || ((running || goal!==null) && now-lastStats>450)) {
      updateStats();
      lastStats=now;
    }
    view.draw();
    requestAnimationFrame(frame);
  }
  frame(performance.now());
}

start().catch(error=>{
  el('failure').hidden=false;
  el('failure').textContent='Could not start the valley. '+error.message;
  console.error(error);
});
