import * as T from 'three/webgpu';
import { Core } from '../src/core.ts';
import { Harbour, type Trial } from '../src/harbour-scene.ts';
import { model, skyline, street } from './harbour-land.ts';

const $ = (id:string) => document.getElementById(id)!;
const input = (id:string) => $(id) as HTMLInputElement;
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button'));
const canvas = $('bay') as HTMLCanvasElement;
const V = T.Vector3;

async function start() {
  const core = await Core.load(new Uint8Array(await (await fetch('./beam_core.wasm')).arrayBuffer()));
  const renderer = new T.WebGPURenderer({canvas,antialias:true,forceWebGL:true});
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(44,1,.15,580);
  const sun = new T.DirectionalLight(0xffebc2,2.25);
  sun.position.set(-25,40,17);
  scene.add(sun,new T.HemisphereLight(0xe2f4ff,0xfbe4cb,1.9));
  skyline(scene);

  const water = new T.PlaneGeometry(180,90,90,45).rotateX(-Math.PI/2);
  const sea = new T.Mesh(water,new T.MeshStandardMaterial({color:0x188eaa,flatShading:true,roughness:.33}));
  const horizon = new T.Mesh(new T.PlaneGeometry(600,400).rotateX(-Math.PI/2),sea.material);
  scene.add(sea,horizon);
  const streetView = new T.Group(), actors = new T.Group();
  scene.add(streetView,actors);
  const arrows = Array.from({length:27},()=>{
    const arrow = new T.ArrowHelper(new V(1,0,0),new V(),1,0xffe579);
    scene.add(arrow);
    return arrow;
  });
  const puff = new T.InstancedMesh(new T.IcosahedronGeometry(1,0),
    new T.MeshStandardMaterial({flatShading:true,transparent:true,opacity:.56,depthWrite:false}),320);
  const rain = new T.InstancedMesh(new T.BoxGeometry(.025,1,.025),
    new T.MeshBasicMaterial({color:0xd7ebff,transparent:true,opacity:.55}),900);
  puff.frustumCulled = rain.frustumCulled = false;
  scene.add(puff,rain);
  const dummy = new T.Object3D();
  let h:Harbour, running=false, debt=0;
  const channel=new T.Group();
  scene.add(channel);
  const marker=new T.CylinderGeometry(.15,.26,.68,9);
  for (let i=0;i<8;i++) for (const side of [-1,1]) {
    const buoy=new T.Mesh(marker,new T.MeshStandardMaterial({color:side<0?0xff5225:0x049d80}));
    buoy.position.set(i*4-4,.21,side<0?-7:3.4);
    channel.add(buoy);
    const cap=new T.Mesh(new T.BoxGeometry(.17,.32,.17),new T.MeshStandardMaterial({color:0xfff6d5}));
    cap.position.y=.45;
    buoy.add(cap);
  }
  const glints = new T.InstancedMesh(new T.BoxGeometry(1,1,1),
    new T.MeshBasicMaterial({color:0xb4f3f4,transparent:true,opacity:.58}),780);
  const wake = new T.InstancedMesh(glints.geometry,glints.material,84);
  glints.frustumCulled=wake.frustumCulled=false;
  scene.add(glints);
  channel.add(wake);
  let models: ((sim:Harbour)=>void)[] = [];
  const end = 720;
  const trace:string[]=[];
  function traceWind() {
    const speed=Math.hypot(...h.world.windAt(0,6,0));
    const x=h.tick/2, y=33-speed*.41;
    trace.push(x+','+y.toFixed(2));
    $('tip').setAttribute('cx',String(x));
    $('tip').setAttribute('cy',String(y));
  }
  function reset(mode:Trial) {
    h?.world.free();
    h = new Harbour(core,mode,+input('power').value/100,input('fracture').checked);
    debt=0;
    running=false;
    $('pct').textContent=input('power').value+'%';
    for (const tab of tabs) tab.setAttribute('aria-pressed',String(tab.textContent===mode));
    actors.clear();
    models=h.bodies.map(body=>model(actors,body));
    if (!streetView.children.length && h.town) street(streetView,h.bodies.filter(b=>b.kind==='roof'));
    $('structures').hidden=!h.town;
    $('wallGauge').hidden=!h.street;
    $('crossing').hidden=mode!=='Hurricane';
    $('hint').hidden=mode==='Hurricane';
    trace.length=0;
    if (mode==='Hurricane') traceWind();
    streetView.visible=h.town;
    channel.visible=mode==='Sailboat';
    const sky=h.town?0x8ea8bd:0x98d9fa;
    scene.background=new T.Color(sky);
    scene.fog=new T.FogExp2(h.town?0xaec2c9:0xb7d9ee,h.town?.007:.0048);
    sun.intensity=h.town?1.55:2.25;
    sea.material.color.set(h.town?0x236880:0x1385a0);
    sea.position.z=h.town?-58:-12;
    horizon.position.y=h.town?-2.4:-.025;
    const boat=mode==='Sailboat';
    $('label').textContent=h.street?'Roofs loose':h.town?'Roofs off':'East';
    $('label2').textContent=mode==='Hurricane' && h.street?'Hit water':h.town?'Car travel':boat?'Drift':'Height';
    $('gauge').textContent=mode==='Hurricane'?'Wind now':h.town?'Peak on street':boat?'At sail':'At envelope';
    $('hint').textContent=h.street?'Teal houses are reinforced. Switch off breakable walls to compare.':h.town?'Teal roofs have stronger ties. Try 20% wind and compare.':
      boat?'Fixed sail and keel · The wind blows across the boat.':'Free flight · Buoyancy lifts the hull as the wind carries it east.';
    draw();
  }

  function weather(t:number) {
    const s=h.strength;
    puff.visible=h.mode==='Tornado' && s>0;
    const hurricane=h.mode==='Hurricane';
    rain.visible=(h.mode==='Storm' || hurricane) && s>0;
    if (puff.visible) {
      for (let i=0;i<puff.count;i++) {
        const f=(i/320+t*.22*s)%1, y=f*34;
        const radius=(1.6+f*f*13+3*Math.exp(-f*30))*(.6+.5*s);
        const a=i*2.4+t*s*34/(2+radius)-f*4;
        dummy.position.set(h.centre+radius*Math.cos(a)-4*f,y,radius*Math.sin(a));
        dummy.scale.setScalar(radius*(.31+.15*Math.sin(i*72))+.48);
        dummy.updateMatrix();
        puff.setMatrixAt(i,dummy.matrix);
        puff.setColorAt(i,new T.Color(f<.09?0x786049:i%3?0x485765:0x263545));
      }
      puff.instanceMatrix.needsUpdate=puff.instanceColor!.needsUpdate=true;
    }
    if (rain.visible) {
      dummy.scale.setScalar(1);
      const [u,,w]=h.world.windAt(0,6,0);
      rain.count=hurricane?Math.round(900*Math.min(1,Math.abs(w)/42)):900;
      dummy.quaternion.setFromUnitVectors(new V(0,1,0),new V(-u,25,-w).normalize());
      for (let i=0;i<rain.count;i++) {
        const y=(i*53.13+500-t*25)%22;
        dummy.position.set(36*Math.sin(i*343)-(y-10)*u/25,y,32*Math.cos(i*14)-(y-10)*w/25);
        dummy.updateMatrix();
        rain.setMatrixAt(i,dummy.matrix);
      }
      dummy.rotation.set(0,0,0);
      rain.instanceMatrix.needsUpdate=true;
    }
    const levelAt=(x:number,z:number)=>h.mode==='Storm'||hurricane?h.world.waterSample(x,z).height:h.town?-1.4:0;
    const p=water.getAttribute('position');
    for (let i=0;i<p.count;i++) {
      const x=p.getX(i),z=p.getZ(i)+sea.position.z;
      const level=levelAt(x,z);
      p.setY(i,level+.023*Math.sin(x*2+z*3+t*2));
    }
    p.needsUpdate=true;
    for (let i=0;i<glints.count;i++) {
      const x=boatX(i),z=sea.position.z+42*Math.sin(i*9.1);
      const level=levelAt(x,z);
      dummy.position.set(x,level+.03,z);
      dummy.scale.set((h.town?1:.4)*(.6+.55*Math.sin(i+t*2)),.018,.065);
      dummy.updateMatrix();
      glints.setMatrixAt(i,dummy.matrix);
    }
    glints.instanceMatrix.needsUpdate=true;
    function boatX(i:number) {
      return h.mode==='Sailboat'?(i*23.7%40)-9:65*Math.sin(i*26);
    }
  }

  function draw() {
    const [x,y,z]=h.centreOf(h.bodies[0]), t=h.tick/60;
    const boat=h.mode==='Sailboat';
    const hurricane=h.mode==='Hurricane';
    const focus=h.town?new V(h.mode==='Tornado'?Math.max(-17,Math.min(17,h.centre*.65)):0,4,hurricane?-3:0):new V(x,y+(boat?1.65:-2),z);
    const offset=hurricane?new V(11,32,40):h.town?new V(4,28,38):boat?new V(4,3.4,9):new V(12,6,37);
    camera.position.copy(focus).addScaledVector(offset,Math.max(1,(h.town?1.23:.88)/camera.aspect));
    camera.lookAt(focus);
    models.forEach(fn=>fn(h));
    weather(t);
    arrows.forEach((a,i)=>{
      a.visible=input('vectors').checked;
      if (!a.visible) return;
      const k=boat?2:h.town?5:6;
      a.position.copy(focus).add(new V(i%9-4,0,Math.floor(i/9)-1).multiplyScalar(k));
      if (h.street) a.position.y=1.7;
      const v=new V(...h.wind(...a.position.toArray()));
      if (v.length()<.1) {a.visible=false;return;}
      a.setLength(k*Math.min(.92,v.length()/(h.town?70:12)),k*.19,k*.1);
      a.setDirection(v.normalize());
    });
    if (boat) {
      const heading=Math.atan2(h.p[5]-h.p[2],h.p[3]-h.p[0]);
      const speed=Math.hypot(h.p[0]-h.previous[0],h.p[2]-h.previous[2])*60;
      wake.visible=speed>.1;
      for (let i=0;i<wake.count;i++) {
        const f=(i/84+t*.8)%1, back=1.88+f*speed*1.6;
        const side=(i%2?1:-1)*(.78+f*1.26+.18*Math.sin(i*55));
        dummy.position.set(x-back*Math.cos(heading)-side*Math.sin(heading),.025,z-back*Math.sin(heading)+side*Math.cos(heading));
        dummy.scale.set(.49,.032,.16).multiplyScalar(1-f);
        dummy.rotation.y=-heading;
        dummy.updateMatrix();
        wake.setMatrixAt(i,dummy.matrix);
      }
      dummy.rotation.y=0;
      wake.instanceMatrix.needsUpdate=true;
    }
    const speed=hurricane?Math.hypot(...h.world.windAt(0,6,0)):h.town?h.peak:Math.hypot(...h.wind(x,boat?2.5:y,z));
    if (hurricane) {
      $('trace').setAttribute('points',trace.join(' '));
      $('phase').textContent=!h.strength?'Calm':Math.abs(t-6)<.6?'Eye':t<6?'Onshore wind':'Offshore wind';
    }
    $('wind').textContent=speed.toFixed(1)+' m/s';
    if (h.street) $('walls').textContent=h.street.wallsLost+' / 40';
    $('result').textContent=h.town?h.lost+' / 10':x.toFixed(1)+' m';
    $('result2').textContent=hurricane && h.street?String(h.wet.size):(h.town?h.travel:boat?z:y).toFixed(1)+' m';
    $('time').textContent=t.toFixed(1)+' / 12 s';
    $('play').textContent=running?'Pause':h.tick===end?'Replay':h.tick?'Resume':'Run';
    renderer.render(scene,camera);
  }

  function resize() {
    camera.aspect=canvas.clientWidth/canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
  }
  function toggle() {
    if (h.tick===end) reset(h.mode);
    running=!running;
    draw();
  }
  resize();
  reset('Tornado');
  new ResizeObserver(()=>{resize();draw();}).observe(canvas);
  tabs.forEach(tab=>tab.onclick=()=>reset(tab.textContent as Trial));
  $('reset').onclick=()=>reset(h.mode);
  $('play').onclick=toggle;
  input('power').oninput=()=>reset(h.mode);
  input('fracture').onchange=()=>reset(h.mode);
  input('vectors').onchange=draw;
  let before=performance.now();
  function frame(now:number) {
    const dt=Math.min(.15,(now-before)/1000);
    before=now;
    if (running) {
      debt+=dt*(input('slow').checked?30:60);
      while (debt>=1 && h.tick<end) {
        h.step();
        if (h.mode==='Hurricane') traceWind();
        debt--;
      }
      if (h.tick===end) running=false;
      draw();
    }
    requestAnimationFrame(frame);
  }
  document.documentElement.dataset.ready='1';
  requestAnimationFrame(frame);
}
start().catch(e=>{ $('hint').textContent=String(e); console.error(e); });
