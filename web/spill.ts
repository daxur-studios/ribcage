/** Purpose: the Colony spill page: break a colony full of water in orbit, or drop it on the Moon. Value: shows contents leaving a wreck and joining a world. */
import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DT, G, ONE_G_SPIN, RADIUS } from '../src/colony-crash.ts';
import { AIR, ColonySpill, type Place } from '../src/colony-spill.ts';
import { Core } from '../src/core.ts';
import { SUN, SpillView } from './spill-view.ts';

const el = (id: string): HTMLElement => document.getElementById(id)!;
const button = (id: string): HTMLButtonElement => el(id) as HTMLButtonElement;
const canvas = document.querySelector('canvas')!;
type ViewName = 'whole' | 'close' | 'inside' | 'above' | 'ground';
const press = (group: string, key: string, value: string): void => {
  for (const b of document.querySelectorAll<HTMLButtonElement>(`#${group} button`)) b.setAttribute('aria-pressed', String(b.dataset[key] === value));
};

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
  scene.background = new T.Color(0x020308);
  const camera = new T.PerspectiveCamera(45, 1, 0.05, 1500);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  const sun = new T.DirectionalLight(0xfff1dc, 3.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 26, bottom: -26, near: 1, far: 160 });
  sun.shadow.normalBias = 0.08;
  scene.add(sun, sun.target, new T.HemisphereLight(0x9db4d6, 0x5a554c, 0.75));

  let sim: ColonySpill, view: SpillView, name: ViewName = 'whole', place: Place = 'orbit';
  let paused = false, rate = 1, carry = 0, previous = 0, cost = 0, seen = 0, shownAt = 0, reach = 0, whole = 1, soilWhole = 1;
  const centre = new T.Vector3(), last = new T.Vector3();
  const water = el('water') as HTMLSelectElement, hard = el('hard') as HTMLSelectElement;

  const find = (): T.Vector3 => {
    const p = sim.crash.shown, m = sim.crash.hull.mass;
    centre.set(0, 0, 0);
    for (let n = 0; n < m.length; n++) { const w = m[n]! / sim.crash.totalMass / 1000; centre.x += p[n * 3]! * w; centre.y += p[n * 3 + 1]! * w; centre.z += p[n * 3 + 2]! * w; }
    return centre;
  };
  /** How far out the lumps have got, km. */
  const spread = (): number => {
    let sum = 0;
    for (let n = 0; n < sim.flying * 3; n++) sum += (sim.at[n]! / 1000 - centre.getComponent(n % 3)) ** 2;
    return Math.max(14, Math.min(60, Math.sqrt(sum / Math.max(1, sim.flying))));
  };
  function look(next: ViewName): void {
    name = next;
    press('views', 'view', next);
    find();
    last.copy(centre);
    reach = 14;
    const wide = Math.max(1, 1.5 / camera.aspect);
    controls.minDistance = next === 'inside' ? 0.5 : 3;
    controls.maxDistance = 300;
    if (next === 'inside') { controls.target.copy(centre).add(new T.Vector3(-3, 0, 0)); camera.position.copy(centre).add(new T.Vector3(13, 0.4, 0.8)); }
    else if (next === 'close') { controls.target.copy(centre).add(new T.Vector3(4, 0, 0)); camera.position.copy(centre).add(new T.Vector3(13 * wide, 3.5, 11 * wide)); }
    else if (next === 'above') { controls.target.set(4, 0, 1); camera.position.set(6, 25 * wide, 22 * wide); }
    else if (next === 'ground') { controls.target.set(centre.x + 4, 1.5, centre.z); camera.position.set(centre.x + 15, 0.5, centre.z + 21 * wide); }
    else {
      const low = place === 'moon' ? centre.y * 0.65 : centre.y;
      controls.target.copy(centre).setY(low); camera.position.copy(centre).add(new T.Vector3(21 * wide, 9, 33 * wide));
    }
    controls.update();
  }
  function pause(value: boolean): void { paused = value; button('pause').textContent = value ? 'Resume' : 'Pause'; }
  function reset(): void {
    sim?.dispose();
    view?.dispose();
    sim = new ColonySpill(core, { place, water: Number(water.value), spin: ONE_G_SPIN });
    view = new SpillView(sim);
    view.structure = button('structure').getAttribute('aria-pressed') === 'true';
    scene.add(view.group);
    whole = sim.waterTally.aboard; soilWhole = sim.soilTally.aboard;
    carry = 0; seen = 0; shownAt = 0;
    const moon = place === 'moon';
    button('go').textContent = moon ? 'Drop it' : 'Spin it apart';
    button('go').disabled = hard.disabled = false;
    hard.hidden = !moon;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) b.hidden = !moon && (b.dataset['view'] === 'above' || b.dataset['view'] === 'ground');
    press('places', 'place', place);
    pause(false);
    look(!moon && (name === 'above' || name === 'ground') ? 'whole' : name);
  }
  function resize(): void {
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  }
  window.addEventListener('resize', resize);
  resize();
  reset();

  button('go').onclick = () => {
    if (place === 'moon') sim.drop(Number(hard.value), 150); else sim.crash.target = ONE_G_SPIN * Math.sqrt(8);
    button('go').disabled = hard.disabled = true;
    pause(false);
  };
  button('pause').onclick = () => pause(!paused);
  button('reset').onclick = reset;
  water.onchange = reset;
  button('structure').onclick = () => { view.structure = !view.structure; button('structure').setAttribute('aria-pressed', String(view.structure)); };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#places button')) b.onclick = () => { place = b.dataset['place'] as Place; reset(); };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) b.onclick = () => look(b.dataset['view'] as ViewName);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#rates button')) b.onclick = () => { rate = Number(b.dataset['rate']); press('rates', 'rate', b.dataset['rate']!); };

  function draw(now: number): void {
    if (!paused && previous) carry += Math.min(0.1, (now - previous) / 1000) * rate;
    previous = now;
    const began = performance.now();
    while (carry >= DT) {
      const t = performance.now();
      sim.step();
      cost += (sim.crash.tick < 20 ? 1 / sim.crash.tick : 0.05) * (performance.now() - t - cost);
      view.sample(sim);
      carry -= DT;
      // Slow down rather than freeze when the machine cannot keep up.
      if (!stepped && performance.now() - began > 30) { carry = 0; break; }
    }
    sim.crash.blend(carry / DT);
    const time = sim.time + carry, passed = Math.max(0, time - shownAt);
    shownAt = time;
    canvas.dataset['time'] = time.toFixed(2);
    find();
    const follow = centre.clone().sub(last), moon = place === 'moon';
    if (moon) follow.y *= name === 'inside' ? 1 : 0.65;
    if (name === 'above' || name === 'ground') follow.set(0, 0, 0);
    controls.target.add(follow); camera.position.add(follow);
    last.copy(centre);
    if (name === 'whole' && !moon) {
      // Draws back as the pieces fly apart.
      const next = reach + (spread() - reach) * Math.min(1, passed * 0.4);
      camera.position.sub(controls.target).multiplyScalar(next / reach).add(controls.target);
      reach = next;
    }
    if (moon) camera.position.y = Math.max(sim.crash.groundAt(camera.position.x * 1000, camera.position.z * 1000) / 1000 + 0.15, camera.position.y);
    controls.update();
    sun.target.position.copy(centre);
    sun.position.copy(centre).addScaledVector(SUN, 80);
    view.update(sim, camera, passed, carry);
    renderer.render(scene, camera);

    if (now - seen > 150) {
      seen = now;
      const { crash } = sim, w = sim.waterTally, s = sim.soilTally, share = (v: number, of: number): string => of ? Math.round(100 * v / of) + '%' : '–';
      el('gravity').textContent = crash.impact || crash.brokenCount > 40 ? 'Broken up' : (crash.spin ** 2 * RADIUS / G).toFixed(1) + ' g';
      el('broken').textContent = `${crash.brokenCount.toLocaleString('en')} / ${crash.hull.beams.length.toLocaleString('en')}`;
      el('aboard').textContent = share(w.aboard, whole);
      el('flying').textContent = share(w.flying, whole);
      el('landed').textContent = share(w.ground, whole);
      el('soil').textContent = share(s.ground, soilWhole);
      el('air').textContent = Math.round(100 * sim.air / AIR) + '%';
      for (const row of document.querySelectorAll<HTMLElement>('.moon')) row.hidden = !moon;
      el('cost').textContent = (cost / (60 * DT)).toFixed(1) + ' ms per frame';
      el('hint').textContent = (rate > 1 && !paused ? `${rate}× speed. ` : '') + (paused ? 'Paused. Drag to look around.' :
        crash.impact ? `Hit the Moon at ${crash.impact.speed.toFixed(0)} m/s, ${((crash.tick - crash.impact.tick) * DT).toFixed(0)} s ago.` :
        crash.falling ? 'Falling.' :
        crash.brokenCount > 20 ? 'Torn open. The water keeps the speed the hull gave it.' :
        crash.target !== null ? 'Spinning up. The water makes the hull heavier.' :
        `${(whole / 1e12).toFixed(1)} cubic kilometres of water aboard.`);
    }
    if (!stepped) requestAnimationFrame(draw);
  }
  // `?stepped=1`: a recorder draws each frame itself, `ms` of page time apart, so its pace cannot matter.
  const stepped = new URLSearchParams(location.search).has('stepped');
  let clock = 1;
  if (stepped) Object.assign(window, { stepSpill: (ms: number) => draw(clock += ms) });
  if (stepped) draw(clock); else requestAnimationFrame(draw);
  document.documentElement.dataset['ready'] = '1';
}

start().catch((error: Error) => { el('hint').textContent = 'Could not start: ' + error.message; console.error(error); });
