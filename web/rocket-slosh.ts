import { Core, STEP_SECONDS as dt } from '../src/index.ts';
import { angle, length, parcelRadius, radius, slosh, steering,
  type Manoeuvre, type SloshFrame, type Vector } from './rocket-slosh-trial.ts';

const get = (id: string) => document.getElementById(id)!;
const time = get('time') as HTMLInputElement, rate = get('rate') as HTMLSelectElement;
const buttons = [...document.querySelectorAll<HTMLButtonElement>('nav button')];
const cards = [...document.querySelectorAll('article')];
const inks = cards.map(card => getComputedStyle(card).getPropertyValue('--ink').trim());
const stepped = new URLSearchParams(location.search).has('stepped');
const tilt = (f: SloshFrame) => angle([0,1,0], f.axis);
// Side camera looks normal to the commanded turn plane. The inset looks along the tank.
const up = (v: Vector) => (v[0]*steering[0] + v[2]*steering[1]) / Math.hypot(...steering);
const heading = (f: SloshFrame) => Math.atan2(up(f.axis), f.axis[1]);

function draw(f: SloshFrame, index: number, reference: SloshFrame) {
  const card = cards[index], ink = inks[index];
  card.querySelector('strong')!.textContent = tilt(f).toFixed(2) + '°';
  const fields = card.querySelectorAll('b');
  fields[0].textContent = f.centre[1].toFixed(2) + ' m';
  fields[1].textContent = f.rate.toFixed(2) + '°/s';
  const c = card.querySelector('canvas')!.getContext('2d')!;
  c.setTransform(2,0,0,2,0,0);
  c.clearRect(0,0,580,239);
  function line(x: number, y: number, u: number, v: number, colour: string, width = 1) {
    c.strokeStyle = colour; c.lineWidth = width;
    c.beginPath(); c.moveTo(x,y); c.lineTo(u,v); c.stroke();
  }
  function circle(x: number, y: number, r: number) {
    c.beginPath(); c.arc(x,y,r,0,2*Math.PI);
  }
  function cluster(end: boolean, size: number) {
    const s = Math.sin(heading(f)), a = Math.cos(heading(f));
    const vertical = (v: Vector) => up(v)*a-v[1]*s;
    const px = (p: Vector) => size*(end ? p[0] : p[1]-length/2);
    const py = (p: Vector) => -size*(end ? p[2] : p[0]*vertical(f.right)+p[2]*vertical(f.depth));
    const depth = (p: Vector) => end ? p[1] : p[2]*vertical(f.right)-p[0]*vertical(f.depth);
    const r = parcelRadius*size;
    for (const p of [...f.parcels].sort((a,b) => depth(a)-depth(b))) {
      const x = px(p), y = py(p);
      const g = c.createRadialGradient(x-r*.25,y-r*.35,0,x,y,r);
      g.addColorStop(0,ink); g.addColorStop(1,ink+'35');
      circle(x,y,r); c.fillStyle = g; c.fill();
      c.strokeStyle = ink+'90'; c.lineWidth = 1; c.stroke();
    }
    const x = px(f.centre), y = py(f.centre);
    for (const [colour,width] of [['#081322',6],['#fff',2.5]] as const) {
      line(x-8,y,x+8,y,colour,width); line(x,y-8,x,y+8,colour,width);
    }
  }
  // Re-centre each view on the shell to make the orientation easy to compare.
  for (let x = 22; x < 422; x += 25) for (let y = 17; y < 229; y += 25) {
    c.fillStyle = '#2b4158'; c.fillRect(x,y,1.6,1.6);
  }
  c.save();
  c.translate(220,120);
  c.setLineDash([5,5]);
  line(-208,0,207,0,'#607693');
  c.rotate(-heading(reference));
  if (index) line(-210,0,212,0,inks[0],2);
  c.setLineDash([]);
  c.rotate(heading(reference)-heading(f));
  function polygon(points: number[], colour: string) {
    c.fillStyle = colour; c.beginPath();
    for (let i = 0; i < points.length; i += 2) c.lineTo(points[i],points[i+1]);
    c.closePath(); c.fill();
  }
  const size = 72, w = size*length/2, h = radius*size;
  // Schematic nozzle and nose. Plumes identify the projected active bank.
  polygon([-155,-15,-194,-28,-194,28,-155,15], '#71849e');
  polygon([-160,-11,-194,-20,-194,20,-160,11], '#2e455f');
  polygon([w,-h,165,-33,201,0,165,33,w,h], '#7791ae');
  polygon([w,-h,165,-33,201,0,146,-2], '#d8e7f6');
  for (const sign of [-1,1]) {
    if (f.braking) polygon([158,sign*30,211,sign*23,158,sign*18], '#ffb168');
    if (f.turn) {
      const x = sign*w, d = sign*f.turn;
      polygon([x-7,d*h,x,d*(h+28),x+7,d*h], '#ffb168');
      polygon([x-4,d*h,x,d*(h+16),x+4,d*h], '#fff1cc');
    }
    c.fillStyle = '#9cb3ca';
    c.fillRect(sign*(w+4)-8,-h-3,16,2*h+6);
  }
  c.fillStyle = '#071523ce'; c.fillRect(-w,-h,2*w,2*h);
  c.lineWidth = 2; c.strokeStyle = '#afc2dc'; c.strokeRect(-w,-h,2*w,2*h);
  for (let j = -1; j <= 1; j++) line(j*size,-h,j*size,h,'#29405b');
  line(-w,0,w,0,'#394f68');
  cluster(false,size);
  c.restore();
  c.save();
  c.translate(504,114);
  circle(0,0,54); c.fillStyle = '#091421'; c.fill();
  c.strokeStyle = '#8398b1'; c.lineWidth = 2; c.stroke();
  line(-58,0,58,0,'#405877'); line(0,-58,0,58,'#405877');
  cluster(true,54/radius);
  c.textAlign = 'center'; c.fillStyle = '#aabed6'; c.font = '15px system-ui';
  c.fillText('End view',0,81);
  c.restore();
}

