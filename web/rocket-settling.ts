import { Core, STEP_SECONDS as dt } from '../src/index.ts';
import { length, pickup, pulses, pulseAt, restartAt, retryAt, settling, type SettlingFrame } from './rocket-settling-trial.ts';

const aqua = '#6bf1d3', gold = '#ffd07b', coral = '#ff9485', grey = '#afc4de';
const get = (id: string) => document.getElementById(id)!;
const reverse = get('reverse') as HTMLInputElement, retry = get('retry') as HTMLInputElement;
const time = get('time') as HTMLInputElement, rate = get('rate') as HTMLSelectElement;
const stepped = new URLSearchParams(location.search).has('stepped');

function cutaway(canvas: HTMLCanvasElement, s: SettlingFrame) {
  const c = canvas.getContext('2d')!;
  c.setTransform(2, 0, 0, 2, 0, 0);
  c.clearRect(0, 0, 640, 120);
  const gradient = (y: number, h: number, colours: string[]) => {
    const g = c.createLinearGradient(0, y, 0, y + h);
    colours.forEach((v, i) => g.addColorStop(i / (colours.length - 1), v));
    return g;
  };
  const metal = gradient(8, 104, ['#617994','#e2ecff','#8198b6','#394f68','#8ea7c4']);
  function shape(path: string, colour: string | CanvasGradient) {
    c.fillStyle = colour;
    c.fill(new Path2D(path));
  }
  function flame(x: number, y: number, size: number, width: number) {
    const end = x + size * (1 - .075 * Math.cos(s.t * 130));
    const g = c.createLinearGradient(x, 0, end, 0);
    g.addColorStop(0, '#fffceb');
    g.addColorStop(.35, width > 10 ? '#77daff' : gold);
    g.addColorStop(1, width > 10 ? '#487dff00' : '#ff882500');
    shape('M' + x + ' ' + (y - width) + ' Q' + end + ' ' + (y - width) + ' ' + end + ' ' + y +
      ' Q' + end + ' ' + (y + width) + ' ' + x + ' ' + (y + width), g);
  }
  if (s.main) flame(102, 60, -102 * s.main / 18000, 22);
  shape('M100 32 L145 46 H175 V74 H145 L100 88 Z', metal);
  shape('M170 10 H533 Q566 10 602 60 Q566 110 533 110 H170 L155 88 V32 Z', metal);
  for (const y of [14, 106]) {
    c.fillStyle = '#849eba';
    c.fillRect(138, y - 6, 46, 12);
    c.fillRect(518, y - 6, 42, 12);
    if (s.jets > 0) flame(138, y, -86, 6);
    if (s.jets < 0) flame(560, y, 80, 6);
  }
  const x = 177, scale = 350 / length, start = x + s.gap * scale;
  c.fillStyle = '#091424';
  c.fillRect(x, 17, 350, 86);
  c.fillStyle = gradient(17, 86, ['#338aea','#70d6ff','#248ced','#164994']);
  c.fillRect(start, 17, s.depth * scale, 86);
  c.fillStyle = '#b5efff';
  for (const edge of [start, start + s.depth * scale - 2]) c.fillRect(edge, 17, 2, 86);
  for (let i = 1; i < 16; i++) {
    c.fillStyle = '#c3d8f38f';
    c.fillRect(x + i * 350 / 16, 17, 1.5, i % 4 ? 4 : 10);
  }
  // The nozzle and pickup share a centreline. The dot is the sampled inlet.
  const port = x + pickup * scale;
  c.fillStyle = '#071320';
  c.fillRect(139, 53, port - 139, 14);
  c.fillStyle = s.wet ? aqua : coral;
  c.fillRect(139, 58, port - 139, 4);
  c.beginPath();
  c.arc(port, 60, 8, 0, Math.PI * 2);
  c.lineWidth = 3;
  c.strokeStyle = '#091424';
  c.stroke();
  c.fill();
  c.textAlign = 'center';
  c.font = 'bold 17px system-ui';
  c.fillStyle = '#061a32';
  c.fillText('FUEL', start + s.depth * scale / 2, 66);
  if (Math.abs(s.speed) > .05) {
    const mid = start + s.depth * scale / 2;
    c.translate(mid, 81);
    c.scale(Math.sign(s.speed), 1);
    shape('M-23 -2 H13 V-6 L24 0 L13 6 V2 H-23 Z', '#c9f4ff');
  }
}

