/** Purpose: the Colony crash page: spin a 32 km colony up or down, then drop it. Value: shows big-beam destruction live. */
import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ColonyCrash, DT, G, ONE_G_SPIN, RADIUS } from '../src/colony-crash.ts';
import { Core } from '../src/core.ts';
import { ColonyView } from './colony-view.ts';

const el = (id: string): HTMLElement => document.getElementById(id)!;
const button = (id: string): HTMLButtonElement => el(id) as HTMLButtonElement;
const canvas = document.querySelector('canvas')!;
type ViewName = 'whole' | 'ground' | 'inside';

async function start(): Promise<void> {
  const renderer = new T.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  await renderer.init();
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error('The physics file is missing.');
  const core = await Core.load(new Uint8Array(await res.arrayBuffer()));

  const scene = new T.Scene();
  const haze = new T.Color(0xb4c6d4);
  scene.background = haze;
  scene.fog = new T.Fog(haze, 45, 230);
  const camera = new T.PerspectiveCamera(45, 1, 0.05, 700);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  const sun = new T.DirectionalLight(0xffe2bd, 3.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -26, right: 26, top: 22, bottom: -22, near: 1, far: 140 });
  sun.shadow.normalBias = 0.06;
  scene.add(sun, sun.target, new T.HemisphereLight(0xcfe3f5, 0x77705c, 1.5));

  // `?wreck=plain`, `hit` or `rubble` shows one way of handling wreckage alone, to compare.
  const wreck = new URLSearchParams(location.search).get('wreck') ?? 'both';
  let sim: ColonyCrash, view: ColonyView, name: ViewName = 'whole';
  let paused = false, rate = 1, carry = 0, previous = 0, cost = 0, seen = 0, shownAt = 0;
  const centre = new T.Vector3(), last = new T.Vector3();
  const spin = el('spin') as HTMLInputElement, entry = el('entry') as HTMLSelectElement;

  const find = (): T.Vector3 => {
    const p = sim.shown, m = sim.hull.mass;
    centre.set(0, 0, 0);
    for (let n = 0; n < m.length; n++) { const w = m[n]! / sim.totalMass / 1000; centre.x += p[n * 3]! * w; centre.y += p[n * 3 + 1]! * w; centre.z += p[n * 3 + 2]! * w; }
    return centre;
  };
  function look(next: ViewName): void {
    name = next;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) b.setAttribute('aria-pressed', String(b.dataset['view'] === next));
    find();
    last.copy(centre);
    const wide = Math.max(1, 1.5 / camera.aspect);
    controls.minDistance = next === 'whole' ? 6 : 0.5;
    controls.maxDistance = next === 'whole' ? 130 : 60;
    if (next === 'ground') { controls.target.set(centre.x, Math.max(2, centre.y * 0.6), centre.z); camera.position.set(centre.x + 9, 0.25, centre.z + 17 * wide); }
    else if (next === 'inside') { controls.target.copy(centre).add(new T.Vector3(-3, 0, 0)); camera.position.copy(centre).add(new T.Vector3(13, 0.4, 0.8)); }
    else { controls.target.copy(centre).setY(centre.y * 0.65); camera.position.copy(centre).add(new T.Vector3(20 * wide, 6, 31 * wide)); }
    controls.update();
  }
  function pause(value: boolean): void { paused = value; button('pause').textContent = value ? 'Resume' : 'Pause'; }
  function reset(): void {
    sim?.dispose();
    view?.dispose();
    sim = new ColonyCrash(core, { spin: ONE_G_SPIN, collide: wreck === 'both' || wreck === 'hit', rubble: wreck === 'both' || wreck === 'rubble' });
    view = new ColonyView(sim);
    view.structure = button('structure').getAttribute('aria-pressed') === 'true';
    scene.add(view.group);
    carry = 0; seen = 0; shownAt = 0;
    spin.value = '1'; el('spinText').textContent = '1.0 g';
    spin.disabled = entry.disabled = button('drop').disabled = false;
    pause(false);
    look(name);
  }
  function resize(): void {
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  }
  window.addEventListener('resize', resize);
  resize();
  reset();

  spin.oninput = () => { sim.target = ONE_G_SPIN * Math.sqrt(Number(spin.value)); el('spinText').textContent = Number(spin.value).toFixed(1) + ' g'; };
  button('drop').onclick = () => {
    const [down, forward] = entry.value.split(',').map(Number) as [number, number];
    sim.drop(down, forward);
    spin.disabled = entry.disabled = button('drop').disabled = true;
    pause(false);
  };
  button('pause').onclick = () => pause(!paused);
  button('reset').onclick = reset;
  button('structure').onclick = () => { view.structure = !view.structure; button('structure').setAttribute('aria-pressed', String(view.structure)); };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) b.onclick = () => look(b.dataset['view'] as ViewName);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#rates button')) b.onclick = () => {
    rate = Number(b.dataset['rate']);
    for (const o of document.querySelectorAll('#rates button')) o.setAttribute('aria-pressed', String(o === b));
  };

  function draw(now: number): void {
    if (!paused && previous) carry += Math.min(0.1, (now - previous) / 1000) * rate;
    previous = now;
    const began = performance.now();
    while (carry >= DT) {
      const t = performance.now();
      sim.step();
      cost += (sim.tick < 20 ? 1 / sim.tick : 0.05) * (performance.now() - t - cost);
      view.sample(sim);
      carry -= DT;
      // Slow down rather than freeze when the machine cannot keep up.
      if (!stepped && performance.now() - began > 30) { carry = 0; break; }
    }
    sim.blend(carry / DT);
    const time = sim.tick * DT + carry, passed = Math.max(0, time - shownAt);
    shownAt = time;
    find();
    const follow = centre.clone().sub(last);
    if (name !== 'inside') follow.y *= name === 'whole' ? 0.65 : 0;
    if (name === 'ground') follow.set(0, 0, 0);
    controls.target.add(follow); camera.position.add(follow);
    last.copy(centre);
    camera.position.y = Math.max(0.08, camera.position.y);
    controls.update();
    sun.target.position.copy(centre);
    sun.position.copy(centre).add(new T.Vector3(-38, 34, 42));
    view.update(sim, camera, passed);
    renderer.render(scene, camera);

    if (now - seen > 150) {
      seen = now;
      const w = sim.spin;
      el('gravity').textContent = sim.impact ? 'Crashed' : (w * w * RADIUS / G).toFixed(2) + ' g';
      el('load').textContent = sim.brokenCount > 40 ? 'Past breaking' : (sim.load * 100).toFixed(0) + '%';
      el('broken').textContent = `${sim.brokenCount.toLocaleString('en')} / ${sim.hull.beams.length.toLocaleString('en')}`;
      el('heightLabel').textContent = sim.impact ? 'Impact energy' : 'Height';
      el('height').textContent = sim.impact ? (sim.impact.energy / 4.184e15).toFixed(0) + ' Mt TNT' : centre.y.toFixed(1) + ' km';
      el('cost').textContent = (cost / (60 * DT)).toFixed(1) + ' ms per frame';
      el('hint').textContent = paused ? 'Paused. Drag to look around.' :
        sim.impact ? `Hit the ground at ${sim.impact.speed.toFixed(0)} m/s, ${((sim.tick - sim.impact.tick) * DT).toFixed(0)} s ago.` :
        sim.falling ? 'Falling.' :
        sim.brokenCount > 40 ? 'The spin tore it apart.' :
        sim.target !== null && Math.abs(sim.target - w) > 2e-4 ? 'Rim motors are changing the spin.' :
        'Spinning. Change the spin, or drop it.';
    }
    if (!stepped) requestAnimationFrame(draw);
  }
  // `?stepped=1`: a recorder draws each frame itself, `ms` of page time apart, so its pace cannot matter.
  const stepped = new URLSearchParams(location.search).has('stepped');
  let clock = 1;
  if (stepped) Object.assign(window, { stepColony: (ms: number) => draw(clock += ms) });
  requestAnimationFrame(draw);
  document.documentElement.dataset['ready'] = '1';
}

start().catch((error: Error) => { el('hint').textContent = 'Could not start: ' + error.message; console.error(error); });
