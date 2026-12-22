import { Core } from '../src/core.ts';
import { decks, descent, storms } from '../src/giant-descent.ts';
import { giantWind } from '../src/giant-wind.ts';
import { cameraAt, approach, release, duration } from './giant-camera.ts';
import { giantSky } from './giant-sky.ts';

const el = (id: string) => document.getElementById(id)!;
const canvas = el('scene') as HTMLCanvasElement;
const overlay = el('vectors') as HTMLCanvasElement;
const ctx = overlay.getContext('2d')!;
const play = el('play') as HTMLButtonElement;
const seek = el('seek') as HTMLInputElement;
const quality = el('detail') as HTMLSelectElement;

let time = 0, running = false, yaw = 0, pitch = 0;
let orbitLight = true, beams = true, arrows = false;

function arrow(x: number, y: number, dx: number, dy: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.atan2(dy, dx));
  const len = Math.hypot(dx, dy);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(len, 0);
  ctx.lineTo(len - 5, -3.5);
  ctx.moveTo(len, 0);
  ctx.lineTo(len - 5, 3.5);
  ctx.stroke();
  ctx.restore();
}

// Invert the camera rotations used by the sphere shader.
function vectors(date: number, zoom: number, lon: number, lat: number) {
  const field = giantWind(date, storms);
  const scale = overlay.height * zoom;
  const project = ({x,y,z}: {x:number; y:number; z:number}) => {
    const a = x*Math.cos(lon)-z*Math.sin(lon);
    const b = x*Math.sin(lon)+z*Math.cos(lon);
    return [a, y*Math.cos(lat)-b*Math.sin(lat), y*Math.sin(lat)+b*Math.cos(lat)];
  };
  for (let j = -6; j <= 6; j++) {
    const y = j / 7, c = Math.sqrt(1 - y*y);
    for (let i = 0; i < 36; i++) {
      const p = {x: c*Math.sin(i*Math.PI/18), y, z: c*Math.cos(i*Math.PI/18)};
      const [x, up, front] = project(p);
      const [u, v] = project(field(p, 0, 0));
      if (front > .25 && Math.hypot(u,v)>36)
        arrow(overlay.width/2+x*scale, overlay.height/2-up*scale, u*.19, -v*.19);
    }
  }
}

