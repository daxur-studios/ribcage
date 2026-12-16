import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Core } from '../src/core.ts';
import { NOMINAL_SPIN, RADIUS, Station } from '../src/station-scene.ts';
import { stationModel } from './station-model.ts';

const el = (id:string) => document.getElementById(id)!;
const button = (id:string) => el(id) as HTMLButtonElement;
const canvas = document.querySelector('canvas')!;

function backdrop() {
  const sky = new T.Group();
  const points = [];
  for (let i=0; i<5000; i++) {
    const z = (i+0.5)/2500-1, r = Math.sqrt(1-z*z);
    points.push(350*r*Math.cos(2.39996*i),350*r*Math.sin(2.39996*i),350*z);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(points,3));
  sky.add(new T.Points(geometry,new T.PointsMaterial({size:0.75,color:0xaacdf7})));
  const globe = new T.Mesh(new T.SphereGeometry(65,96,64),new T.MeshStandardMaterial({color:0x3d84c9,roughness:0.9}));
  globe.position.set(130,-93,-119);
  sky.add(globe);
  return sky;
}

async function start() {
  const renderer = new T.WebGPURenderer({canvas,antialias:true,forceWebGL:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.6));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  await renderer.init();
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw Error('Missing physics build');
  const core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  const scene = new T.Scene();
  scene.background = new T.Color(0x050c1a);
  const model = stationModel(), sky = backdrop();
  const camera = new T.PerspectiveCamera(41,1,0.05,600);
  const controls = new OrbitControls(camera,canvas);
  controls.enablePan = false;
  const key = new T.DirectionalLight(0xfff1d7,2.8);
  key.position.set(-9,-RADIUS+14,7);
  key.target.position.set(0,-RADIUS,0);
  key.castShadow = true;
  key.shadow.mapSize.set(1536,1536);
  Object.assign(key.shadow.camera,{left:-12,right:12,top:12,bottom:-12,near:0.5,far:36});
  key.shadow.normalBias = 0.012;
  key.shadow.bias = -0.00018;
  const blue = new T.DirectionalLight(0x86baff,1.8);
  blue.position.set(3,4,-6);
  scene.add(model.ring,sky,key,key.target,blue,new T.HemisphereLight(0xedf7ff,0x768ec3,1.6));

  let sim = new Station(core);
  let outside = false, paused = false, launch = -Infinity;
  let checkpoint: { station: ReturnType<Station['save']>; launch: number; carry: number } | undefined;
  let previous = 0, carry = 0;
  function view(external:boolean) {
    outside = external;
    button('deck').setAttribute('aria-pressed',String(!external));
    button('outside').setAttribute('aria-pressed',String(external));
    el('dial').style.visibility = external ? 'hidden' : '';
    controls.minDistance = external ? 36 : 3;
    controls.maxDistance = external ? 250 : camera.aspect < 1 ? 26 : 18;
    controls.maxPolarAngle = external ? Math.PI : 1.46;
    key.castShadow = !external;
    key.position.set(-9,external?14:-RADIUS+14,7);
    key.target.position.set(0,external?0:-RADIUS,0);
    controls.target.set(0,external?0:0.82-RADIUS,0);
    const portrait = camera.aspect < 1;
    const scale = external ? Math.max(1.13,0.88/camera.aspect) :
      portrait ? Math.max(1,0.7/camera.aspect) : Math.max(1,1.45/camera.aspect);
    const eye = external ? new T.Vector3(-44,28,84) :
      portrait ? new T.Vector3(-1.1,11,9) : new T.Vector3(-10.6,4.6,4.4);
    camera.position.copy(controls.target).addScaledVector(eye,scale);
    controls.update();
  }
  function resize() {
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
    view(outside);
  }
  window.addEventListener('resize',resize);
  resize();
  button('deck').onclick = () => view(false);
  button('outside').onclick = () => view(true);
  const pause = (value:boolean) => {
    paused = value;
    button('pause').textContent = paused?'Resume':'Pause';
    previous = 0;
  };
  button('pause').onclick = () => pause(!paused);
  button('walk').onclick = () => {
    sim.walking = !sim.walking;
    button('walk').textContent = sim.walking?'Stop walker':'Start walker';
    pause(false);
  };
  button('speed').onclick = () => {
    const low = sim.targetSpin === NOMINAL_SPIN;
    sim.changeSpin(low);
    button('speed').textContent = low?'Full speed':'Slow ring';
    pause(false);
  };
  button('save').onclick = () => {
    checkpoint = { station: sim.save(), launch, carry };
    button('restore').disabled = false;
    button('restore').textContent = 'Restore ' + (sim.tick / 60).toFixed(1) + ' s';
  };
  button('restore').onclick = () => {
    if (!checkpoint) return;
    sim.load(checkpoint.station);
    launch = checkpoint.launch;
    carry = checkpoint.carry;
    model.trace(launch);
    button('walk').textContent = sim.walking ? 'Stop walker' : 'Start walker';
    button('speed').textContent = sim.targetSpin === NOMINAL_SPIN ? 'Slow ring' : 'Full speed';
    pause(true);
  };
  button('toss').onclick = () => {
    sim.toss();
    launch = sim.tick;
    model.trace(launch);
    button('toss').disabled = true;
    pause(false);
  };
  button('reset').onclick = () => {
    sim.dispose();
    sim = new Station(core);
    model.trace(-Infinity);
    launch = -Infinity;
    carry = 0;
    button('walk').textContent = 'Stop walker';
    button('speed').textContent = 'Slow ring';
    pause(false);
    view(false);
  };
  function draw(now:number) {
    if (!paused && previous) carry += Math.min(0.1,(now-previous)/1000);
    previous = now;
    while (carry >= 1/60) {
      sim.step();
      model.sample(sim);
      carry -= 1/60;
    }
    model.update(sim);
    model.ring.rotation.z = outside ? sim.angle : 0;
    sky.rotation.z = outside ? 0 : -sim.angle;
    el('rotor').setAttribute('transform','rotate('+(-sim.angle*180/Math.PI)+')');
    el('sleep').textContent = sim.asleep+' / '+sim.cargo.length;
    el('gravity').textContent = (sim.gravity/9.81).toFixed(2)+' g';
    el('spin').textContent = (sim.spin*30/Math.PI).toFixed(2)+' rpm';
    button('toss').disabled = !sim.parked[0] || launch === sim.tick;
    const ramping = sim.spin !== sim.targetSpin;
    el('hint').textContent = paused ? 'Paused · Drag to look around' :
      ramping ? 'Changing spin wakes the cargo. Watch it settle again.' :
      sim.asleep === sim.cargo.length ? (outside ? 'Cargo at rest on deck · Floor speed '+(sim.spin*RADIUS).toFixed(1)+' m/s relative to the hub' :
        'Teal means asleep. Toss a crate to wake it and watch its path curve.') :
      sim.tick-launch < 160 && sim.asleep === sim.cargo.length-1 ? 'One crate awake · The others stay asleep on the spinning deck.' :
      'Amber means awake. Teal means asleep on the deck.';
    controls.update();
    model.cutaway(outside ? 0 : camera.position.x);
    renderer.render(scene,camera);
    requestAnimationFrame(draw);
  }
  draw(0);
}

start().catch(error => {
  el('hint').textContent = 'Could not start the station. '+error.message;
  console.error(error);
});
