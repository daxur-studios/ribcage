import * as T from 'three/webgpu';
import { Core, STEP_SECONDS } from '../src/index.ts';
import { tankModel } from './tank-model.ts';
import { cylinders, recordTank, specimens, type Frame, type Trial } from './tank-trial.ts';

const el = (id: string) => document.getElementById(id)!;
const slider = el('time') as HTMLInputElement;
const rise = el('rise') as HTMLSelectElement;
const speed = el('speed') as HTMLSelectElement;
const canvas = el('view') as HTMLCanvasElement;
const stepped = new URLSearchParams(location.search).has('stepped');
const cabin = new URLSearchParams(location.search).has('cylinders');
const seamed = !cabin && !new URLSearchParams(location.search).has('stock');

function chart(canvas: HTMLCanvasElement, trial: Trial, tick: number) {
  const { frames } = trial;
  const w = canvas.width = canvas.clientWidth * 2, h = canvas.height = canvas.clientHeight * 2;
  const ctx = canvas.getContext('2d')!;
  const x = (t: number) => t * w / (frames.length - 1);
  ctx.fillStyle = '#152737';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#243d50';
  ctx.fillRect(0, h * 0.68, w, 2);
  for (const t of [trial.rise, 2 * trial.rise]) ctx.fillRect(x(t), 0, 2, h);
  function trace(color: string, get: (f: Frame) => number, last = tick, thickness = 3) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    for (let i = 0; i <= last; i++) ctx.lineTo(x(i), h * get(frames[i]));
    ctx.stroke();
  }
  // Different units share a time axis. Pressure 0–5 bar, volume 70–130%, counts 0–16.
  const pressure = (bar: number) => cabin ? 0.55 - (bar - 1) : 0.63 - bar * 0.12;
  trace('#8499ac', f => pressure(f.bar), frames.length - 1, 6);
  trace('#65eacf', f => pressure(f.inside));
  trace('#7cc2ff', f => 0.34 - (f.volume / frames[0].volume - 1));
  trace('#ffca53', f => 0.96 - f.yielded * (cabin ? 0.002 : 0.016));
  trace('#ff876a', f => 0.96 - f.broken * 0.016);
  ctx.fillStyle = '#fff';
  ctx.fillRect(x(tick) - 1, 0, 3, h);
}

function panel(trial: Trial) {
  const { specimen, frames, breach } = trial;
  const name = document.createElement('article');
  name.innerHTML = `<div class="title"><h2>${specimen.name}</h2><span class="status"></span></div>
    <div class="note">${specimen.area} mm² ${seamed ? 'wall' : 'members'} · ${specimen.vent ? '0.1 m² vent' : 'no vent'}</div>`;
  el('names').append(name);
  if (cabin) name.querySelector('.note')!.textContent = ({
    braced: 'Full diameter braces', frames: 'Short braces near the wall', skin: 'No interior braces',
  })[specimen.framing!];
  const status = name.querySelector('.status')!;
  const metrics = document.createElement('article');
  metrics.innerHTML = `<div class="row stats">
      <span><small class="mint">Inside</small><b class="mint"></b></span>
      <span><small class="blue">Volume</small><b class="blue"></b></span>
      <span><small>${cabin ? 'Mid span' : 'Gas mass'}</small><b></b></span></div>
    ${seamed ? '<div class="row note"><span class="dent"></span><span class="gap"></span></div>' : ''}
    <canvas class="chart" aria-label="Inside and outside pressure, volume and damage over time"></canvas>
    <div class="legend"><span>Outside</span><span class="gold"></span><span class="red"></span></div>`;
  el('metrics').append(metrics);
  const [inside, volume, gas] = metrics.querySelectorAll('b');
  const [, yielded, broken] = metrics.querySelectorAll('.legend span');
  return (tick: number) => {
    const f = frames[tick];
    status.className = 'status' + (f.opening ? ' red' : f.yielded ? ' gold' : '');
    status.textContent = f.opening ? `Tore at ${frames[breach].bar.toFixed(2)} bar` :
      f.yielded ? 'Yielded' : specimen.vent ? 'Vent open' : 'Intact';
    inside.textContent = f.inside.toFixed(2) + ' bar';
    volume.textContent = (f.opening ? '≈' : '') + (100 * f.volume / frames[0].volume).toFixed(1) + '%';
    gas.textContent = cabin ? f.span.toFixed(2) + ' m' : f.kg.toFixed(2) + ' kg';
    if (seamed) {
      metrics.querySelector('.dent')!.textContent = 'Dent ' + Math.round(f.dent * 1000) + ' mm';
      metrics.querySelector('.gap')!.textContent = 'Leak ' + Math.round(f.opening * 1e4) + ' cm²';
    }
    yielded.textContent = f.yielded + ' yielded';
    broken.textContent = f.broken + ' broken';
    chart(metrics.querySelector('canvas')!, trial, tick);
  };
}

