import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Core } from '../src/core.ts';
import { HZ } from './pressure-sim.ts';
import { apertures, Decompression, type Setup } from './decompression-sim.ts';
import { cabin, stars, stream } from './decompression-model.ts';
import { walkerModel } from './station-model.ts';

const el = (id:string) => document.getElementById(id)!;
const select = (id:string) => el(id) as HTMLSelectElement;
const play = el('play') as HTMLButtonElement;
const time = el('time') as HTMLInputElement;
const canvas = document.querySelector('canvas')!;

// Only store render samples. Rewind reads the tape. Advancing beyond
// the furthest sample always continues from the live world at its end.
function sample(s: Decompression) {
  const a = apertures[s.setup.opening];
  return {
    tick: s.step, pressure: s.gas.pressure, flow: s.flow, speed: s.speed,
    contact: s.contactAt, clear: s.clearAt, positions: s.positions,
    blocked: 1-s.breach.area/(a.width*a.height),
  };
}

async function start() {
  const renderer = new T.WebGPURenderer({canvas,antialias:true,alpha:true,forceWebGL:true});
  await renderer.init();
  renderer.setPixelRatio(Math.min(1.75,devicePixelRatio));
  renderer.setClearColor(0x000000,0);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(36,1,0.03,120);
  const controls = new OrbitControls(camera,canvas);
  controls.enablePan = false;
  controls.minDistance = 1.5;
  controls.maxDistance = 18;
  const key = new T.DirectionalLight(0xfff3d5,2.3);
  key.position.set(-4,6,3);
  const rim = new T.DirectionalLight(0x92ccff,2.1);
  rim.position.set(2,4,-4);
  scene.add(key,rim,new T.HemisphereLight(0xddeeff,0x7a99bf,1.7));
  stars(scene);
  const hull = cabin(scene), suit = walkerModel(scene), air = stream(scene);
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw Error('Missing physics build');
  const core = await Core.load(await res.arrayBuffer());
  let sim: Decompression;
  let tape: ReturnType<typeof sample>[] = [];
  let playing = false, cursor = 0, follow = true, lastTime = 0;
  let dirty = true;
  controls.addEventListener('change', () => { dirty = true; });

  function view() {
    const distance = Math.max(6.4, 7.2/camera.aspect);
    controls.target.set(0,0.94,-0.5);
    // Look from inside for the small window. The outside angle would
    // hide the character behind the solid wall as the hands touch it.
    const angle = select('opening').value === 'window' ? -0.32 : 0.32;
    camera.position.copy(controls.target).add(new T.Vector3(-1,0.14,angle).normalize().multiplyScalar(distance));
    controls.update();
  }
  function resize() {
    camera.aspect = canvas.clientWidth/canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
    view();
    if (sim) show();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();
  function show() {
    dirty = true;
    const tick = Math.floor(cursor);
    while (tape.length <= tick) {
      sim.tick();
      tape.push(sample(sim));
    }
    const f = tape[tick], s = sim.setup;
    const p = f.positions;
    suit.update(p, sim.walker);
    hull.insert.visible = tick === 0;
    air(s,tick,f.flow);
    const torso = sim.walker.torso;
    const centre = new T.Vector3().fromArray(p,3*torso[0]).lerp(new T.Vector3().fromArray(p,3*torso[7]),0.5);
    const target = new T.Vector3(0,0.94,-0.5);
    if (follow) {
      target.z = centre.z > 0 ? centre.z-0.5 : Math.min(-0.5,centre.z*0.7);
      target.y += (centre.y-1.24)*0.85;
      target.x = centre.x;
    }
    camera.position.add(target.clone().sub(controls.target));
    controls.target.copy(target);
    controls.update();
    el('pressure').textContent = (f.pressure/1000).toFixed(1);
    el('flow').textContent = f.flow.toFixed(1);
    el('velocity').textContent = Math.abs(f.speed).toFixed(2);
    el('clock').textContent = (tick/HZ).toFixed(2)+' s';
    time.value = String(tick);
    const action = s.opening === 'window' ? 'Break window' : 'Open hatch';
    play.textContent = playing ? 'Pause' : tick === 0 ? action : tick >= +time.max ? 'Replay' : 'Resume';
    el('mode').textContent = 'Zero g  /  '+ (tick === 0 ? 'Sealed' : f.flow > 0.05 ? 'Venting' : 'Open');
    el('result').textContent = tick === 0 ? (s.strapped ? 'Restraint engaged' : 'Free floating') :
      s.outside === 100_000 ? 'Equal pressure · No outflow' :
      f.clear ? 'Suit cleared at '+(f.clear/HZ).toFixed(2)+' s' :
      s.strapped ? 'Restraint holding' :
      f.contact && f.blocked > 0.2 ? 'At rim · '+Math.round(f.blocked*100)+'% blocked' :
      f.contact ? 'Rim contact at '+(f.contact/HZ).toFixed(2)+' s' :
      centre.z > 0 ? 'Crossing opening' : f.speed > 0.05 ? 'Drifting toward opening' : 'Inside cabin';
  }
  function reset() {
    const setup: Setup = {
      opening: select('opening').value === 'window' ? 'window' : 'hatch',
      distance: +select('distance').value,
      outside: +select('outside').value,
      strapped: select('restraint').value === 'seat',
    };
    if (sim && sim.setup.opening !== setup.opening) view();
    sim?.world.free();
    sim = new Decompression(core,setup);
    hull.configure(setup);
    tape = [sample(sim)];
    cursor = 0;
    playing = false;
    time.max = String(HZ*(setup.opening === 'window' ? 10 : 3));
    show();
  }
  for (const id of ['opening','distance','restraint','outside']) select(id).onchange = reset;
  el('view').onclick = () => { view(); show(); };
  el('follow').onclick = () => {
    follow = !follow;
    el('follow').setAttribute('aria-pressed',String(follow));
    show();
  };
  el('reset').onclick = reset;
  time.oninput = () => { playing = false; cursor = +time.value; show(); };
  play.onclick = () => {
    if (cursor >= +time.max) cursor = 0;
    playing = !playing;
    lastTime = performance.now();
    show();
  };
  reset();
  play.disabled = false;
  function frame(now:number) {
    if (playing) {
      const before = Math.floor(cursor);
      cursor = Math.min(+time.max, cursor+Math.max(0,Math.min(100,now-lastTime))*0.001*HZ*(+select('rate').value));
      if (cursor >= +time.max) playing = false;
      if (before !== Math.floor(cursor)) show();
    }
    lastTime = now;
    if (dirty) {
      renderer.render(scene,camera);
      dirty = false;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

start().catch(e => { el('result').textContent = 'Could not start · '+e.message; console.error(e); });