async function start() {
  const core = await Core.load(new Uint8Array(await (await fetch('./beam_core.wasm')).arrayBuffer()));
  const path = descent(core);
  const paint = giantSky(canvas);
  const metrics = ['Height','Pressure','Wind','Updraft','Drift'].map(title=>{
    const box=document.createElement('div');
    const name=document.createElement('dt'), value=document.createElement('dd');
    name.textContent=title;
    box.append(name,value);
    el('read').append(box);
    return value;
  });
  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const { survey:orbit, flying, span, point, view } = cameraAt(path,time,w/h,yaw,pitch);
    const { date, zoom } = view;
    const level = quality.selectedIndex;
    // Keep pixel footprints continuous through the change in drawing cost.
    const ratio = Math.min(1, (orbit ? 1350 : [900,1350,580][level])/w);
    if (canvas.width !== Math.round(w*ratio) || canvas.height !== Math.round(h*ratio)) {
      canvas.width = Math.round(w*ratio);
      canvas.height = Math.round(h*ratio);
    }
    if (overlay.width !== w || overlay.height !== h) {
      overlay.width = w;
      overlay.height = h;
    }
    paint({...view, rays:beams, aurora:orbitLight,
      steps:[48,72,30][level], clouds:true}, point);
    ctx.clearRect(0,0,w,h);
    ctx.lineWidth=2;
    ctx.shadowBlur=4;
    ctx.shadowColor='#030b1e';
    ctx.strokeStyle='#a3ffef';
    const [x,y,z]=point.km, [east,up,south]=point.wind;
    if (arrows && orbit) {
      ctx.globalAlpha=Math.min(1,approach-time);
      vectors(date,zoom,view.yaw,view.pitch);
      ctx.globalAlpha=1;
    }
    if (arrows && span<17500) {
      ctx.globalAlpha=Math.min(1,(17500-span)/12000);
      // Map inset, north up. The vertical component has its own readout.
      ctx.fillStyle='#08131ebb';
      ctx.beginPath();
      ctx.arc(w*.78,h*.46,57,0,2*Math.PI);
      ctx.fill();
      ctx.fillStyle='#e5fffd';
      ctx.font='bold 12px system-ui';
      ctx.textAlign='center';
      ctx.fillText('N',w*.78,h*.46-41);
      const hIce = decks[0]*1000;
      const wind = flying ? {x:east,y:-south} : giantWind(date,storms)({x:0,y:0,z:1},hIce,hIce);
      arrow(w*.78,h*.46+14,wind.x*.4,-wind.y*.4);
      ctx.fillText(flying?'WIND':'ICE DECK',w*.78,h*.46+38);
      ctx.globalAlpha=1;
    }
    el('read').style.display=flying?'flex':'none';
    const stage = y>31?'High haze':y>17?'Ice clouds':y>8?'Upper clearing':y> -6?'Amber clouds':
      y> -16?'Lower clearing':y> -36?'Deep storm':'Below the clouds';
    el('label').textContent=orbit?'01   /   Orbital survey':flying?'03   /   Probe telemetry':'02   /   Storm approach';
    el('stage').textContent=orbit?'24 hours of weather':flying?stage:'Northern flank';
    el('note').textContent=orbit?'Drag to look around  ·  Time lapse':!flying?
      'Camera height  ·  '+Math.round(y).toLocaleString('en-US')+' km above 1 bar':'Height relative to 1 bar  ·  Flight replay at 8.6×';
    [y.toFixed(1)+' km', point.bar.toFixed(2)+' bar', Math.hypot(east,south).toFixed(0)+' m/s',
      up.toFixed(1)+' m/s', Math.hypot(x,z).toFixed(1)+' km'].forEach((s,i)=>metrics[i].textContent=s);
    el('time').textContent=date<=-360?'T − '+(-date/3600).toFixed(1)+' h':!flying?'T − '+Math.ceil(-date)+' s':'T + '+point.seconds.toFixed(1)+' s';
    el('light').textContent=orbit?'Aurora':'Sun rays';
    for(const [id,on] of Object.entries({orbit,dive:!orbit,wind:arrows,light:orbit?orbitLight:beams}))
      el(id).setAttribute('aria-pressed',String(on));
    seek.value=String(Math.round(1000*time/duration));
    play.textContent=running?'Pause':time>=duration?'Replay':'Play';
  }
  let previous = 0;
  function advance(now: number) {
    if (!running) return;
    time = Math.min(duration,time+Math.max(0,now-previous)/1000);
    if (time>=approach && time<release) yaw=pitch=0;
    previous=now;
    if (time>=duration) running=false;
    draw();
    if (running && !stepped) frame=requestAnimationFrame(advance);
  }
  const stepped = new URLSearchParams(location.search).has('stepped');
  if (stepped) Object.assign(window, { stepGiant:(ms:number)=>advance(previous+ms) });
  let frame = 0;
  play.onclick=()=>{
    running=!running;
    if (time>=duration) time=yaw=pitch=0;
    previous=performance.now();
    if (running && !stepped) frame=requestAnimationFrame(advance);
    else { cancelAnimationFrame(frame); draw(); }
  };
  function jump(t: number) {
    cancelAnimationFrame(frame);
    running=false;
    time=t;
    yaw=pitch=0;
    draw();
  }
  el('orbit').onclick=()=>jump(0);
  el('dive').onclick=()=>jump(approach);
  el('wind').onclick=()=>{arrows=!arrows;draw();};
  el('light').onclick=()=>{
    if(time<approach)orbitLight=!orbitLight;
    else beams=!beams;
    draw();
  };
  quality.onchange=draw;
  seek.oninput=()=>jump(Number(seek.value)*duration/1000);
  canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove=e=>{
    if (!canvas.hasPointerCapture(e.pointerId) || (time>=approach && time<release)) return;
    yaw-=e.movementX*.004;
    pitch=Math.max(-1.16,Math.min(1.16,pitch+e.movementY*.004));
    draw();
  };
  window.addEventListener('resize',draw);
  if (new URLSearchParams(location.search).has('cost')) {
    // Synchronous one-pixel read includes the wait for the GPU, excludes
    // compositing, controls and the one-time flight. No readback in play.
    const gl=canvas.getContext('webgl2')!;
    const pixel=new Uint8Array(4);
    const rows=[];
    for (const name of ['sphere','aurora','approach','overlap','clear','clouds','rays','fast','fine']) {
      const orbit=name==='sphere'||name==='aurora';
      const width=orbit||name==='fine'?1280:name==='fast'?580:900;
      canvas.width=width;
      canvas.height=Math.round(width*9/16);
      const costs=[];
      for(let i=0;i<65;i++) {
        const f=i/65;
        const t = orbit ? f*approach : name==='approach' ? 10+5*f :
          name==='overlap' ? 16+5*f : release+f*(duration-release);
        const {point,view}=cameraAt(path,t,16/9);
        const before=performance.now();
        paint({...view,
          rays:!['clear','clouds'].includes(name),aurora:name==='aurora',
          steps:name==='fine'?72:name==='fast'?30:48,clouds:name!=='clear'},point);
        gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        if(i>=5)costs.push(performance.now()-before);
      }
      costs.sort((a,b)=>a-b);
      rows.push({name,width,median:costs[30],p95:costs[56]});
      await new Promise(resolve=>requestAnimationFrame(resolve));
    }
    console.table(rows);
    el('stage').dataset.cost=JSON.stringify(rows);
  }
  draw();
  play.disabled=false;
}

start().catch(error=>{el('stage').textContent=String(error);});
