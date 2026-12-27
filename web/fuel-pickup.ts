import { Core } from '../src/core.ts';
import { height, type Drive } from './tanker-sim.ts';
import { designs, hz, portHeight, ticks, trial, type PickupFrame, type Plumbing } from './fuel-pickup-trial.ts';

const live = '#53eed1', dry = '#ff8676', store = '#ffcf70', steel = '#96b2cd';
const byId = (id: string) => document.getElementById(id)!;
const slider = byId('time') as HTMLInputElement;
const size = byId('size') as HTMLSelectElement;
const retry = byId('retry') as HTMLInputElement;
const rate = byId('rate') as HTMLSelectElement;
const stepped = new URLSearchParams(location.search).has('stepped');
let drive: Drive = 'turn';
let limit: .5 | 1 | 2 = 1;
let playing = false, position = 0, last = 0;
slider.max = String(ticks - 1);

function diagram(canvas: HTMLCanvasElement, s: PickupFrame, design: Plumbing, tick: number) {
  const c = canvas.getContext('2d')!;
  c.setTransform(2, 0, 0, 2, 0, 0);
  c.clearRect(0, 0, 400, 242);
  c.textAlign = 'center';
  c.font = '600 15px system-ui';
  function label(x: number, y: number, text: string, colour = steel) {
    c.fillStyle = colour;
    c.fillText(text, x, y);
  }
  function line(x: number, y: number, endX: number, endY: number, colour: string, width = 1) {
    c.strokeStyle = colour;
    c.lineWidth = width;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(endX, endY);
    c.stroke();
  }
  label(64, 19, 'REAR LEFT');
  label(330, 19, 'FRONT RIGHT');
  line(130, 14, 252, 14, '#44637f');
  line(245, 10, 252, 14, steel);
  line(245, 18, 252, 14, steel);

  const floor = 136, scale = 104 / height;
  const surface = (x: number) => floor - scale * (s.level + s.rise * (x - 200) / 170);
  const tank = new Path2D();
  tank.roundRect(19, 32, 362, 104, 12);
  c.fillStyle = '#081728';
  c.fill(tank);
  c.save();
  c.clip(tank);
  for (let x = 30; x <= 370; x += 34) line(x, 32, x, floor, '#18354f');
  for (let y = 58; y < floor; y += 26) line(19, y, 381, y, '#294660');
  const wash = c.createLinearGradient(0, 65, 0, floor);
  wash.addColorStop(0, '#59ecff');
  wash.addColorStop(1, '#0877bc');
  c.fillStyle = wash;
  c.beginPath();
  c.moveTo(19, floor);
  c.lineTo(19, surface(19));
  c.lineTo(381, surface(381));
  c.lineTo(381, floor);
  c.fill();
  line(19, surface(19), 381, surface(381), '#9cf7ff', 3);
  c.restore();
  c.strokeStyle = steel;
  c.lineWidth = 2;
  c.stroke(tank);

  // Show coverage even with the shutdown latch set. Only the selected
  // flowing path is bright. The collector symbol is enlarged for clarity.
  function inlet(x: number, wet: boolean, active: boolean) {
    const y = floor - portHeight * scale;
    const colour = wet ? live : dry;
    const path = new Path2D();
    path.moveTo(x, y);
    path.lineTo(x, 168);
    path.lineTo(200, 168);
    c.strokeStyle = '#49627a';
    c.lineWidth = 7;
    c.stroke(path);
    if (active) {
      c.strokeStyle = live;
      c.lineWidth = 4;
      c.stroke(path);
      c.setLineDash([6, 18]);
      c.lineDashOffset = -tick * 1.6;
      c.strokeStyle = '#ecffff';
      c.stroke(path);
      c.setLineDash([]);
    }
    c.beginPath();
    c.arc(x, y, 8, 0, Math.PI * 2);
    c.fillStyle = '#081728';
    c.fill();
    c.lineWidth = 4;
    c.strokeStyle = colour;
    c.stroke();
    label(x < 200 ? 44 : 356, 193, wet ? 'Wet' : 'Dry', colour);
  }
  inlet(30, s.rear, s.source === 'rear' && s.thrust > 0);
  if (design === 'dual') inlet(370, s.front, s.source === 'front' && s.thrust > 0);
  const stored = s.source === 'reserve';
  if (design === 'collector') {
    if (stored) line(124, 168, 200, 168, store, 5);
    c.fillStyle = '#081728';
    c.fillRect(79, 153, 80, 30);
    c.strokeStyle = store;
    c.lineWidth = 2;
    c.strokeRect(79, 153, 80, 30);
    c.fillStyle = store;
    c.fillRect(83, 157, 72 * s.reserve / limit, 22);
    label(119, 205, s.reserve.toFixed(2) + ' kg', store);
    label(119, 224, 'reserve', steel);
  }
  line(200, 168, 200, 183, s.thrust ? stored ? store : live : dry, 7);
  c.fillStyle = steel;
  c.fill(new Path2D('M188 178 H212 L221 199 H179 Z'));
  if (s.thrust) {
    const end = 199 + (34 + 5 * Math.sin(tick * 1.7)) * s.thrust / 1000;
    const flame = c.createLinearGradient(200, 199, 200, end);
    flame.addColorStop(0, '#fff');
    flame.addColorStop(.36, '#ffd873');
    flame.addColorStop(1, '#ff792400');
    c.fillStyle = flame;
    c.beginPath();
    c.moveTo(180, 199);
    c.lineTo(220, 199);
    c.quadraticCurveTo(216, 216, 200, end);
    c.quadraticCurveTo(184, 216, 180, 199);
    c.fill();
  } else line(180, 199, 220, 199, dry, 4);
}

