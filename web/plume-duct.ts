import { Core } from '../src/core.ts';
import { duration } from '../src/plume-deflector.ts';
import { PlumeDuct, type DuctMode, exitX, exitY, joints, missing, plateX, plateY, shields } from '../src/plume-duct.ts';

const el=(id:string)=>document.getElementById(id)!;
const play=el('play') as HTMLButtonElement, throttle=el('throttle') as HTMLInputElement;
const view=el('view') as HTMLCanvasElement, c=view.getContext('2d')!;
const layouts={
  single:['One turn allowed','The first shield redirects the exhaust. The second absorbs what remains. Watch the temperature.'],
  full:['Back up the other side','Eight angled shields turn the jet. Each takes some heat and momentum. The returning flow lifts a plate against springs.'],
  gap:['Shield 3 removed','After two turns the jet escapes through the gap. The pad takes the impact and the plate stays still.'],
};
const gold='#ffbd69',mint='#80f0db',steel='#b9d4e8';
let core:Core, s:PlumeDuct, running=false, last=0;

function draw() {
  const w=view.clientWidth,h=view.clientHeight,dpr=devicePixelRatio;
  if (view.width!==Math.round(w*dpr) || view.height!==Math.round(h*dpr)) {
    view.width=Math.round(w*dpr);
    view.height=Math.round(h*dpr);
  }
  const scale=Math.min(w/8,h/6.6);
  c.setTransform(dpr,0,0,dpr,0,0);
  c.fillStyle='#122537';
  c.fillRect(0,0,w,h);
  c.translate(w/2,h/2+2.8*scale);
  c.scale(scale,scale);
  function line(x:number,y:number,u:number,v:number,color:string,width:number) {
    c.beginPath(); c.moveTo(x,-y); c.lineTo(u,-v);
    c.strokeStyle=color; c.lineWidth=width; c.stroke();
  }
  function label(x:number,y:number,value:string,color=steel) {
    c.fillStyle=color;
    c.font='bold .19px system-ui';
    c.textAlign='center';
    c.fillText(value,x,-y);
  }
  for(let k=-20;k<=20;k++) {
    line(k,-20,k,20,'#203749',.009);
    line(-20,k,20,k,'#203749',.009);
  }
  line(-20,-.05,20,-.05,'#557288',.1);
  label(-2.7,-.34,'Hard pad');
  const y=plateY+s.rise;
  // Dotted unloaded height and two spring guides.
  c.setLineDash([.07,.07]);
  line(plateX-.9,plateY,plateX+.9,plateY,'#6896a8',.025);
  c.setLineDash([]);
  for (const x of [plateX-.48,plateX+.48]) {
    const top=5.42;
    line(x,y,x,top,'#476a81',.035);
    for (let i=0;i<12;i++) {
      const dx=i%2?.074:-.074,dy=(top-y)/12;
      line(x+dx,y+i*dy,x-dx,y+(i+1)*dy,steel,.023);
    }
  }
  line(plateX-.73,5.45,plateX+.73,5.45,'#7092a7',.11);
  line(plateX-.6,y,plateX+.6,y,mint,.15);
  label(plateX,5.71,'Spring plate',mint);
  // Nozzle bell.
  c.fillStyle='#698da6';
  c.fillRect(exitX-.21,-5.46,.42,.6);
  c.beginPath();
  c.moveTo(exitX-.16,-5.15); c.lineTo(exitX+.16,-5.15);
  c.lineTo(exitX+.42,-exitY); c.lineTo(exitX-.42,-exitY);
  c.fillStyle=steel; c.fill();
  line(exitX-.42,exitY,exitX+.42,exitY,gold,.06);
  label(exitX,5.71,'Engine',gold);
  for (let i=0;i<shields;i++) {
    const [x,y]=joints[i],[u,v]=joints[i+1];
    const span=Math.hypot(v-y,u-x);
    const dx=(v-y)/span,dy=(x-u)/span, gap=s.mode==='gap' && i===missing;
    if (gap) c.setLineDash([.07,.07]);
    line(x+.09*dx,y+.09*dy,u+.09*dx,v+.09*dy,gap?'#ec9066':'#799ab1',gap?.03:.18);
    c.setLineDash([]);
    label((x+u)/2+.4*dx,(y+v)/2+.4*dy-.05,gap?'×':String(i+1),gap?gold:steel);
    c.beginPath(); c.arc(x,-y,.09,0,Math.PI*2);
    c.fillStyle='#203749'; c.fill();
  }
  // Actual ray segments. Light pulses show direction only.
  c.lineCap='round';
  for (const {origin:[x,y],end:[u,v]} of s.traces) line(x,y,u,v,'#ffae4730',.042);
  for (const {origin:[x,y],end:[u,v],turned} of s.traces) {
    if (!turned && x!==exitX) continue;
    line(x,y,u,v,'#ffbf5714',.16);
    const t=(s.tick%24)/24;
    line(x+(u-x)*t,y+(v-y)*t,x+(u-x)*(.85*t+.15),y+(v-y)*(.85*t+.15),'#fff9cb55',.044);
  }
  c.lineCap='butt';
  if (s.lift>0) label(plateX-.93,y+.12,'↑',mint);
  if (s.pad.count) label(s.pad.patches[0].x,-.34,'Impact',gold);
  const force=(v:number)=>(v/1000).toFixed(2)+' kN';
  el('count').textContent=s.loaded+' shields under load';
  el('lift').textContent=force(s.lift);
  el('down').textContent=force(s.down);
  el('pad').textContent=force(s.pad.turned);
  el('rise').textContent=s.rise.toFixed(2)+' m';
  el('temp').textContent=Math.round(Math.max(...s.temperatures))+' K';
  el('thrust').textContent=force(s.tick?-s.stand.engineBurns()[0].exhaust[1]:0);
  el('clock').textContent=(s.tick/60).toFixed(2)+' s';
}

function setRunning(on:boolean) {
  running=on;
  last=performance.now();
  play.textContent=on?'Pause':s.tick===duration?'Replay':s.tick?'Resume':'Fire';
  draw();
}
function reset(mode:DuctMode) {
  s?.free();
  s=new PlumeDuct(core,mode);
  for (const id in layouts) el(id).setAttribute('aria-pressed',String(id===mode));
  [el('title').textContent,el('detail').textContent]=layouts[mode];
  setRunning(false);
}
function frame(now:number) {
  if (running) {
    const steps=Math.min(6,duration-s.tick,Math.floor((now-last)*.06));
    for (let i=0;i<steps;i++) s.step(throttle.valueAsNumber/100,i===steps-1);
    if (steps>0) {
      last+=steps*1000/60;
      if (s.tick===duration) setRunning(false);
      else draw();
    }
  }
  requestAnimationFrame(frame);
}
async function start() {
  core=await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  reset('full');
  for (const id of Object.keys(layouts) as DuctMode[]) el(id).onclick=()=>reset(id);
  el('reset').onclick=()=>reset(s.mode);
  play.disabled=false;
  play.onclick=()=>{
    if (s.tick===duration) reset(s.mode);
    setRunning(!running);
  };
  throttle.oninput=()=>el('percent').textContent=throttle.value+'%';
  window.addEventListener('resize',draw);
  requestAnimationFrame(frame);
}
void start();
