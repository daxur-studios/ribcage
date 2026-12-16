import { writeNav } from './nav.ts';
import { Comparison, HZ, models, stats, WALL } from './valley-sim.ts';
import { valleyView } from './valley-view.ts';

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
  const lab = new Comparison(await WebAssembly.compile(await response.arrayBuffer()));
  const view = await valleyView(el('stage'),lab.runs[0].bed);
  let model=1, running=false, goal:number|null=null, accumulator=0;
  let redraw=true, last=performance.now(), lastStats=0, frames=0, elapsed=0;
  const end = +seek.max;

  function updateStats() {
    const measured = lab.costs.map(t=>t.length ? stats(t) : null);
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
      const run=lab.runs[model];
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