const cards = pulses.map(pulse => {
  const card = (get('stage') as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement;
  get('stages').append(card);
  card.querySelector('h2')!.textContent = pulse ? pulse + ' s pulse' : 'No pulse';
  const state = card.querySelector('b')!, pickupLabel = card.querySelector('small')!;
  const fields = card.querySelectorAll('strong'), canvas = card.querySelector('canvas')!;
  return (s: SettlingFrame) => {
    state.textContent = s.main ? (s.t < restartAt ? 'Main burn' : 'Restarted') :
      s.tripped ? 'Start failed' : s.jets > 0 ? 'Settling' : s.jets < 0 ? 'Braking' : 'Coasting';
    state.style.color = s.main ? aqua : s.tripped ? coral : s.jets ? gold : grey;
    pickupLabel.textContent = s.wet ? 'Pickup wet' : 'Pickup dry';
    pickupLabel.style.color = s.wet ? aqua : coral;
    [Math.round(s.main / 1000) + ' kN', s.fuelKg.toFixed(1) + ' kg',
      (s.pa / 1000).toFixed(1) + ' kPa', s.jetsKg.toFixed(1) + ' kg'].forEach((v, i) => fields[i].textContent = v);
    cutaway(canvas, s);
  };
});

async function start() {
  const core = await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  let flights: SettlingFrame[][], pos = 0, playing = false, prev = 0;
  function show(tick: number) {
    const i = Math.round(tick);
    time.value = String(i);
    get('clock').textContent = (i * dt).toFixed(2) + ' s';
    cards.forEach((draw, j) => draw(flights[j][i]));
    const { t } = flights[0][i], short = flights[1][i];
    get('message').textContent = t < 2 ? 'Watch the pickup on the left. The main engines shut down after one second.' :
      !reverse.checked ? (t < restartAt ? 'Quiet coast. Fuel stays at the pickup without any help.' :
        'All three restart. The top rocket saved its entire jet supply.') :
      t < pulseAt ? 'A brief reverse thrust sends fuel toward the nose. It keeps drifting after the jets stop.' :
      t < restartAt ? 'The lower two rockets fire their settling jets to move fuel back toward the engines.' :
      retry.checked && t >= retryAt ? 'The second command restarts the middle engine. The top pickup is still dry.' :
      short.wet ? 'The middle pickup is wet again. Its failed start stays latched until a new command.' :
        'Only the long pulse got fuel back to the pickup in time for ignition.';
  }
  function play(on: boolean) {
    playing = on;
    prev = performance.now();
    get('play').textContent = on ? 'Pause' : pos >= +time.max ? 'Replay' : 'Play';
  }
  function run() {
    flights = pulses.map(p => settling(core, p, reverse.checked, retry.checked).frames);
    time.max = String(flights[0].length - 1);
    show(pos = 0);
    play(!stepped);
  }
  function frame(now: number) {
    if (playing) {
      pos = Math.min(+time.max, pos + Math.max(0, now - prev) * +rate.value / (1000 * dt));
      prev = now;
      show(pos);
      if (pos >= +time.max) play(false);
    }
    requestAnimationFrame(frame);
  }
  reverse.onchange = retry.onchange = run;
  time.oninput = () => { show(pos = +time.value); play(false); };
  get('play').onclick = () => {
    if (pos >= +time.max) pos = 0;
    play(!playing);
  };
  run();
  if (stepped) Object.assign(window, { settlingShot: (i: number) => show(pos = i) });
  requestAnimationFrame(frame);
  document.documentElement.dataset.ready = '1';
}
start().catch(error => { get('message').textContent = String(error); throw error; });
