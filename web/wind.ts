import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const $ = (id:string) => document.getElementById(id)!;
const slider = (id:string) => $(id) as HTMLInputElement;
const value = (id:string) => slider(id).valueAsNumber;
const slice = $('slice') as HTMLSelectElement;
const quantity = $('quantity') as HTMLSelectElement;
const play = $('play') as HTMLButtonElement;
const canvas = document.querySelector('canvas')!;
const V = T.Vector3;
const stride = 11;
const capacity = 405;

type Field = WebAssembly.Exports & {
  memory: WebAssembly.Memory;
  rows(): number;
  sample(n:number, tick:number, seed:number, bearing:number, speed:number, gust:number,
    rise:number, radius:number, shift:number, wing:number): number;
};

// Scenery only. The entire 160 m square of probes sits over open water.
function lake(scene:T.Scene) {
  const land = new T.PlaneGeometry(1500,1500,120,120).rotateX(-Math.PI/2);
  const p = land.attributes.position;
  const colours = [];
  for (let i=0;i<p.count;i++) {
    const x=p.getX(i), z=p.getZ(i);
    const ridge = Math.hypot(x*0.87,z*0.57)-118+10*Math.sin(z/24)+9*Math.sin(x/36);
    const h = Math.min(1,Math.max(0,ridge/180)) *
      (125 + 34*Math.sin(x/55+z/72) + 28*Math.cos(z/24-x/91) + 10*Math.cos(x/7+z/9));
    p.setY(i,h-3);
    const colour = new T.Color(h<6?0x7a9186:h<40?0x335f54:h<90?0x31505b:h<135?0x586676:0xc9dce5);
    colours.push(colour.r,colour.g,colour.b);
  }
  land.setAttribute('color',new T.Float32BufferAttribute(colours,3));
  scene.add(new T.Mesh(land,new T.MeshStandardMaterial({vertexColors:true,flatShading:true})));
  const water = new T.Mesh(new T.PlaneGeometry(1500,1500),new T.MeshBasicMaterial({color:0x0c4357}));
  water.rotation.x=-Math.PI/2;
  const grid = new T.GridHelper(160,8,0x63a9a8,0x29657a);
  grid.position.y=0.1;
  const sun = new T.DirectionalLight(0xffebd2,2);
  sun.position.set(-3,4,2);
  scene.add(water,grid,sun,new T.HemisphereLight(0xcfe7ff,0x93bcce,1.2));
  scene.background=new T.Color(0xbad7e6);
  scene.fog=new T.Fog(0xbad7e6,400,870);
}

