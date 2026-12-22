// Plan 034. Side projection. Orange and mint segments are the solver's
// actual samples. The arrows query the same ground flow as the panels.
import { Core } from '../src/core.ts';
import { Deflector, duration, nozzleY, settings, type Setting, sweep } from '../src/plume-deflector.ts';
import { heightAt } from '../src/terrain.ts';
import { MATERIALS } from '../src/parts/material.ts';

const el=(id:string)=>document.getElementById(id)!;
const canvas=el('view') as HTMLCanvasElement,c=canvas.getContext('2d')!;
const play=el('play') as HTMLButtonElement;
const slider=(id:string)=>el(id) as HTMLInputElement;
const power=slider('power'),rail=slider('rail');
const sand=slider('sand'),thin=slider('thin');
const mint='#81f2dd',amber='#ffc16a',ice='#ebf8ff';
const kn=(n:number)=>(n/1000).toFixed(2)+' kN';

function draw(s:Deflector) {
  const w=canvas.clientWidth,h=canvas.clientHeight;
  const left=s.deck.centre(0),right=s.deck.centre(1);
  const bed=s.bed;
  // Keep the crater in frame when a panel slides out of view.
  const lo=bed?-4.85:Math.min(-4.85,left[0]-1.2),hi=bed?4.85:Math.max(4.85,right[0]+1.2);
  const scale=Math.min(w/(hi-lo),(h-68)/(bed?5.8:5));
  const floor=h/2+(bed?1.55:2)*scale;
  const X=(x:number)=>w/2+(x-(lo+hi)/2)*scale,Y=(y:number)=>floor-scale*y;
  c.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
  const sky=c.createLinearGradient(0,0,0,h);
  sky.addColorStop(0,'#0f2334');
  sky.addColorStop(1,'#25475b');
  c.fillStyle=sky;
  c.fillRect(0,0,w,h);
  function line(x:number,y:number,u:number,v:number,color:string,width=1) {
    c.beginPath();c.moveTo(X(x),Y(y));c.lineTo(X(u),Y(v));
    c.strokeStyle=color;c.lineWidth=width;c.stroke();
  }
  function box(x:number,y:number,a:number,b:number,color:string) {
    c.fillStyle=color;
    c.fillRect(X(x-a/2),Y(y+b/2),scale*a,scale*b);
  }
  function label(x:number,y:number,text:string,color:string,big=false) {
    c.fillStyle=color;c.textAlign='center';
    c.font='600 '+(w<650?big?14:11:big?21:14)+'px system-ui';
    c.fillText(text,x,y);
  }

  const span=Math.ceil(w/scale)+1;
  for (let i=-span;i<=span;i++) line(i,0,i,20,'#ffffff0d');
  for (let i=1;i<=12;i++) line(-span,i,span,i,'#ffffff0d');
  if (bed) {
    // Centre slice through the evolving ground. Rays at other z can
    // stop above this line in the side projection.
    const sand=c.createLinearGradient(0,floor,0,h);
    sand.addColorStop(0,'#a6784f');sand.addColorStop(1,'#281f24');
    c.beginPath();
    for (let i=-4*span;i<=4*span;i++) c.lineTo(X(i/4),Y(heightAt(bed.patch,i/4,0)));
    c.strokeStyle='#ffdda1';c.lineWidth=3;c.stroke();
    c.lineTo(w,h);c.lineTo(0,h);c.fillStyle=sand;c.fill();
    for (const side of [-1,1]) line(3*side,0,span*side,0,'#a0bfcb',5);
    c.setLineDash([4,5]);line(-3,0,3,0,'#ffdda18c');c.setLineDash([]);
    for (const centre of [-2,0,2]) {
      let x=centre,depth=0;
      for (let i=centre-1;i<centre+1;i+=bed.patch.cell) {
        const d=-heightAt(bed.patch,i,0);
        if (d>depth) { depth=d; x=i; }
      }
      if (depth>.02 || centre===0) label(X(x),Y(-depth)+19,Math.round(depth*100)+' cm',ice);
    }
  } else {
    c.fillStyle='#0f2332';c.fillRect(0,floor,w,h-floor);
    line(-span,0,span,0,'#a0bfcb',3);
    for (let i=-span;i<=span;i++) {
      line(i,0,i,-.1,'#8aabbc',2);
      if (!(i%2) && floor+66<h) label(X(i),floor+26,i+' m','#86acbd');
    }
  }
  // Gantry and nozzle.
  box(0,5,.42,1.6,'#48637b');
  box(0,4.28,.72,.26,'#98b5c6');
  for (let k=0;k<8;k++) box(0,4.1-k*.06,.4+.065*k,.065,k%2?'#59768b':'#6b8b9d');
  box(0,nozzleY+.02,1,.09,'#d5e8ef');
  box(0,nozzleY,.36,.055,s.traces.length?amber:'#334456');
  for (const ray of s.traces) {
    const [x,y]=ray.origin,[u,v]=ray.end;
    line(x,y,u,v,ray.turned?'#7fffe45a':'#ffb34859',Math.max(1,scale*.044));
    if (ray.part!==-1) box(u,v,.055,.065,ray.turned?mint:'#fff1aa');
  }
  // Actual front edge of the plate and its centre on the carriage.
  const [ax,ay,,bx,by]=s.p;
  if (!s.meltedAt || s.tick===s.meltedAt) {
    line(ax,ay,bx,by,'#091a2a',scale*.21);
    line(ax,ay,bx,by,s.peak>700?'#ffd56a':s.peak>410?'#ff8450':'#abc5d5',scale*.14);
    line(ax,ay,bx,by,'#ffffffa6',2);
    const x=(ax+bx)/2,y=(ay+by)/2;
    box(x,y,.25,.25,'#163040');box(x,y,.12,.12,mint);
  } else {
    box(ax,ay,.14,.14,amber);box(bx,by,.14,.14,amber);
  }
  for (let k=-16;k<=16;k++) {
    const x=k*.5;
    const [v]=s.pad.sample(x,.28,0);
    if (Math.abs(v)<.5) continue;
    const d=Math.sign(v)*Math.min(.4,.035*Math.abs(v));
    const a=x+d;
    line(x,.28,a,.28,mint,2);
    for (const side of [-1,1]) line(a,.28,a-d*.35,.28+side*Math.abs(d)*.24,mint,2);
  }

  for (const [i,centre] of [left,right].entries()) {
    const color=i?'#fbbc71':'#9ce3ff';
    const start=i?3.65:-3.65;
    line(start,-.04,centre[0],-.04,color,4);
    // The front face of each rigid panel, traced through its four nodes.
    const p=s.deck.p;
    const point=(k:number)=>[X(p[24*i+3*k]),Y(p[24*i+3*k+1])] as const;
    c.beginPath();
    for (const k of [0,1,5,4]) c.lineTo(...point(k));
    c.closePath();c.fillStyle='#193346';c.fill();
    c.strokeStyle=color;c.lineWidth=Math.max(2,scale*.085);c.stroke();
    c.beginPath();c.moveTo(...point(0));c.lineTo(...point(5));
    c.moveTo(...point(1));c.lineTo(...point(4));c.lineWidth=2;c.stroke();
    const u=Math.max(47,Math.min(w-47,X(centre[0])));
    label(u,Y(centre[1]+.6)-23,X(centre[0])>w?'RIGHT →':X(centre[0])<0?'← LEFT':i?'RIGHT':'LEFT',color);
    label(u,Y(centre[1]+.6)-4,s.deck.travel(i).toFixed(2)+' m',ice,true);
  }
  label(w/2,h-14,w<650?'Orange · direct    /    Mint · redirected':'Orange · direct exhaust     /     Mint · deflected exhaust and ground wash',ice);
}

