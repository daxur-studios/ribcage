import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Core } from '../src/core.ts';
import { ImpactScene, spans, pitch, type Setup } from '../src/impact-scene.ts';
import { sweepCity } from '../src/city-waves.ts';
import type { Vec } from '../src/structures.ts';
import { Bay } from './impact-bay.ts';

const el = (id:string)=>document.getElementById(id)!;
const input = (id:string)=>el(id) as HTMLSelectElement;
const go = el('go') as HTMLButtonElement;
const hint = el('hint');
const canvas = document.querySelector('canvas')!;
const keys = ['source','scale','district','detail'] as const;
const params = new URLSearchParams(location.search);
for (const k of [...keys,'speed']) {
  const v = params.get(k);
  if (v && Array.from(input(k).options).some(o=>o.value===v)) input(k).value = v;
}

async function main() {
  const renderer = new T.WebGPURenderer({canvas,antialias:true,forceWebGL:true});
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.setPixelRatio(Math.min(1.6,devicePixelRatio));
  await renderer.init();
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw Error('Missing physics build');
  const core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  const scene = new T.Scene();
  scene.background = new T.Color(0xc0e6eb);
  scene.fog = new T.Fog(0xc0e6eb,165,410);
  const camera = new T.PerspectiveCamera(39,1,.25,800);
  const controls = new OrbitControls(camera,canvas);
  controls.maxPolarAngle = 1.46;
  controls.minDistance = 7;
  controls.maxDistance = 350;
  const sun = new T.DirectionalLight(0xffe2b9,2.55);
  sun.position.set(-60,105,48);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048,2048);
  sun.shadow.normalBias = .045;
  scene.add(sun,new T.HemisphereLight(0xfff8ed,0xc5d6ef,1.68));
  const bay = new Bay(scene);
  let sim:ImpactScene;
  let playing = false, started = false, dirty = true;
  let target:Vec = [0,0,0];
  let last = 0, carry = 0;
  function resize() {
    renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
    camera.aspect = canvas.clientWidth/canvas.clientHeight;
    camera.updateProjectionMatrix();
    dirty = true;
  }
  function home() {
    const d = pitch*(spans[sim.setup.district]+.5);
    const zoom = Math.max(1.13,Math.min(2.28,1.31/camera.aspect));
    camera.position.set(d*1.33*zoom,d*1.79*zoom,d*2.19*zoom);
    controls.target.set(0,d*(camera.aspect<1 ? .12 : .04),0);
    controls.update();
    const reach = d*1.55;
    Object.assign(sun.shadow.camera,{left:-reach,right:reach,bottom:-reach,top:reach,near:1,far:300});
    sun.shadow.camera.updateProjectionMatrix();
    scene.fog = new T.Fog(0xc0e6eb,d*4.3*zoom,d*8.3*zoom);
  }

  function status() {
    let pieces = 0, broken = 0;
    for (const r of sim.city.damaged.values()) {
      if (r.split.size || r.loose.size) broken++;
      pieces += r.loose.size+r.fragments.filter(f=>!f.anchored).length;
    }
    el('count').textContent = String(sim.city.sites.length);
    el('pieces').textContent = String(pieces);
    el('broken').textContent = String(broken);
    el('hits').textContent = String(sim.ejectaHits);
    go.textContent = playing ? 'Pause' : sim.done ? 'Replay' : started ? 'Resume' : '▶ Play';
    const volcano = sim.setup.source==='volcano';
    hint.textContent = !started ? (volcano ? 'Three eruptions from the central vent' : sim.setup.source==='quake' ? 'Tap epicentre · Ground wave shears foundations' : 'Tap a target · Drag to orbit · Scroll to zoom') :
      (sim.done ? 'Settled' : !playing ? 'Paused' : sim.groundWaves.length && !sim.waves.length ? 'Ground wave' : sim.waves.length ? 'Shockwave' :
        !sim.explosions ? (volcano ? 'Venting' : (sim.setup.source==='meteor' || sim.setup.source==='airburst') ? 'Incoming meteor' : sim.setup.source==='quake' ? 'Seismic tremor' : 'Ready') :
        sim.stones.length ? 'Falling rock' : 'Settling')+'  ·  '+sim.explosions+(sim.explosions===1?' wave':' waves')+'  ·  '+sim.city.active.size+' active';
    canvas.dataset.tick = String(sim.tick);
  }
  function reset(reframe:boolean) {
    sim?.dispose();
    const baseSetup = Object.fromEntries(keys.map(k=>[k,input(k).value])) as unknown as Setup;
    const setup:Setup = { ...baseSetup, groundWaves: true, maxBoulders: 32 };
    sim = new ImpactScene(core,setup,target);
    playing = started = false;
    carry = 0;
    if (setup.source==='meteor' || setup.source==='airburst') {
      // Skip the high part of the flight only when it clears the skyline.
      const stone = sim.stones[0];
      const descent:Vec = [6.5,-20,-2.5];
      if (!sweepCity(sim.city,stone.pos,descent,stone.radius+.4,1))
        for (let t=0;t<24;t++) sim.step();
    }
    if (reframe) home();
    bay.layout(sim);
    bay.draw(sim);
    status();
    dirty = true;
  }
  function toggle() {
    if (sim.done) reset(false);
    started = true;
    playing = !playing;
    last = performance.now();
    status();
  }
  resize();
  reset(true);
  window.addEventListener('resize',()=>{resize();home();});
  controls.addEventListener('change',()=>{ dirty = true; });
  go.onclick = toggle;
  el('reset').onclick = ()=>{target=[0,0,0];reset(true);};
  for (const k of keys) input(k).onchange = ()=>{
    if (k==='district'||k==='source') target = [0,0,0];
    reset(k==='district');
  };
  const ray = new T.Raycaster();
  let down:T.Vector2|undefined;
  canvas.addEventListener('pointerdown',e=>{down = e.isPrimary && e.button===0 ? new T.Vector2(e.clientX,e.clientY) : undefined;});
  canvas.addEventListener('pointerup',e=>{
    if (playing || sim.setup.source==='volcano' || !down || down.distanceTo(new T.Vector2(e.clientX,e.clientY))>4) return;
    const rect = canvas.getBoundingClientRect();
    ray.setFromCamera(new T.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
    const point = ray.ray.intersectPlane(new T.Plane(new T.Vector3(0,1,0),0),new T.Vector3());
    if (!point) return;
    const origin = ray.ray.origin, delta = point.clone().sub(origin);
    const hit = sweepCity(sim.city,origin.toArray(),delta.toArray(),.01,1);
    if (hit) point.copy(origin).addScaledVector(delta,hit.hit.fraction);
    if (Math.max(Math.abs(point.x),Math.abs(point.z))>pitch*(spans[sim.setup.district]+.5)) return;
    target = point.toArray();
    reset(false);
  });
  const stepped = params.get('stepped') === '1';
  function advance(dtMs:number) {
    if (playing) {
      carry = Math.min(8,carry+Math.max(0,dtMs)*.06*Number(input('speed').value));
      if (carry>=1) {
        while (carry>=1 && !sim.done) {sim.step();carry--;}
        if (sim.done) playing = false;
        bay.draw(sim);
        status();
        dirty = true;
      }
    }
    if (dirty) {renderer.render(scene,camera); dirty = false;}
  }
  function draw(t:number) {
    advance(t-last);
    last = t;
  }
  (window as unknown as { stepImpacts?: (ms:number) => void }).stepImpacts = (ms:number) => {
    advance(ms);
  };
  go.disabled = false;
  document.documentElement.dataset.ready = '1';
  if (!stepped) {
    await renderer.setAnimationLoop(t=>{
      try {draw(t);} catch (error) {playing = false;showError(error);}
    });
  } else {
    renderer.render(scene, camera);
  }
}
function showError(error:unknown) {
  hint.textContent = String(error);
  console.error(error);
}
main().catch(showError);
