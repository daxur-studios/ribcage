import { writeNav } from './nav.ts';
import { Comparison, HZ, models, stats, WALL } from './valley-sim.ts';
import { valleyView } from './valley-view.ts';
import { Village } from './valley-village.ts';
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

async function start() {
  const response = await fetch('./valley.wasm');
  if (!response.ok) throw new Error('Missing valley solver');
  const module=await WebAssembly.compile(await response.arrayBuffer());
  const params=new URLSearchParams(location.search), mode=params.get('village');
  const village=mode==='live'||mode==='dense'||mode==='compact'||mode==='town'||mode==='fixed'||mode==='empty'
    ? new Village(module,await Core.load(new Uint8Array(await (await fetch('./beam_core.wasm')).arrayBuffer())),mode)
    : undefined;
  const lab=village??new Comparison(module);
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
    el('active').textContent=models[i];
    el('description').textContent=descriptions[i];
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
      if(url.searchParams.get('village')===mode) a.setAttribute('aria-current','page');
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
  select(1);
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
