import * as T from 'three/webgpu';
import { Core } from '../src/core.ts';
import { WashStand, type WashMode, type Vector, panelSize, panels, barrier, shieldSize } from '../src/wash.ts';

const el=(id:string)=>document.getElementById(id)!;
const input=(id:string)=>el(id) as HTMLInputElement;
const play=el('play') as HTMLButtonElement;
const V=T.Vector3;

async function start() {
  const core=await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  const canvas=el('deck') as HTMLCanvasElement;
  const renderer=new T.WebGPURenderer({canvas,antialias:true,forceWebGL:true});
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
  const scene=new T.Scene(), camera=new T.OrthographicCamera(-9,9,6,-6,.1,120);
  scene.background=new T.Color(0x203747);
  const sun=new T.DirectionalLight(0xffedcc,2.6);
  sun.position.set(-3,9,5);
  scene.add(sun,new T.HemisphereLight(0xe4f4ff,0x92a4aa,1.8));
  function resize() {
    const w=canvas.clientWidth, h=canvas.clientHeight;
    renderer.setSize(w,h,false);
    const width=Math.max(14.6,10*w/h), height=width*h/w;
    Object.assign(camera,{left:-width/2,right:width/2,top:height/2,bottom:-height/2});
    camera.position.set(-15,12,8);
    camera.lookAt(.6,1.25,2.4);
    camera.updateProjectionMatrix();
  }
  addEventListener('resize',resize);
  resize();
  function box(parent:T.Object3D,size:Vector,xyz:Vector,color:number) {
    const m=new T.Mesh(new T.BoxGeometry(...size),new T.MeshStandardMaterial({color}));
    m.position.set(...xyz);
    parent.add(m);
    return m;
  }
  function group() {const g=new T.Group(); scene.add(g); return g}
  const navy=0x162939, steel=0x7895a6, amber=0xffa931;
  box(scene,[50,.2,50],[0,-.106,0],0x304858);
  scene.add(new T.GridHelper(44,44,0x547586,0x456172));
  for (const x of [-3.5,3.5]) {
    box(scene,[.045,.01,18],[x,.01,2],steel);
    for (let z=-6;z<11;z++) box(scene,[z%5?.19:.44,.01,.048],[x,.015,z],0xbdced3);
  }
  const wall=group();
  box(wall,shieldSize,barrier,navy);
  for (let i=0;i<9;i++) box(wall,[1.94,.105,.14],[-1,.15+i*.21,0],0x547280);
  box(wall,[2,.055,.15],[-1,1.98,0],0xe8f4ed);
  const colours=[0x24d1bc,amber,0xa59afd];
  const bodies=panels.map((x,id)=>{
    const g=group();
    box(g,panelSize,[0,0,0],colours[id]);
    for (const s of [-1,1]) box(g,[.075,.95,.375],[s*.32,0,0],navy);
    box(g,[.35,.08,.375],[0,.05,0],0xffffff);
    box(scene,[1,.015,.48],[x,.015,1.45],colours[id]);
    return g;
  });

  // The fixture stays on the stand. All panel poses come from the solver.
  const unit=group(), blades=new T.Group(), nozzle=new T.Group();
  unit.add(blades,nozzle);
  const mast=box(scene,[.16,1,.16],[0,0,0],navy);
  const base=box(scene,[1.2,.12,1.1],[0,.06,0],steel);
  for (let i=0;i<4;i++) {
    const blade=new T.Group();
    blade.rotation.z=i*Math.PI/2;
    blades.add(blade);
    box(blade,[1.44,.16,.06],[.8,0,0],0xf4f3dc);
    box(blade,[.19,.165,.07],[1.37,0,0],amber);
  }
  function cylinder(parent:T.Object3D,r1:number,r2:number,length:number,z:number,color:number) {
    const part=new T.Mesh(new T.CylinderGeometry(r1,r2,length,32),new T.MeshStandardMaterial({color}));
    part.rotation.x=Math.PI/2;
    part.position.z=z;
    parent.add(part);
  }
  cylinder(unit,.25,.33,.72,-.34,steel);
  cylinder(unit,.32,.32,.13,-.52,amber);
  cylinder(blades,.13,.24,.24,.08,navy);
  cylinder(nozzle,.48,.21,.57,-.2,navy);
  cylinder(nozzle,.43,.43,.06,.1,amber);
  const exhaust=new T.Mesh(new T.ConeGeometry(.36,1.8,24),new T.MeshBasicMaterial({color:0xffb251,transparent:true,opacity:.8}));
  nozzle.add(exhaust);
  exhaust.rotation.x=Math.PI/2;

  const arrows=Array.from({length:96},()=>{
    const a=new T.ArrowHelper(new V(0,0,1),new V(),1,0x9beeff);
    scene.add(a);
    return a;
  });
  let h:WashStand, running=false, debt=0, last=0, spin=0;
  function controls() {
    const s=h.source;
    s.power=input('power').valueAsNumber/100;
    s.aim=input('aim').valueAsNumber;
    s.vacuum=input('vacuum').checked;
    el('axis').textContent=s.mode==='Rotor'?'Offset':'Aim';
    el('angle').textContent=s.mode==='Rotor'?(s.aim/12).toFixed(1)+' m':s.aim+'°';
    el('level').textContent=input('power').value+'%';
    el('hint').textContent=!s.power?'Power cut. The panels can coast and settle.':
      !s.thrust?'Vacuum · No surrounding air to push.':
      s.mode==='Rocket'?'Direct exhaust · The plume carries gas even in vacuum.':
      s.mode==='Rotor'?'Downwash turns outward at the ground. Move the rotor sideways.':
      s.shield?'The white-topped wall shields teal. Switch off Shield to compare.':'Both panels are exposed. Steer the propeller to one side.';
  }
  function reset(mode:WashMode) {
    h?.world.free();
    h=new WashStand(core,mode,input('shield').checked);
    wall.visible=h.source.shield;
    for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-pressed',String(b.textContent===mode));
    running=false;
    debt=spin=0;
    play.textContent='Run test';
    controls();
  }
  function draw() {
    const s=h.source, rotor=s.mode==='Rotor', rocket=s.mode==='Rocket';
    const [x,y,z]=s.origin;
    unit.position.set(x,y,z);
    unit.rotation.set(rotor?Math.PI/2:0,rotor?0:s.aim*Math.PI/180,0);
    blades.visible=!rocket;
    nozzle.visible=rocket;
    blades.rotation.z=spin;
    exhaust.visible=running && s.power>0;
    exhaust.scale.y=s.power;
    exhaust.position.z=.12+.9*s.power;
    mast.position.set(x,y/2,z-(rotor?0:.5));
    mast.scale.y=y;
    base.position.set(x,.06,mast.position.z);
    bodies.forEach((g,id)=>{
      const at=(i:number)=>new V().fromArray(h.p,id*24+i*3);
      const side=at(1).sub(at(0)).normalize(), up=at(4).sub(at(0)).normalize();
      g.position.set(...h.centre(id));
      g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(side,up,side.clone().cross(up)));
      el(['left','right','far'][id]).textContent=h.travel(id).toFixed(2)+' m';
    });
    let used=0;
    function arrow(px:number,py:number,pz:number) {
      const v=new V(...s.sample(px,py,pz)), speed=v.length();
      if (speed<1) return;
      const a=arrows[used++], length=Math.min(.95,.14+speed*.024);
      a.visible=true;
      a.position.set(px,py,pz);
      a.setDirection(v.normalize());
      a.setLength(length,length*.36,length*.22);
      a.setColor(rocket?0xffc46e:0x9ceeff);
    }
    if (input('vectors').checked && s.thrust) {
      if (rotor) {
        for (const dx of [-1,0,1]) for (const dz of [-.8,0,.8]) for (const height of [1.3,2.3,3.3]) arrow(x+dx,height,z+dz);
        for (let i=0;i<16;i++) for (const r of [1.2,2.3,3.4,4.3]) arrow(x+r*Math.sin(i*Math.PI/8),.21,z+r*Math.cos(i*Math.PI/8));
      } else {
        for (let d=1;d<9;d++) for (const dx of [-1.25,0,1.25]) for (const dy of [-.6,.45]) {
          const p=new V(dx,dy,d).applyQuaternion(unit.quaternion).add(unit.position);
          arrow(p.x,p.y,p.z);
        }
      }
    }
    for (;used<arrows.length;used++) arrows[used].visible=false;
    el('sleep').textContent=h.sleeping+' / 3';
    el('load').textContent=Math.round(h.delivered)+' N';
    renderer.render(scene,camera);
  }
  for (const b of document.querySelectorAll('nav button')) b.addEventListener('click',()=>{
    input('aim').value='0';
    reset(b.textContent as WashMode);
  });
  for (const id of ['power','aim','vacuum']) input(id).oninput=controls;
  input('shield').onchange=el('reset').onclick=()=>reset(h.source.mode);
  play.onclick=()=>{
    if (h.tick>=360) reset(h.source.mode);
    running=!running;
    play.textContent=running?'Pause':'Resume';
  };
  function frame(now:number) {
    if (running) {
      debt+=Math.min((now-last)*.06,6);
      while (debt>=1 && h.tick<360) {
        h.step();
        spin+=h.source.power*.23;
        debt--;
      }
      if (h.tick===360) {running=false;play.textContent='Replay'}
    }
    last=now;
    draw();
    requestAnimationFrame(frame);
  }
  reset('Propeller');
  play.disabled=false;
  requestAnimationFrame(frame);
}
start().catch(e=>{el('hint').textContent=e.message;console.error(e)});
