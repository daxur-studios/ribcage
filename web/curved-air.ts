// Plan 034. Every arrow comes from the flow at a pinned aerodynamic station.
import { Core } from '../src/core.ts';
import { World, type FrameMotion } from '../src/world.ts';
import { CommandBatch } from '../src/commands.ts';

const el = (id:string) => document.getElementById(id)!;
const play = el('play') as HTMLButtonElement, lap = el('lap') as HTMLInputElement;
const arrows = el('arrows') as HTMLInputElement;
const modes = ['planet','inside','outside'] as const;
type Mode = typeof modes[number];
const tau = 2*Math.PI, radius = 100, count = 120, ticks = 360;
const ring = Array.from({length:count},(_,i) => [Math.sin(tau*i/count), Math.cos(tau*i/count)]);
const gold = '#ffc170', mint = '#79eee0', white = '#eef8ff';
let mode:Mode = 'planet', running = false, previous = 0, tick = 0, sign = 1;
let core:Core, world:World, frame:FrameMotion|undefined;
let flow:Float64Array;
const history:number[] = [];

function reset(next:Mode) {
  world?.free();
  world = new World(core);
  mode = next;
  sign = mode==='inside' ? -1 : 1;
  for (const id of modes) el(id).setAttribute('aria-pressed',String(id===mode));
  el('title').textContent = mode==='planet' ? 'Away from the planet' :
    mode==='inside' ? 'Towards the spin axis' : 'Away from the cylinder';
  el('detail').textContent = mode==='planet' ? 'The storm follows a great circle. Its lift points away from the centre throughout the lap.' :
    mode==='inside' ? 'The floor surrounds you. Rising air pushes the top sensor down the screen.' :
    'On the outside, lift reverses. Watch the same storm cross the top sensor again.';
  const b = new CommandBatch(), speed = tau*radius*60/ticks;
  frame = undefined;
  if (mode==='planet') {
    b.setPlanet({centre:[0,0,0],radius,g0:9.81});
    b.setVortex({base:[0,radius,0],speed:40,radius:88,east:speed});
  } else {
    frame = {pivot:[0,0,0],alpha:[0,0,0],residual:[0,0,0],omega:[0,0,mode==='inside' ? -.31 : 0],
      cylinder:{axis:'z',bearing:-Math.PI,radius,side:mode}};
    b.setVortex({base:[0,0,0],speed:40,radius:88,east:-speed});
  }
  b.setAir(1.2,100,[0,0,0],340);
  b.setWeather({east:mode==='planet'?6:-6,north:0,gust:.24,shear:.4});
  for (const [i,[x,y]] of ring.entries()) {
    const r = radius+sign*10;
    b.addNode(r*x,r*y,0,0,0);
    b.addNode(r*x-y,r*y+x,0,0,0);
    b.addAeroElement(1,[1,1,0,1,0]);
    b.addAeroNode(i,2*i,1);
    b.setAeroFrame(i,[2*i+1,2*i]);
  }
  if (world.apply(b).rejected) throw Error('Invalid sensor or weather');
  history.length = 0;
  tick = -1;
  advance();
  el('density').textContent = world.airDensityAt(0,radius+sign*10,0,frame).toFixed(3)+' kg/m³';
  setRunning(false);
}

function advance() {
  if (frame) world.stepInFrame(frame); else world.step();
  tick++;
  const sample = world.aero();
  flow = sample.flow;
  history.push(flow[1]*sign);
  el('force').textContent = (sample.force[1]>0?'↑ ':sample.force[1]<0?'↓ ':'')+Math.abs(sample.force[1]).toFixed(1)+' N';
}

function canvas(id:string) {
  const c = el(id) as HTMLCanvasElement, ctx = c.getContext('2d')!;
  const d = Math.min(2,devicePixelRatio), w = c.clientWidth, h = c.clientHeight;
  if (c.width!==Math.round(w*d) || c.height!==Math.round(h*d)) {
    c.width = Math.round(w*d);
    c.height = Math.round(h*d);
  }
  ctx.setTransform(d,0,0,d,0,0);
  ctx.clearRect(0,0,w,h);
  ctx.lineCap = 'round';
  return {ctx,w,h};
}

