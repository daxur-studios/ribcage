// Plan 034. Overhead X/Z projection of the actual nodes and ray stops.
import { Core } from '../src/core.ts';
import { engines, PlumeCrossing, standZ } from '../src/plume-crossing.ts';

const el=(id:string)=>document.getElementById(id)!;
const canvas=el('view') as HTMLCanvasElement;
const ctx=canvas.getContext('2d')!;
const play=el('play') as HTMLButtonElement;
const sliders=['a','b'].map(id=>el(id) as HTMLInputElement);
const presets={off:[0,0],single:[100,0],half:[50,50],both:[100,100]};

function rect(x:number,z:number,w:number,h:number,c:string,r=0) {
  ctx.fillStyle=c;
  ctx.beginPath();
  ctx.roundRect(x-w/2,z-h/2,w,h,r);
  ctx.fill();
}
function label(x:number,z:number,text:string,c:string) {
  ctx.font='bold 0.34px system-ui';
  ctx.fillStyle=c;
  ctx.textAlign='center';
  ctx.fillText(text,x,z);
}

function draw(s:PlumeCrossing,path:Path2D) {
  const w=canvas.width,h=canvas.height;
  const scale=Math.min(w/14.6,h/13.9);
  ctx.resetTransform();
  ctx.clearRect(0,0,w,h);
  ctx.setTransform(scale,0,0,scale,w/2,h/2-2.15*scale);
  const span=w/scale;
  for (let i=-40;i<=40;i++) {
    rect(i,0,.014,80,'#243b4a');
    rect(0,i,span,.014,'#243b4a');
  }
  rect(0,0,span,2.66,'#3b5260');
  for (const z of [-1.26,1.26]) rect(0,z,span,.045,'#d7d9cc');
  for (let i=-20;i<=20;i++) rect(i*1.6,0,.83,.04,'#8396a1');
  for (let z=2;z<=8;z+=2) {
    label(-6.43,z+.1,z+' m','#90b1c5');
    rect(-5.6,z,.6,.04,'#90b1c5');
  }
  ctx.strokeStyle='#62e2d5';
  ctx.lineWidth=.06;
  ctx.stroke(path);
  for (const [i,x] of engines.entries()) {
    const z=standZ, lit=s.burns[i]?.exhaust[2]??0;
    rect(x,z-.6,1.4,1.32,'#0c1622',.12);
    for (const sign of [-1,1]) rect(x+.54*sign,z-.62,.1,1.08,'#718695');
    rect(x,z-.7,.76,.99,'#c7d3d8',.1);
    rect(x,z-.86,.78,.22,'#f2a037');
    rect(x,z-.27,.4,.5,'#596d7c');
    rect(x,z-.06,.52,.12,lit?'#fff7b1':'#8c9da7');
    label(x,z-1.45,i?'B':'A','#ffcd75');
    if (!lit) continue;
    const gradient=ctx.createLinearGradient(0,z,0,z+5.8);
    gradient.addColorStop(0,'#fffadc');
    gradient.addColorStop(.17,'#ffb540');
    gradient.addColorStop(1,'#ef642110');
    ctx.globalCompositeOperation='lighter';
    for (const ray of s.traces[i]) {
      ctx.beginPath();
      ctx.moveTo(ray.origin[0],ray.origin[2]);
      ctx.lineTo(ray.end[0],ray.end[2]);
      ctx.lineWidth=.045;
      ctx.strokeStyle=gradient;
      ctx.globalAlpha=lit/4000*(ray.part<0?.12:.28);
      ctx.stroke();
    }
    ctx.globalAlpha=1;
    ctx.globalCompositeOperation='source-over';
  }

  const p=s.p;
  ctx.save();
  ctx.translate(s.x,s.z);
  ctx.rotate(Math.atan2(p[2]-p[5],p[0]-p[3]));
  rect(.06,.09,2.72,1.88,'#07101a99',.24);
  rect(0,0,2.25,1.23,'#dae4e3',.12);
  rect(-.1,0,1.76,1.1,'#ffb53c',.08);
  rect(.54,0,.4,.96,'#203442',.07);
  rect(-.59,0,.54,.83,'#3b515e',.05);
  for (let i=0;i<4;i++) rect(-.76+i*.11,0,.04,.65,'#9fb2bc');
  for (const sign of [-1,1]) rect(1.1,sign*.39,.08,.26,'#fff5b8');
  ctx.restore();
  for (const w of s.chassis.wheels) {
    const a=w.hinge[3]*3,b=w.hinge[4]*3;
    ctx.save();
    const x=(p[a]+p[b])/2,z=(p[a+2]+p[b+2])/2;
    ctx.translate(x,z);
    const angle=Math.atan2((p[a]-p[b])*w.side,(p[b+2]-p[a+2])*w.side);
    ctx.rotate(angle);
    rect(0,0,.88,.38,'#081722',.07);
    for (const id of w.nodes.slice(0,-2)) {
      if (p[3*id+1]<=p[a+1] || id%2) continue;
      const u=(p[id*3]-x)*Math.cos(angle)+(p[id*3+2]-z)*Math.sin(angle);
      rect(u,0,.05,.29,s.temperatures[id]>320?'#ff845a':'#708390');
    }
    ctx.restore();
  }
  for (const rays of s.traces) for (const {part,end:[x,,z]} of rays) if (part>=0) {
    rect(x,z,.19,.19,'#fa582337',.095);
    rect(x,z,.067,.067,'#fffcaa',.033);
  }
}