async function start() {
  const core = await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  const renderer = new T.WebGPURenderer({ canvas, alpha: true, antialias: true, forceWebGL: true });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0, 0);
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
  camera.position.z = 5;
  const scene = new T.Scene();
  const key = new T.DirectionalLight(0xfff2e3, 2.4);
  key.position.set(-4, 5, 3);
  const rim = new T.DirectionalLight(0x90cfff, 2.6);
  rim.position.set(4, 2, -2);
  scene.add(key, rim, new T.HemisphereLight(0xc9e5ff, 0x526574, 1.45));
  const compare = () => cabin ? cylinders.map(s => recordTank(core, s, +rise.value)) :
    specimens.map(s => recordTank(core, s, +rise.value, 3.8, 8, seamed));
  if (cabin) {
    document.querySelector('h1')!.textContent = 'Sidewall collapse';
    el('cylinders').hidden = true;
    el('focus').textContent = 'Middle ring';
    el('weak').textContent = 'Tightest cabin';
    el('strong').textContent = 'Peak load';
    canvas.setAttribute('aria-label', 'Three sealed cylindrical hulls. Drag to rotate.');
  }
  if (!seamed) {
    el('focus').hidden = !cabin;
    const link = el('variant') as HTMLAnchorElement;
    link.href = './tanks.html';
    link.textContent = 'Seamed tanks';
  }
  let trials = compare();
  // All settings keep the same topology. Reuse GPU resources when rerunning.
  const models = trials.map(t => tankModel(scene, t));
  let panels = trials.map(panel);
  let focus = seamed || cabin, yaw = focus ? 0.12 : -1.03, pitch = seamed ? 1.29 : 0.33;
  let beams = false, playing = false, cursor = 0;
  let end = trials[0].frames.length - 1;
  let width = 0;
  const render = () => {
    const i = Math.floor(cursor);
    models.forEach((update, j) => update(trials[j].frames[i], (j - 1) * width / 3, yaw, pitch, beams, focus));
    renderer.render(scene, camera);
  };
  function show(t: number) {
    cursor = Math.max(0, Math.min(t, end));
    const i = Math.floor(cursor);
    slider.value = String(i);
    el('clock').textContent = (i * STEP_SECONDS).toFixed(3) + ' s';
    el('outside').textContent = trials[0].frames[i].bar.toFixed(2) + ' bar';
    el('phase').textContent = i === 0 ? 'Ready' : i < +rise.value ? 'Loading' :
      i === +rise.value ? 'Peak' : i < +rise.value * 2 ? 'Unloading' : 'Released';
    for (const update of panels) update(i);
    render();
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const scale = focus ? Math.min(h / 1.22, w / 3.9) : Math.min(h / 2.04, w / 6.3);
    width = w / scale;
    camera.left = -width / 2;
    camera.right = width / 2;
    camera.top = h / scale / 2;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    show(cursor);
  }
  function play(on: boolean) {
    playing = on;
    el('play').textContent = on ? 'Pause' : cursor === end ? 'Replay' : 'Play';
  }
  function seek(t: number) { show(t); play(false); }
  function help() {
    if (!cabin) return;
    el('help').textContent = '3 m × 6 m  ·  3,000 kg each  ·  Drag to turn  ·  ' +
      (focus ? 'Dashed circle = 2 m scale  ·  Gold = yielded' : 'Sealed aluminium hulls  ·  400 mm² wall members') +
      '  ·  Mid span = shortest opposite pair, not clearance';
    (el('beams') as HTMLButtonElement).disabled = focus;
  }
  help();
  el('focus').onclick = () => {
    focus = !focus;
    el('focus').setAttribute('aria-pressed', String(focus));
    if (!cabin) pitch = focus ? 1.29 : 0.45;
    help();
    resize();
  };
  el('play').onclick = () => { if (cursor === end) show(0); play(!playing); };
  el('beams').onclick = () => {
    beams = !beams;
    el('beams').setAttribute('aria-pressed', String(beams));
    render();
  };
  el('prev').onclick = () => seek(Math.floor(cursor) - 1);
  el('next').onclick = () => seek(Math.floor(cursor) + 1);
  el('weak').onclick = () => {
    const { frames } = trials[1];
    seek(cabin ? frames.reduce((best, f, i) => f.span < frames[best].span ? i : best, 0) : trials[2].breach);
  };
  el('strong').onclick = () => seek(cabin ? trials[0].rise : trials[0].breach);
  el('end').onclick = () => seek(end);
  slider.oninput = () => seek(+slider.value);
  rise.onchange = () => {
    trials = compare();
    end = trials[0].frames.length - 1;
    slider.max = String(end);
    el('names').replaceChildren();
    el('metrics').replaceChildren();
    panels = trials.map(panel);
    seek(0);
  };
  canvas.onpointerdown = e => canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove = e => {
    if (!canvas.hasPointerCapture(e.pointerId)) return;
    yaw += e.movementX / 130;
    pitch = Math.max(-1.5, Math.min(1.5, pitch + e.movementY / 130));
    render();
  };
  if (!cabin) el('help').textContent = '120 kg aluminium  ·  Drag to turn  ·  ' +
    (seamed ? 'Ribbed cap with three identical ties  ·  Red marks the opening' : 'Red outlines mark lost faces') +
    '  ·  ≈ volume assumes closed gaps';
  resize();
  new ResizeObserver(resize).observe(canvas);
  if (stepped) {
    Object.assign(window, { tankShot(t: number, angle: number) {
      yaw = angle;
      seek(t);
    } });
  } else {
    let last = performance.now();
    function animate(now: number) {
      if (playing) {
        show(cursor + (now - last) * +speed.value / 1000 / STEP_SECONDS);
        if (cursor === end) play(false);
      }
      last = now;
      requestAnimationFrame(animate);
    }
    requestAnimationFrame(animate);
  }
  document.documentElement.dataset.ready = '1';
}
start().catch(error => { el('help').textContent = String(error); console.error(error); });
