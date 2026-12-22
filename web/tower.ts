/** Purpose: the Tower fall page: cut the supports of a 1.6 km skyscraper. Value: the second megastructure on the shared crash code. */
import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Core } from '../src/core.ts';
import { ROUND, STOREYS, TOWER_DT, TowerCrash, at, type Cut } from '../src/tower-crash.ts';
import { TowerView } from './tower-view.ts';

const el = (id: string): HTMLElement => document.getElementById(id)!;
const button = (id: string): HTMLButtonElement => el(id) as HTMLButtonElement;
const canvas = document.querySelector('canvas')!;
type ViewName = 'whole' | 'ground';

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

  let sim: TowerCrash, view: TowerView, name: ViewName = 'whole';
  let paused = false, rate = 1, carry = 0, previous = 0, cost = 0, seen = 0, shownAt = 0, cutDone = false;
  const cuts = [...document.querySelectorAll<HTMLButtonElement>('button.cut')];

  function look(next: ViewName): void {
    name = next;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) b.setAttribute('aria-pressed', String(b.dataset['view'] === next));
    const wide = Math.max(1, 1.5 / camera.aspect);
    if (next === 'ground') { controls.target.set(2, 3, 0); camera.position.set(3, 0.3, 11 * wide); }
    else { controls.target.set(3.5, 6, 0); camera.position.set(3.5 - 5 * wide, 11, 30 * wide); }
    controls.update();
  }
  function pause(value: boolean): void { paused = value; button('pause').textContent = value ? 'Resume' : 'Pause'; }
  function reset(): void {
    sim?.dispose();
    view?.dispose();
    sim = new TowerCrash(core);
    view = new TowerView(sim);
    view.structure = button('structure').getAttribute('aria-pressed') === 'true';
    scene.add(view.group);
    carry = 0; seen = 0; shownAt = 0; cutDone = false;
    for (const b of cuts) b.disabled = false;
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

  for (const b of cuts) b.onclick = () => {
    sim.cut(sim.supports(b.dataset['cut'] as Cut));
    cutDone = true;
    for (const o of cuts) o.disabled = true;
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
    while (carry >= TOWER_DT) {
      const t = performance.now();
      sim.step();
      cost += 0.05 * (performance.now() - t - cost);
      view.sample(sim);
      carry -= TOWER_DT;
      // Slow down rather than freeze when the machine cannot keep up.
      if (!stepped && performance.now() - began > 30) { carry = 0; break; }
    }
    sim.blend(carry / TOWER_DT);
    const time = sim.tick * TOWER_DT + carry, passed = Math.max(0, time - shownAt);
    shownAt = time;
    controls.update();
    view.update(sim, camera, passed);
    renderer.render(scene, camera);

    if (now - seen > 150) {
      seen = now;
      let roof = 0;
      for (let k = 0; k < ROUND; k++) roof += sim.pos[at(STOREYS, k) * 3 + 1]! / ROUND;
      el('load').textContent = sim.brokenCount > 0 ? 'Past breaking' : (sim.load * 100).toFixed(0) + '%';
      el('broken').textContent = `${sim.brokenCount.toLocaleString('en')} / ${sim.hull.beams.length.toLocaleString('en')}`;
      el('height').textContent = Math.max(0, roof).toFixed(0) + ' m';
      el('cost').textContent = (cost / (60 * TOWER_DT)).toFixed(1) + ' ms per frame';
      el('hint').textContent = paused ? 'Paused. Drag to look around.' :
        cutDone && sim.impact ? `Cut ${((sim.tick - sim.impact.tick) * TOWER_DT).toFixed(0)} s ago.` : 'Standing. Cut its supports.';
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