function plot(runs: SloshFrame[][], tick: number) {
  const canvas = get('plot') as HTMLCanvasElement, c = canvas.getContext('2d')!;
  const width = canvas.clientWidth;
  canvas.width = 2*width; canvas.height = 224; c.scale(2,2);
  const x = (t: number) => 34 + (width-48)*t/runs[0].at(-1)!.t;
  const y = (degrees: number) => 87-degrees*3.6;
  c.font = '13px system-ui'; c.fillStyle = '#96abc2'; c.textAlign = 'center';
  for (const a of [0,10,20]) {
    c.fillText(a+'°',13,y(a)+4); c.fillRect(x(0),y(a),x(8)-x(0),.4);
  }
  for (let i = 0; i <= 8; i += width < 600 ? 2 : 1) c.fillText(i+'s',x(i),106);
  runs.forEach((frames,j) => {
    c.lineWidth = 3; c.strokeStyle = inks[j]; c.beginPath(); c.moveTo(x(0),y(0));
    for (let i = 0; i <= tick; i++) c.lineTo(x(frames[i].t),y(tilt(frames[i])));
    c.stroke();
    c.beginPath(); c.arc(x(frames[tick].t),y(tilt(frames[tick])),4,0,2*Math.PI);
    c.fillStyle = inks[j]; c.fill();
  });
}

async function start() {
  const core = await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  const cache = new Map<Manoeuvre, SloshFrame[][]>();
  let runs: SloshFrame[][], pos = 0, playing = false, previous = 0;
  function show(tick: number) {
    const i = Math.round(tick);
    const fixed = runs[0][i], free = runs[1][i];
    time.value = String(i);
    get('clock').textContent = free.t.toFixed(2)+' s';
    get('gap').textContent = angle(fixed.axis, free.axis).toFixed(2)+'°';
    get('phase').textContent = free.braking ? 'Reverse thrust' : free.turn === 1 ? 'Steering jets' :
      free.turn === -1 ? 'Counter-thrust' : 'Coasting · jets off';
    get('message').textContent = free.braking ? 'The hull slows down while the loose fuel keeps moving toward the nose.' :
      free.turn ? 'Both rockets receive the same steering commands. The turn depends on where the mass is.' :
      free.t < 1.3 ? 'The rockets start with the same mass in the same place. Only the right tank lets it move.' :
      'The dashed green line shows the fixed rocket’s heading. Watch the gap as the fuel moves.';
    draw(fixed,0,fixed); draw(free,1,fixed); plot(runs,i);
  }
  function play(on: boolean) {
    playing = on; previous = performance.now();
    get('play').textContent = on ? 'Pause' : pos >= +time.max ? 'Replay' : 'Play';
  }
  function run(mode: Manoeuvre) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(mode === button.dataset.mode));
    if (!cache.has(mode)) cache.set(mode, [true,false].map(fixed => slosh(core,fixed,mode).frames));
    runs = cache.get(mode)!;
    time.max = String(runs[0].length-1);
    show(pos = 0);
    play(!stepped);
  }
  function frame(now: number) {
    if (playing) {
      pos = Math.min(+time.max, pos+Math.max(0,now-previous)*Number(rate.value)/(1000*dt));
      previous = now;
      show(pos);
      if (pos >= +time.max) play(false);
    }
    requestAnimationFrame(frame);
  }
  for (const button of buttons) button.onclick = () => run(button.dataset.mode as Manoeuvre);
  time.oninput = () => { show(pos = +time.value); play(false); };
  get('play').onclick = () => {
    if (pos >= +time.max) pos = 0;
    play(!playing);
  };
  run('both');
  if (stepped) Object.assign(window, { sloshShot: (i: number) => show(pos = i) });
  window.onresize = () => show(pos);
  requestAnimationFrame(frame);
  document.documentElement.dataset.ready = '1';
}
start().catch(error => { get('phase').textContent = String(error); throw error; });
