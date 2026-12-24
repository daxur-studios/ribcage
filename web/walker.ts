/** Purpose: the Walker page: a four-legged sky crane that walks on its own hinges. Value: a moving megastructure on the shared crash code. */
import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Core } from '../src/core.ts';
import { WALKER_DT, WalkerCrash } from '../src/walker-crash.ts';
import { WalkerView } from './walker-view.ts';
import { Skies } from './weather-view.ts';

const el = (id: string): HTMLElement => document.getElementById(id)!;
const button = (id: string): HTMLButtonElement => el(id) as HTMLButtonElement;
const canvas = document.querySelector('canvas')!;
type ViewName = 'whole' | 'base';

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
  scene.fog = new T.Fog(haze, 60, 260);
  const camera = new T.PerspectiveCamera(45, 1, 0.02, 700);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.minDistance = 0.5;
  controls.maxDistance = 90;
  const sun = new T.DirectionalLight(0xffe2bd, 3.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, near: 1, far: 140 });
  sun.shadow.normalBias = 0.04;
  sun.position.set(-30, 34, 38);
  scene.add(sun, sun.target, new T.HemisphereLight(0xcfe3f5, 0x77705c, 1.5));

  let sim: WalkerCrash, view: WalkerView, name: ViewName = 'whole';
  let paused = false, rate = 4, carry = 0, previous = 0, cost = 0, seen = 0, shownAt = 0;
  let skies: Skies | null = null;
  /** Where the camera's aim is along the way, scene units. */
  let along = 0;

  function look(next: ViewName): void {
    name = next;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) b.setAttribute('aria-pressed', String(b.dataset['view'] === next));
    const wide = Math.max(1, 1.5 / camera.aspect);
    if (next === 'base') { controls.target.set(along, 0.9, 0); camera.position.set(along - wide, 0.5, 5 * wide); }
    else { controls.target.set(along, 1.1, 0); camera.position.set(along + 4 * wide, 2.6, 6.5 * wide); }
    controls.update();
  }
  function pause(value: boolean): void { paused = value; button('pause').textContent = value ? 'Resume' : 'Pause'; }
  function reset(): void {
    skies?.reset();
    sim?.dispose();
    view?.dispose();
    sim = new WalkerCrash(core);
    view = new WalkerView(sim);
    view.structure = button('structure').getAttribute('aria-pressed') === 'true';
    scene.add(view.group);
    carry = 0; seen = 0; shownAt = 0; previous = 0; along = 0;
    sun.position.set(-30, 34, 38);
    sun.target.position.set(0, 0, 0);
    button('walk').textContent = 'Walk';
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
  skies = new Skies(scene, button('structure'), () => { pause(false); return sim; });

  button('walk').onclick = () => {
    sim.walking = !sim.walking;
    button('walk').textContent = sim.walking ? 'Stop' : 'Walk';
    pause(false);
  };
  // The front leg on the near side.
  button('cut').onclick = () => { sim.cutLeg(1); pause(false); };
  button('blast').onclick = () => { sim.blastKnee(1); pause(false); };
  button('overload').onclick = () => { sim.overloading = true; pause(false); };
  button('pause').onclick = () => pause(!paused);
  button('reset').onclick = () => reset();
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
    while (carry >= WALKER_DT) {
      const t = performance.now();
      sim.step();
      cost += 0.05 * (performance.now() - t - cost);
      view.sample(sim);
      carry -= WALKER_DT;
      // Slow down rather than freeze when the machine cannot keep up.
      if (!stepped && performance.now() - began > 30) { carry = 0; break; }
    }
    sim.blend(carry / WALKER_DT);
    const time = sim.tick * WALKER_DT + carry, passed = Math.max(0, time - shownAt);
    shownAt = time;
    // The camera and the sun go along with it.
    const step = sim.walked * 0.01 - along;
    along += step;
    camera.position.x += step;
    controls.target.x += step;
    sun.position.x += step;
    sun.target.position.x += step;
    controls.update();
    view.update(sim, passed);
    skies?.update(sim, carry / WALKER_DT, passed);
    renderer.render(scene, camera);

    if (now - seen > 150) {
      seen = now;
      el('load').textContent = (sim.load * 100).toFixed(0) + '%';
      el('walked').textContent = sim.walked.toFixed(0) + ' m';
      el('cost').textContent = (cost / (60 * WALKER_DT)).toFixed(1) + ' ms per frame';
      el('hint').textContent = (skies?.said ?? '') + (paused ? 'Paused. Drag to look around.' :
        sim.brokenCount ? `Coming down: ${sim.brokenCount} beams broken. Start again to rebuild.` :
        sim.overloading ? `Loading the hook: ${(sim.extra / 9.81 / 1e6).toFixed(0)} thousand tonnes extra.` :
        sim.walking ? `Walking, ${sim.clock.toFixed(0)} s so far. One foot at a time.` : 'Standing. Press Walk.');
    }
    if (!stepped) requestAnimationFrame(draw);
  }
  // `?stepped=1`: a recorder draws each frame itself, `ms` of page time apart.
  const stepped = new URLSearchParams(location.search).has('stepped');
  let clock = 1;
  if (stepped) Object.assign(window, { stepColony: (ms: number) => draw(clock += ms) });
  requestAnimationFrame(draw);
  document.documentElement.dataset['ready'] = '1';
}

start().catch((error: Error) => { el('hint').textContent = 'Could not start: ' + error.message; console.error(error); });
