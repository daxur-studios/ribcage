// Live WebAssembly drive. Cutaway hides rock only in the view.
import * as T from 'three/webgpu';
import { Core } from '../src/core.ts';
import { centre, count, drive, stock, tunnel } from './terrain-drive.ts';

const el = (id:string) => document.getElementById(id)!;
const core = await Core.load(new Uint8Array(await (await fetch('./beam_core.wasm')).arrayBuffer()));
const renderer = new T.WebGPURenderer({canvas:document.querySelector('canvas')!,antialias:true,forceWebGL:true});
await renderer.init();
const scene = new T.Scene(), camera = new T.PerspectiveCamera(43,1,0.05,350);
const sky = new T.Color(0xa6d4df);
scene.background = sky;
scene.fog = new T.FogExp2(sky,0.012);
const sun = new T.DirectionalLight(0xffefd0,2.4);
sun.position.set(-20,26,12);
scene.add(sun,new T.HemisphereLight(0xfff8ea,0x7f7992,1.8));
const material = (color:number) => new T.MeshStandardMaterial({color,roughness:0.89,flatShading:true});
const cube = new T.BoxGeometry();
function box(parent:T.Object3D, mat:T.Material, w:number,h:number,d:number,x:number,y:number,z:number) {
  const m = new T.Mesh(cube,mat);
  m.scale.set(w,h,d); m.position.set(x,y,z); parent.add(m);
  return m;
}
const bed = material(0x987156), chalk = material(0xfed693);
for (const side of [-1,1]) {
  box(scene,bed,60,1,12,48*side,-0.51,0);
  box(scene,bed,150,1,52,0,-1.34,32*side);
  box(scene,bed,150,2,0.04,0,-1.01,6*side);
  for (let i=0;i<29;i++) {
    const mound = new T.Mesh(new T.CylinderGeometry(2+i%4,6+i%4,1,7),material([0x885349,0xaa6a4c,0xb57551][i%3]));
    mound.scale.y=3+9*(1+Math.cos(i*17.6));
    mound.position.set((i-14)*5,0,side*(26+8*Math.sin(i)));
    scene.add(mound);
  }
}
for (let x=-34;x<35;x+=2) {
  const h = -Math.max(0,Math.min(8,15-Math.abs(x)))/10;
  for (const z of [-1.75,1.75]) {
    const m = box(scene,chalk,1,0.018,0.095,x,h+0.018,z);
    if (Math.abs(x)>7 && Math.abs(x)<15) m.rotation.z = Math.sign(x)*0.09967;
  }
}
// Use the uploaded surface itself. The side cut removes the near wall and
// exposes the load-bearing deck as a section through the crown.
const mesh = tunnel(false);
function surface(section:boolean) {
  const xyz:number[]=[], rgb:number[]=[];
  for (let i=0;i<mesh.indices.length;i+=3) {
    const p = [0,1,2].map(j=>new T.Vector3().fromArray(mesh.positions,3*mesh.indices[i+j]));
    const n = p[1].clone().sub(p[0]).cross(p[2].clone().sub(p[0])).normalize();
    const road = p.every(v=>v.y<=0);
    if (section && !road && n.y<0.9 && p.some(v=>v.z>0)) continue;
    const colour = new T.Color(road ? 0x926f59 : n.y>0.9 ? 0xd99059 : n.y<0 || Math.abs(n.z)>0.2 ? 0x814331 : 0xc56b41);
    for (const v of p) {
      const shade = road ? 0.96+0.04*Math.sin(17*v.x+13*v.z) : 0.67+0.08*v.y;
      if (section && !road && n.y>0.9) v.z=Math.min(0,v.z);
      xyz.push(...v.toArray()); rgb.push(...colour.clone().multiplyScalar(shade).toArray());
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
  geo.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
  geo.computeVertexNormals();
  const m = new T.Mesh(geo,new T.MeshStandardMaterial({vertexColors:true,side:T.DoubleSide,flatShading:true}));
  scene.add(m);
  return m;
}
const full = surface(false), cut = surface(true);
const section = new T.Group();
scene.add(section);
for (let i=0;i<6;i++) box(section,material([0x9e4c34,0xc57141,0xe99b60][i%3]),10,1.9/6,0.045,0,3.1+(i+0.5)*1.9/6,0);
const wire = new T.LineSegments(new T.WireframeGeometry(cut.geometry),new T.LineBasicMaterial({color:0xffdeb0,transparent:true,opacity:0.27}));
section.add(wire);

const black=material(0x182332), glass=material(0x164454), white=material(0xfaf3d8);
const rigs = [0xff8a11,0x08c5df].map(color=>{
  const body = new T.Group(), paint = material(color);
  paint.emissive.setHex(color); paint.emissiveIntensity=0.19;
  scene.add(body);
  box(body,black,2.22,0.23,1.32,0,0.09,0);
  box(body,paint,2.35,0.39,1.36,0,0.33,0);
  box(body,glass,1.36,0.46,1.17,0.18,0.74,0);
  box(body,paint,1.53,0.10,1.28,0.18,1,0);
  for (const s of [-1,1]) {
    box(body,paint,0.09,0.5,1.22,0.18+s*0.64,0.75,0);
    box(body,white,0.06,0.15,0.26,1.18,0.34,s*0.42);
    box(body,white,0.6,0.15,0.03,-0.28,0.35,s*0.69);
    box(body,black,0.09,0.51,1.18,0.12,0.75,0);
  }
  const wheels = stock.wheels.map(w=>{
    const wheel = new T.Group();
    scene.add(wheel);
    for (const [radius,depth,mat] of [[0.45,0.29,black],[0.265,0.31,white],[0.165,0.32,paint]] as const) {
      const tire = new T.Mesh(new T.CylinderGeometry(radius,radius,depth,20),mat);
      tire.rotation.x=Math.PI/2;
      wheel.add(tire);
    }
    box(wheel,black,0.09,0.285,0.34,0,0,0);
    return {wheel,w};
  });
  const shadow = new T.Mesh(new T.CircleGeometry(1,32),new T.MeshBasicMaterial({color:0x241630,transparent:true,opacity:0.43}));
  shadow.rotation.x=-Math.PI/2;
  shadow.scale.set(1.6,1.22,1); scene.add(shadow);
  return {body,wheels,shadow};
});
let run: ReturnType<typeof drive>, mode = '', tick=0, carry=0;
function render() {
  const p = run.world.positions();
  const [x,y] = centre(p);
  rigs.forEach(({body,wheels,shadow},i)=>{
    const [cx,cy,cz]=centre(p,i);
    const at=(k:number)=>new T.Vector3().fromArray(p,3*(i*count+k));
    body.position.set(cx,cy,cz);
    body.rotation.z=Math.atan2(at(0).y-at(1).y,at(0).x-at(1).x);
    for (const {wheel,w} of wheels) {
      const hub = at(w.hinge[3]).lerp(at(w.hinge[4]),0.5);
      wheel.position.copy(hub);
      const rim = at(w.nodes[0]).sub(hub);
      wheel.rotation.z=Math.atan2(rim.y,rim.x);
    }
    shadow.position.set(cx,cy-0.425,cz);
    shadow.rotation.y=-body.rotation.z;
    el(i?'upper':'lower').textContent=cy.toFixed(2)+' m';
  });
  if (mode==='cut') {
    camera.position.set(x*0.28,5.65,15.8);
    camera.lookAt(x*0.28,2.59,0);
  } else if (mode==='planet') {
    camera.position.set(x-5.6,y+1.64,1.79);
    camera.lookAt(x+2,y+0.34,0);
  } else {
    camera.position.set(x-6.8,5.4,8.6);
    camera.lookAt(x+2,y+1,0);
  }
  el('time').textContent = '60 Hz   /   '+ (tick/60).toFixed(2)+' s   /   '+(x>0?'+':'')+x.toFixed(1)+' m';
  renderer.render(scene,camera);
}
function select(id:string) {
  run?.world.free();
  mode=id; tick=0; carry=0;
  run=drive(core,id==='planet',tunnel(id==='planet'));
  const start=id==='flat'?130:id==='cut'?260:195;
  while (tick<start) run.step(tick++);
  section.visible=cut.visible=id==='cut'; full.visible=!cut.visible;
  for (const key of ['flat','cut','planet']) el(key).setAttribute('aria-pressed',String(key===id));
  el('title').textContent=id==='planet'?'Planetary ground':id==='cut'?'One tunnel, two rovers':'Flat map';
  el('mode').textContent=id==='planet'?'6,371 km radius  /  Local chase camera':id==='cut'?'Section through the rock  /  Half speed':'Ordinary ground meets the ramp';
  render();
}
function advance(ms:number) {
  carry+=ms*0.06*(mode==='cut'?0.5:1);
  const end = mode==='flat'?294:mode==='cut'?427:535;
  while (carry>=1 && tick<end) {run.step(tick++); carry--;}
  render();
}
function size() {
  renderer.setSize(innerWidth,innerHeight,false);
  camera.aspect=innerWidth/innerHeight; camera.updateProjectionMatrix();
}
size(); select('flat');
window.addEventListener('resize',size);
for (const k of ['flat','cut','planet']) el(k).onclick=()=>select(k);
Object.assign(window,{stepTerrain:advance,selectTerrain:select});
if (!location.search.includes('stepped')) {
  let last=performance.now();
  renderer.setAnimationLoop(now=>{advance(Math.max(0,Math.min(now-last,100))); last=now;});
}
document.documentElement.dataset.ready='1';