async function start() {
  const core=await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  let sim=new PlumeCrossing(core),path=new Path2D();
  let running=false,last=0,acc=0;
  const bars=sim.plume.parts.map(part=>{
    const row=document.createElement('span'),value=document.createElement('b');
    row.append(part.name,value);
    el('parts').append(row);
    return {row,value};
  });
  function render() {
    draw(sim,path);
    el('time').textContent=(sim.tick/60).toFixed(2)+' / 4 s';
    el('drift').textContent=Math.abs(sim.z).toFixed(2)+' m';
    el('temp').textContent=Math.round(sim.peak)+' K';
    bars.forEach(({row,value},i)=>{
      value.textContent=(sim.loads[i]/1000).toFixed(2);
      row.style.setProperty('--w',Math.min(100,sim.loads[i]/40)+'%');
    });
    play.textContent=running?'Pause':sim.tick===240?'Replay':sim.tick?'Resume':'Drive';
  }
  function throttle() {
    for (const s of sliders) el(s.id+'n').textContent=s.value+'%';
    for (const [id,values] of Object.entries(presets))
      el(id).setAttribute('aria-pressed',String(sliders.every((s,i)=>+s.value===values[i])));
  }
  function reset() {
    running=false;
    sim.free();
    sim=new PlumeCrossing(core);
    path=new Path2D();
    path.moveTo(sim.x,sim.z);
    acc=0;
    render();
  }
  for (const [id,values] of Object.entries(presets)) el(id).onclick=()=>{
    sliders.forEach((s,i)=>s.value=String(values[i]));
    throttle();
    reset();
  };
  for (const s of sliders) s.oninput=throttle;
  el('reset').onclick=reset;
  play.onclick=()=>{
    if (sim.tick===240) reset();
    running=!running;
    last=performance.now();
    render();
  };
  function frame(now:number) {
    if (running) {
      acc+=Math.max(0,Math.min(100,now-last))*((el('slow') as HTMLInputElement).checked?.03:.06);
      last=now;
      while (acc>=1 && running) {
        sim.step(+sliders[0].value/100,+sliders[1].value/100,true);
        path.lineTo(sim.x,sim.z);
        acc--;
        if (sim.tick===240) running=false;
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
  throttle();
  path.moveTo(sim.x,sim.z);
  play.disabled=false;
  requestAnimationFrame(frame);
}
start().catch(e=>el('time').textContent=String(e));