async function start() {
  const res = await fetch('./wind.wasm');
  if (!res.ok) throw Error('Build the wind experiment first');
  const field = (await WebAssembly.instantiate(await res.arrayBuffer())).instance.exports as Field;
  const data = new Float64Array(field.memory.buffer,field.rows(),stride*capacity);
  const renderer = new T.WebGPURenderer({canvas,antialias:true,forceWebGL:true});
  await renderer.init();
  renderer.setPixelRatio(Math.min(1.75,devicePixelRatio));
  const scene = new T.Scene();
  lake(scene);
  const camera = new T.PerspectiveCamera(41,1,0.5,2000);
  const controls = new OrbitControls(camera,canvas);
  controls.enablePan=false;
  controls.minDistance=80;
  controls.maxDistance=570;
  controls.maxPolarAngle=Math.PI*0.49;
  controls.target.set(0,40,0);
  camera.position.set(105,174,302);
  const arrow = new T.LatheGeometry([[0,0],[.045,0],[.045,.61],[.145,.61],[0,1]].map(([x,y])=>new T.Vector2(x,y)),8);
  const material = new T.MeshBasicMaterial({fog:false,side:T.DoubleSide});
  const arrows = new T.InstancedMesh(arrow,material,capacity);
  const dots = new T.InstancedMesh(new T.SphereGeometry(.65,8,6),material,capacity);
  const marker = new T.Mesh(new T.TorusGeometry(4.5,.52,6,32),new T.MeshBasicMaterial({color:0xffea66,fog:false}));
  scene.add(arrows,dots,marker);
  const positions = Array.from({length:capacity},()=>new V());
  const indices = [new Uint16Array(capacity),new Uint16Array(capacity)];
  const temp=new T.Object3D(), up=new V(0,1,0), vector=new V();
  const selected=new V(0,50,0);
  let playing=true, tick=0, last=performance.now(), remainder=0, dirty=true;
  let n=0, probe=0;
  function layout() {
    const mode=slice.selectedIndex;
    if (mode===2) selected.z=0;
    n=0;
    if (mode!==3) {
      for (let y=10;y<=90;y+=20) for (let z=-80;z<=80;z+=20) for (let x=-80;x<=80;x+=20) {
        if ((mode===1 && y!==selected.y) || (mode===2 && z!==0)) continue;
        positions[n].set(x,y,z);
        if (positions[n].equals(selected)) probe=n;
        positions[n].toArray(data,n*stride);
        n++;
      }
    }
    $('hidden').hidden=!!n;
    $('hidden').textContent='Wind display off · no samples';
    document.querySelector<HTMLElement>('.panel')!.hidden=!n;
    document.querySelector<HTMLElement>('.legend')!.style.display=n?'':'none';
    arrows.visible=dots.visible=marker.visible=!!n;
    dirty=true;
  }

  const rising=new T.Color(0xff943b), sinking=new T.Color(0x43bbff), level=new T.Color(0xd5ffff);
  function update() {
    dirty=true;
    $('clock').textContent=(tick/60).toFixed(1)+' s';
    if (!n) return;
    const mode=quantity.selectedIndex;
    field.sample(n,tick,173,value('bearing'),value('wind'),value('gust')/100,value('rise'),0,0,1);
    arrows.count=dots.count=0;
    const scale=[1.7,.43,.0038][mode];
    for (let i=0;i<n;i++) {
      const k=i*stride;
      vector.fromArray(data,k+(mode===2?8:3));
      if (mode===1) vector.x-=25;
      const len=vector.length();
      const dot=len<1e-6;
      const mesh=dot?dots:arrows;
      temp.position.copy(positions[i]);
      if (!dot) temp.quaternion.setFromUnitVectors(up,vector.normalize());
      temp.scale.setScalar(dot?1:Math.max(3,Math.min(18,scale*len)));
      temp.updateMatrix();
      indices[+dot][mesh.count]=i;
      mesh.setMatrixAt(mesh.count,temp.matrix);
      const vertical=data[k+4];
      mesh.setColorAt(mesh.count++,vertical>.01?rising:vertical<-.01?sinking:level);
    }
    for (const mesh of [arrows,dots]) {
      mesh.instanceMatrix.needsUpdate=true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate=true;
      mesh.computeBoundingSphere();
    }
    marker.position.copy(selected);
    const k=probe*stride;
    vector.fromArray(data,k+3);
    $('location').textContent='Wind at '+selected.y+' m';
    $('speed').textContent=vector.length().toFixed(2)+' m/s';
    $('vertical').textContent=(vector.y>0?'+':'')+vector.y.toFixed(2)+' m/s';
    $('vector').textContent='East '+vector.x.toFixed(2)+'  ·  North '+(-vector.z).toFixed(2)+'  ·  Up '+vector.y.toFixed(2)
      +' m/s    /    '+data[k+6].toFixed(3)+' kg/m³    /    '+n+' samples';
    vector.x-=25;
    $('relative').textContent=vector.length().toFixed(2)+' m/s';
    $('force').textContent=Math.round(data[k+9])+' N';
  }

  const presets:Record<string,number[]> = {calm:[90,0,0,0],breeze:[45,7,35,0],thermal:[90,3,20,7]};
  const weather=['bearing','wind','gust','rise'];
  function configure() {
    for (const [id,values] of Object.entries(presets))
      $(id).setAttribute('aria-pressed',String(weather.every((key,i)=>value(key)===values[i])));
    $('direction').textContent=value('bearing')+'° '+['N','NE','E','SE','S','SW','W','NW'][Math.round(value('bearing')/45)%8];
    for (const id of ['wind','gust','rise','height'])
      $(id).previousElementSibling!.querySelector('output')!.textContent=value(id)+(id==='gust'?'%':id==='height'?' m':' m/s');
    $('scale').textContent=['10 m/s ≈ 17 m','25 m/s ≈ 11 m','3,000 N ≈ 11 m'][quantity.selectedIndex]+
      ' on the 20 m grid. Length limited to 3–18 m. Colour shows vertical air speed.';
    selected.y=value('height');
    layout();
    update();
  }
  for (const [id,values] of Object.entries(presets)) $(id).onclick=()=>{
    weather.forEach((key,i)=>slider(key).valueAsNumber=values[i]);
    configure();
  };
  document.querySelectorAll('input,select').forEach(e=>e.addEventListener('input',configure));
  play.onclick=()=>{
    playing=!playing;
    play.textContent=playing?'Pause':'Play';
    last=performance.now();
  };
  const startPoint=new T.Vector2(), ray=new T.Raycaster();
  canvas.onpointerdown=e=>startPoint.set(e.clientX,e.clientY);
  canvas.onpointerup=e=>{
    if (!n || startPoint.distanceTo(new T.Vector2(e.clientX,e.clientY))>5) return;
    const rect=canvas.getBoundingClientRect();
    ray.setFromCamera(new T.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
    const hit=ray.intersectObjects([arrows,dots],false)[0];
    if (hit?.instanceId===undefined) return;
    selected.copy(positions[indices[+(hit.object===dots)][hit.instanceId]]);
    slider('height').valueAsNumber=selected.y;
    configure();
  };
  new ResizeObserver(()=>{
    camera.aspect=canvas.clientWidth/canvas.clientHeight;
    // Reserve space for the readouts, including on a portrait screen.
    camera.zoom=Math.min(.91,camera.aspect*.98);
    camera.setViewOffset(canvas.clientWidth,canvas.clientHeight,0,canvas.clientHeight*.035,
      canvas.clientWidth,canvas.clientHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
    controls.update();
    dirty=true;
  }).observe(canvas);
  controls.addEventListener('change',()=>{ dirty=true; });
  configure();
  function frame(now:number) {
    if (playing) {
      remainder+=Math.min(250,now-last);
      const batches=Math.floor(remainder/100);
      if (batches>0) {
        tick+=6*batches;
        remainder-=100*batches;
        update();
      }
    }
    last=now;
    if (dirty) {
      dirty=false;
      marker.quaternion.copy(camera.quaternion);
      renderer.render(scene,camera);
      play.disabled=false;
      document.documentElement.dataset.ready='1';
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
start().catch(err=>{ $('hidden').hidden=false; $('hidden').textContent=String(err); });