async function start() {
  const core=await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  const trial=new URLSearchParams(location.search).has('sand');
  sand.checked=thin.checked=trial;
  let mode:Setting=trial?'right':'sweep',auto=!trial;
  rail.value=String(settings[mode].offset*100);
  const create=()=>new Deflector(core,mode,{sand:sand.checked,thin:thin.checked});
  let s=create();
  let running=false,last=0,acc=0;
  function render() {
    draw(s);
    el('time').textContent=(s.tick/60).toFixed(2)+' / 4 s';
    el('powerN').textContent=power.value+'%';
    el('pos').textContent=(+rail.value/100).toFixed(2)+' m';
    el('temp').textContent=Math.round(s.peak)+' K';
    el('state').textContent=s.meltedAt?'Melted at '+(s.meltedAt/60).toFixed(2)+' s':
      thin.checked?'Intact · '+MATERIALS.aluminium.heatStrength.at(-1)![0]+' K limit':'Heavy plate';
    el('first').textContent=s.bed?'Deepest point':'Shield coverage';
    el('second').textContent=s.bed?'Sand removed':'Shield reaction';
    el('load').textContent=s.bed?Math.round(s.bed.mass)+' kg':kn(s.reaction);
    el('direct').textContent=kn(s.pad.direct);
    el('turned').textContent=kn(s.pad.turned);
    el('wash').textContent=kn(s.pad.thrust);
    el('coverage').textContent=s.bed?Math.round(100*s.bed.depth)+' cm':Math.round(100*s.intercepted)+'%';
    play.textContent=running?'Pause':s.tick===duration?'Replay':s.tick?'Resume':'Fire';
    for (const id of Object.keys(settings)) el(id).setAttribute('aria-pressed',String(id===mode && (auto || (mode!=='sweep' && +rail.value===100*settings[mode].offset))));
  }
  function reset() {
    running=false;
    s.free();
    s=create();
    if (auto) rail.value=String(s.offset*100);
    acc=0;
    render();
  }
  for (const id of Object.keys(settings) as Setting[]) el(id).onclick=()=>{
    mode=id;
    auto=id==='sweep';
    rail.value=String(settings[id].offset*100);
    reset();
  };
  power.oninput=render;
  sand.onchange=thin.onchange=reset;
  rail.oninput=()=>{auto=false;render()};
  el('reset').onclick=()=>{
    auto=mode==='sweep';
    rail.value=String(settings[mode].offset*100);
    reset();
  };
  play.onclick=()=>{
    if (s.tick===duration) reset();
    running=!running;
    last=performance.now();
    render();
  };
  function frame(now:number) {
    if (running) {
      acc+=Math.max(0,Math.min(100,now-last))*(slider('slow').checked?.03:.06);
      last=now;
      while (acc>=1 && running) {
        s.offset=auto?sweep(s.tick):+rail.value/100;
        if (auto) rail.value=String(100*s.offset);
        s.step(+power.value/100,true);
        acc--;
        if (s.tick===duration) running=false;
      }
      render();
    }
    requestAnimationFrame(frame);
  }
  new ResizeObserver(()=>{
    canvas.width=Math.round(canvas.clientWidth*devicePixelRatio);
    canvas.height=Math.round(canvas.clientHeight*devicePixelRatio);
    render();
  }).observe(canvas);
  play.disabled=false;
  requestAnimationFrame(frame);
}
start().catch(e=>el('time').textContent=String(e));