function draw() {
  const {ctx:g,w,h} = canvas('map');
  const scale = Math.min(w,h)/2, r = scale*(sign<0?.83:.65), ringR = r*(1+sign*.1);
  const boost = scale/170;
  g.translate(w/2,h/2);
  const circle = (x:number,y:number,r:number,color:string,width=0) => {
    g.beginPath(); g.arc(x,y,r,0,tau);
    if (width) { g.strokeStyle=color; g.lineWidth=width; g.stroke(); }
    else { g.fillStyle=color; g.fill(); }
  };
  const text = (s:string,y:number,color:string,size:number) => {
    g.textAlign='center'; g.fillStyle=color; g.font='600 '+size+'px system-ui'; g.fillText(s,0,y);
  };
  circle(0,0,r,'#091c2c');
  if (mode==='planet') {
    g.save();
    g.beginPath(); g.arc(0,0,r,0,tau); g.clip();
    const sea = g.createLinearGradient(-r,-r,r,r);
    sea.addColorStop(0,'#267585'); sea.addColorStop(1,'#123552');
    g.fillStyle = sea; g.fillRect(-r,-r,2*r,2*r);
    for (let k=-4;k<=4;k++) {
      g.beginPath();
      if (k>=0) g.ellipse(0,0,r*(.1+k*.21),r,0,0,tau);
      g.moveTo(-r,r*k/5); g.lineTo(r,r*k/5);
      g.strokeStyle='#add6dd28'; g.lineWidth=1; g.stroke();
    }
    g.restore();
  } else {
    circle(0,0,r-sign*8,'#385166',16);
    for (let i=0;i<count;i+=2) {
      const [x,y]=ring[i];
      circle((r-sign*8)*x,-(r-sign*8)*y,2,'#a6bfd1');
    }
    circle(0,0,5,'#6a8daa');
  }
  circle(0,0,r,'#8bbccb',1.5);
  circle(0,0,ringR,'#335567',1);
  // Mark the strongest measured rise, without computing the storm path in JS.
  let peak=0, best=-Infinity;
  for (const [i,[x,y]] of ring.entries()) {
    const u=flow[3*i],v=flow[3*i+1],lift=sign*(x*u+y*v);
    if (lift>best) { best=lift; peak=i; }
    if (lift>0.1) circle(x*ringR,-y*ringR,2+lift*boost*.44,'#ffba602f');
    if (!arrows.checked || (i%3 && lift<.1)) continue;
    const len=Math.hypot(u,v)*boost;
    g.save(); g.translate(x*ringR,-y*ringR); g.rotate(Math.atan2(-v,u));
    g.strokeStyle=lift>.1?gold:mint; g.lineWidth=lift>.1?2.7:1.8;
    g.beginPath(); g.moveTo(0,0); g.lineTo(len,0);
    const tip=Math.min(5,len*.52);
    g.lineTo(len-tip,-tip*.7); g.moveTo(len,0); g.lineTo(len-tip,tip*.7);
    g.stroke(); g.restore();
  }
  circle(ring[peak][0]*ringR,-ring[peak][1]*ringR,5,gold);
  circle(0,-ringR,8,white,2);
  text(mode==='planet'?'PLANET':mode==='inside'?'INNER WALL':'OUTER WALL',-16,white,15);
  text('100 m radius',27,'#b5d7e5',14);
  const {ctx:c,w:width,h:height} = canvas('signal');
  for (let i=0;i<=6;i++) {
    const x=4+(width-8)*i/6;
    c.strokeStyle='#325068'; c.beginPath(); c.moveTo(x,5); c.lineTo(x,height-21); c.stroke();
    c.fillStyle='#a2c5d6'; c.font='12px system-ui'; c.textAlign=i===0?'left':i===6?'right':'center';
    c.fillText(i+'s',x,height-3);
  }
  c.beginPath();
  for (const [i,v] of history.entries()) c.lineTo(4+(width-8)*i/ticks,height-21-v*(height-29)/28);
  c.strokeStyle=gold; c.lineWidth=3; c.stroke();
  el('lift').textContent=history[tick].toFixed(1)+' m/s';
  lap.value=String(tick);
  el('time').textContent=(tick/60).toFixed(2)+' / 6 s';
}

function setRunning(on:boolean) {
  previous=performance.now();
  running=on;
  play.textContent=on?'Pause':tick===ticks?'Replay':'Play';
  draw();
}

function animate(now:number) {
  if (running) {
    const n=Math.min(8,Math.floor((now-previous)*.06),ticks-tick);
    if (n>0) {
      for(let i=0;i<n;i++) advance();
      previous+=n/.06;
      if (tick===ticks) setRunning(false); else draw();
    }
  }
  requestAnimationFrame(animate);
}

async function start() {
  core=await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  reset('planet');
  for (const id of modes) el(id).onclick=()=>reset(id);
  play.disabled=false;
  play.onclick=()=>{
    if (tick===ticks) reset(mode);
    setRunning(!running);
  };
  lap.oninput=()=>{
    const target=Number(lap.value);
    if(target<tick) reset(mode);
    while(tick<target) advance();
    setRunning(false);
  };
  arrows.onchange=draw;
  window.addEventListener('resize',draw);
  requestAnimationFrame(animate);
}
void start();