// Reference path from the dual rig. Fit each manoeuvre once and keep
// the scale fixed during playback. Vehicle and corner dots are enlarged.
function track(frames: PickupFrame[]) {
  const c = (byId('track') as HTMLCanvasElement).getContext('2d')!;
  const xs = frames.map(s => s.x), zs = frames.map(s => s.z);
  const x0 = Math.min(...xs), z0 = Math.min(...zs);
  const dx = Math.max(...xs) - x0, dz = Math.max(...zs) - z0;
  const scale = Math.min(170 / dx, 62 / dz);
  const x = (s: PickupFrame) => 102 + (s.x - x0 - dx / 2) * scale;
  const y = (s: PickupFrame) => 49 + (s.z - z0 - dz / 2) * scale;
  return (tick: number) => {
    const s = frames[tick];
    c.setTransform(2, 0, 0, 2, 0, 0);
    c.clearRect(0, 0, 300, 97);
    c.fillStyle = steel;
    c.font = '13px system-ui';
    c.fillText('Dual rig', 216, 39);
    c.font = 'bold 16px system-ui';
    c.fillStyle = '#fff';
    c.fillText(Math.round(s.speed * 3.6) + ' km/h', 216, 63);
    for (const [end, width, colour] of [[frames.length - 1, 9, '#2c4863'], [tick, 3, live]] as const) {
      c.beginPath();
      for (let i = 0; i <= end; i++) c.lineTo(x(frames[i]), y(frames[i]));
      c.lineWidth = width;
      c.strokeStyle = colour;
      c.stroke();
    }
    c.translate(x(s), y(s));
    c.rotate(s.yaw);
    c.fillStyle = '#a4bfd9';
    c.fillRect(-14, -7, 22, 14);
    c.fillStyle = '#fff';
    c.fillRect(9, -6, 5, 12);
    c.strokeStyle = '#14263a';
    c.lineWidth = 2;
    c.stroke(new Path2D('M-12 -5 L6 5'));
    c.fillStyle = s.rear ? live : dry;
    c.fillRect(-14, -7, 5, 5);
    c.fillStyle = s.front ? live : dry;
    c.fillRect(3, 2, 5, 5);
  };
}

function state(s: PickupFrame) {
  return s.tripped ? 'dry' : s.source === 'reserve' ? 'store' : 'live';
}

function panel(design: Plumbing, index: number) {
  const template = byId('rig') as HTMLTemplateElement;
  const card = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
  byId('rigs').appendChild(card);
  card.querySelector('h2')!.textContent = ['Single pickup', 'Dual pickups', 'Single + collector'][index];
  const tank = card.querySelector<HTMLCanvasElement>('.diagram')!;
  const bar = card.querySelector<HTMLCanvasElement>('.history')!.getContext('2d')!;
  let frames: PickupFrame[] = [];
  let path: ReturnType<typeof track> | undefined;
  return {
    simulate(core: Core) {
      frames = trial(core, drive, design, limit, retry.checked).frames;
      if (design === 'dual') path = track(frames);
    },
    draw(tick: number) {
      const s = frames[tick];
      path?.(tick);
      card.dataset.state = state(s);
      card.querySelector('b')!.textContent = s.tripped ? 'Cutoff' : s.source === 'reserve' ? 'On reserve' : 'Firing';
      card.querySelector('strong')!.textContent = Math.round(s.thrust).toLocaleString('en-US') + ' N';
      card.querySelector('.hint')!.textContent = s.tripped ?
        (s.rear ? retry.checked ? 'Restart pending' : 'Restart disabled' : 'No fuel at inlet') :
        s.source === 'reserve' ? 'Drawing reserve' : s.source === 'front' ? 'Front pickup' : 'Rear pickup';
      card.querySelector('.mass')!.textContent = s.fuel.toFixed(2) + ' kg left';
      diagram(tank, s, design, tick);
      bar.fillStyle = '#2e465f';
      bar.fillRect(0, 0, 800, 30);
      let off = 0;
      const width = 800 / ticks;
      for (let i = 0; i <= tick; i++) {
        const mode = state(frames[i]);
        if (mode === 'dry') off++;
        bar.fillStyle = mode === 'dry' ? dry : mode === 'store' ? store : live;
        bar.fillRect(i * width, 0, width + 1, 30);
      }
      bar.fillStyle = '#fff';
      bar.fillRect(Math.min(795, tick * width), 0, 5, 30);
      card.querySelector('.out')!.textContent = (off / hz).toFixed(2) + ' s off';
    },
  };
}
const panels = designs.map(panel);

function draw(frame: number) {
  position = Math.max(0, Math.min(ticks - 1, frame));
  const tick = Math.floor(position);
  slider.value = String(tick);
  byId('clock').textContent = ((tick + 1) / hz).toFixed(2) + ' s';
  panels.forEach(p => p.draw(tick));
}

function play(on: boolean) {
  playing = on;
  if (playing && position >= ticks - 1) draw(0);
  last = performance.now();
  byId('play').textContent = playing ? 'Pause' : 'Play';
}
function animate(now: number) {
  if (playing) {
    draw(position + Math.max(0, now - last) * hz * Number(rate.value) / 1000);
    last = now;
    if (position >= ticks - 1) play(false);
  }
  requestAnimationFrame(animate);
}

async function start() {
  const core = await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  function compare() {
    limit = Number(size.value) as typeof limit;
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-drive]'))
      b.setAttribute('aria-pressed', String(b.dataset.drive === drive));
    panels.forEach(p => p.simulate(core));
    draw(0);
    play(!stepped);
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-drive]')) {
    button.onclick = () => {
      drive = button.dataset.drive as Drive;
      compare();
    };
  }
  size.onchange = retry.onchange = compare;
  slider.oninput = () => { play(false); draw(Number(slider.value)); };
  byId('play').onclick = () => play(!playing);
  compare();
  byId('message').textContent = 'Instant pickup switching · collector enlarged · one symbol for both engines';
  Object.assign(window, { pickupShot: draw });
  document.documentElement.dataset.ready = '1';
  requestAnimationFrame(animate);
}
start().catch(error => { byId('message').textContent = String(error); throw error; });
