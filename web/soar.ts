import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const $ = (id:string) => document.getElementById(id)!;
const input = (id:string) => $(id) as HTMLInputElement;
const V = T.Vector3;
const stride=44;
const signed=(v:number)=>Math.abs(v)<.05?'0.0':(v>0?'+':'')+v.toFixed(1);
type Engine = WebAssembly.Exports & {
  memory:WebAssembly.Memory;
  fly(rise:number,offset:number,pilot:boolean):number;
  circle(rise:number):number;
  ridge(wind:number,east:boolean,flat:boolean):number;
  ridge_frames():number;
  ridge_height(x:number):number;
  frames(circling:boolean):number;
  extent(circling:boolean):number;
  rows():number;
  sample:(...args:number[])=>number;
};

function aircraft() {
  const plane=new T.Group();
  const white=0xf9fcff, orange=0xff5727, ink=0x153550;
  function part(shape:T.BufferGeometry,colour:number,x:number,y:number,z:number) {
    const mesh=new T.Mesh(shape,new T.MeshStandardMaterial({color:colour,roughness:.48,side:T.DoubleSide}));
    mesh.position.set(x,y,z);
    plane.add(mesh);
    return mesh;
  }
  // Tapered wing panels with a rounded nose and a thin trailing edge.
  function panel(x0:number,x1:number,width:number,tip:number,z:number,colour:number) {
    const points=[], triangles=[];
    const profile=[[-.72,0],[-.2,.055],[.14,.062],[.28,.018],[.25,-.02],[-.1,-.035]];
    const n=profile.length;
    for (const [x,c] of [[x0,width],[x1,tip]]) for(const [a,h] of profile)
      points.push(x,h*c,a*c);
    for(let i=0;i<n;i++) {
      const j=(i+1)%n;
      triangles.push(i,j,n+i,n+i,j,n+j);
    }
    for(let i=1;i<n-1;i++) triangles.push(0,i+1,i,n,n+i,n+i+1);
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(points,3));
    g.setIndex(triangles);
    g.computeVertexNormals();
    part(g,colour,0,0,z).rotation.x=z===0?-.047:.035;
  }
  for (const s of [-1,1]) {
    panel(0,6.85*s,1.36,.74,0,white);
    panel(6.85*s,7*s,.74,.72,0,ink);
    panel(7*s,8*s,.72,.58,0,orange);
    panel(0,1.5*s,.8,.4,-4.5,white);
    part(new T.BoxGeometry(.055,.36,.46),orange,s*8,.14,-.13).rotation.z=-s*.32;
    part(new T.BoxGeometry(3.4,.018,.025),ink,5.15*s,.033,-.5).rotation.y=-s*.071;
  }
  const sphere=new T.SphereGeometry(1,24,14);
  part(sphere,white,0,-.13,.38).scale.set(.39,.44,2.12);
  part(sphere,ink,0,.18,1.02).scale.set(.337,.36,1.06);
  part(sphere,0x518ba4,0,.24,1.05).scale.set(.30,.32,.94);
  part(new T.CylinderGeometry(.32,.084,4.5,16),white,0,-.08,-2.2).rotation.x=Math.PI/2;
  const fin=new T.Shape();
  fin.moveTo(-.5,0); fin.lineTo(.62,0); fin.lineTo(-.21,1.26); fin.lineTo(-.60,1.26);
  part(new T.ExtrudeGeometry(fin,{depth:.08,bevelEnabled:false}),white,.04,0,-4.5).rotation.y=-Math.PI/2;
  part(new T.BoxGeometry(.11,.22,.44),orange,0,1.2,-4.9);
  return plane;
}

function valley(scene:T.Scene,engine:Engine) {
  const sky=0xc6e4f5;
  scene.background=new T.Color(sky);
  scene.fog=new T.Fog(sky,145,680);
  const sun=new T.DirectionalLight(0xffedd6,2.2);
  sun.position.set(-3,5,2);
  scene.add(sun,new T.HemisphereLight(0xd7efff,0xa6cacc,1.65));
  const land=new T.PlaneGeometry(1500,1500,160,160).rotateX(-Math.PI/2);
  const p=land.attributes.position, colours=[];
  const trees=new T.InstancedMesh(new T.ConeGeometry(1,1,5),new T.MeshStandardMaterial({color:0x184943}),4000);
  trees.count=0;
  const obj=new T.Object3D();
  for(let i=0;i<p.count;i++){
    const x=p.getX(i), z=p.getZ(i);
    const d=Math.hypot(x,z*.49)+13*Math.cos(z*.042)+9*Math.sin(x*.09);
    const h=Math.min(1,Math.max(0,(d-135)/220))*
      (145+36*Math.cos(z*.058+x*.035)+28*Math.sin(x*.069)+15*Math.sin(x*.15+z*.19))-4;
    p.setY(i,h);
    const c=new T.Color(h<4?0xd5c097:h<37?0x579060:h<92?0x30665b:h<140?0x536879:0xd8ecf4);
    colours.push(c.r,c.g,c.b);
    if(h>6 && h<63 && trees.count<4000){
      obj.position.set(x,h+1,z);
      obj.scale.set(2,7+3*Math.sin(i),2);
      obj.updateMatrix();
      trees.setMatrixAt(trees.count++,obj.matrix);
    }
  }
  land.setAttribute('color',new T.Float32BufferAttribute(colours,3));
  const hills=new T.Group();
  hills.add(trees,new T.Mesh(land,new T.MeshStandardMaterial({vertexColors:true,flatShading:true})));
  // Widen the lake for the ridge. Read the same height profile as the flow.
  const ground=new T.PlaneGeometry(400,1100,100,60).rotateX(-Math.PI/2);
  const vertices=ground.attributes.position, shades=[];
  for(let i=0;i<vertices.count;i++){
    const h=engine.ridge_height(vertices.getX(i));
    vertices.setY(i,h);
    const c=new T.Color(h<5?0xd5c097:h<35?0x679858:h<80?0x387159:0x596c73);
    c.multiplyScalar(1+.055*Math.sin(i*12.7));
    shades.push(c.r,c.g,c.b);
  }
  ground.setAttribute('color',new T.Float32BufferAttribute(shades,3));
  const slope=new T.Mesh(ground,new T.MeshStandardMaterial({vertexColors:true,flatShading:true}));
  scene.add(hills,slope);
  const lake=new T.PlaneGeometry(1500,1500,170,170).rotateX(-Math.PI/2);
  const waves=lake.attributes.position;
  for(let i=0;i<waves.count;i++) waves.setY(i,.32*Math.cos(i*1.223)+.15*Math.sin(i*2.1));
  scene.add(new T.Mesh(lake,new T.MeshStandardMaterial({color:0x167994,flatShading:true,roughness:.47})));
  const ring=new T.Mesh(new T.RingGeometry(29.6,30,96),new T.MeshBasicMaterial({color:0xffc374,side:T.DoubleSide}));
  ring.rotation.x=-Math.PI/2;
  ring.position.y=.6;
  scene.add(ring);
  return {ring,hills,slope};
}

// Draw a sparse slice of the very same column. No rendered sample feeds a step.
function currents(scene:T.Scene,engine:Engine) {
  const arrow=new T.LatheGeometry([[0,0],[.05,0],[.05,.65],[.17,.65],[0,1]].map(([x,y])=>new T.Vector2(x,y)),8);
  const mesh=new T.InstancedMesh(arrow,new T.MeshBasicMaterial({transparent:true,opacity:.75,side:T.DoubleSide}),405);
  const obj=new T.Object3D();
  scene.add(mesh);
  const up=new V(0,1,0), direction=new V();
  return (rise:number,circling:boolean,wind:number)=>{
    mesh.visible=rise>0 || wind!==0;
    if(!mesh.visible) return;
    const a=new Float64Array(engine.memory.buffer,engine.rows(),405*11);
    let n=0;
    const scale=engine.extent(circling)/60;
    if(wind){
      for(let x=-175;x<=175;x+=35) for(let z=-125;z<=150;z+=55)
        for(const h of [18,56,94]) a.set([x,engine.ridge_height(x)+h,z],11*n++);
    } else for (let z=-50;z<=50;z+=10) for(let x=-50;x<=50;x+=10) {
      if(Math.hypot(x,z)>=57 || Math.abs(x)<10) continue;
      for(const y of circling?[40,80,120,150]:[35,52,70]) a.set([x*scale,y,z*scale],11*n++);
    }
    engine.sample(n,0,0,0,wind,0,rise,0,0,0,Number(circling),Number(wind!==0));
    mesh.count=0;
    for(let i=0;i<n;i++) {
      const k=i*11,v=a[k+4];
      if(Math.abs(v)<.17) continue;
      obj.position.fromArray(a,k);
      direction.fromArray(a,k+3);
      obj.scale.setScalar((1.4+direction.length()*.88)*(wind?1.8:Math.sqrt(scale)));
      obj.quaternion.setFromUnitVectors(up,direction.normalize());
      obj.updateMatrix();
      mesh.setMatrixAt(mesh.count,obj.matrix);
      mesh.setColorAt(mesh.count++,new T.Color(v>0?0xff922e:0x48c9ff));
    }
    mesh.instanceMatrix.needsUpdate=true;
    if(mesh.instanceColor) mesh.instanceColor.needsUpdate=true;
    mesh.computeBoundingSphere();
  };
}

function graph(id:string) {
  const canvas=$(id) as HTMLCanvasElement;
  const w=canvas.clientWidth,h=canvas.clientHeight;
  if(canvas.width!==2*w || canvas.height!==2*h) { canvas.width=w*2;canvas.height=h*2; }
  const c=canvas.getContext('2d')!;
  c.setTransform(2,0,0,2,0,0);
  c.clearRect(0,0,w,h);
  c.font='12px system-ui';
  return {w,h,c};
}

async function start(){
  const wasm=await (await fetch('./wind.wasm')).arrayBuffer();
  const e=(await WebAssembly.instantiate(wasm)).instance.exports as Engine;
  const canvas=$('world') as HTMLCanvasElement;
  const renderer=new T.WebGPURenderer({canvas,antialias:true,forceWebGL:true});
  await renderer.init();
  renderer.setPixelRatio(Math.min(1.5,devicePixelRatio));
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(44,1,.12,1200);
  const {ring,hills,slope}=valley(scene,e), arrows=currents(scene,e), plane=aircraft();
  const trail=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({color:0x95ffdc}));
  scene.add(plane,trail);
  const controls=new OrbitControls(camera,canvas);
  controls.enablePan=false;
  controls.minDistance=9;
  controls.maxDistance=450;
  controls.maxPolarAngle=1.58;
  const cam=$('cam') as HTMLSelectElement;
  const rate=$('rate') as HTMLSelectElement;
  const timeline=input('time'), play=$('play') as HTMLButtonElement;
  let circling=true, frames=0, heading=0;
  let ridge=false, east=false, sign=1;
  const wind=()=>sign*input('wind').valueAsNumber;
  let gates:number[]=[];
  let offset=6, tick=0, running=true, dirty=true, last=0, elapsed=0;
  let flight:Float64Array, reference:Float64Array, bottom=0, top=0;
  const run=(rise:number,flat=false)=>{
    const ptr=ridge?e.ridge(wind(),east,flat):circling?e.circle(rise):e.fly(rise,offset,input('pilot').checked);
    if(!ptr) throw Error('Invalid flight settings');
    return new Float64Array(e.memory.buffer,ptr,frames*stride).slice();
  };
  function displayAir(){
    const visible=input('air').checked;
    const rise=visible && !ridge?input('rise').valueAsNumber:0;
    ring.visible=rise>0;
    ring.scale.setScalar(e.extent(circling)/60);
    arrows(rise,circling,visible && ridge?wind():0);
    dirty=true;
  }
  function launch(){
    const rise=input('rise').valueAsNumber;
    frames=ridge?e.ridge_frames():e.frames(circling);
    timeline.max=String(frames-1);
    if(!circling || !reference || reference.length!==frames*stride) reference=run(0,true);
    flight=(ridge?wind():rise)?run(rise):reference;
    gates=[];
    if(circling || ridge){
      // Count returns to the same half-line in the measured track.
      const path=[];
      for(let i=0;i<frames;i++){
        const k=i*stride;
        if(circling && i>0 && flight[k+2]>0 && flight[k-stride]>0 && flight[k]<=0) gates.push(i);
        if(i%6===0 || i===frames-1) path.push(new V().fromArray(flight,k));
      }
      trail.geometry.dispose();
      const curve=new T.CatmullRomCurve3(path);
      // TubeGeometry normally samples by distance. Use recorded time so
      // the end of the trail follows the aircraft as its speed changes.
      curve.getPointAt=curve.getPoint;
      trail.geometry=new T.TubeGeometry(curve,path.length-1,ridge ? .72 : .36,6,false);
    }
    const heights=[];
    for(let i=1;i<flight.length;i+=stride) heights.push(reference[i],flight[i]);
    top=Math.ceil(Math.max(...heights))+1;
    bottom=Math.floor(Math.min(...heights))-1;
    $('centre').setAttribute('aria-pressed',String(offset===0));
    $('edge').setAttribute('aria-pressed',String(offset!==0));
    $('strength').textContent=rise+' m/s';
    $('west').setAttribute('aria-pressed',String(!east));
    $('east').setAttribute('aria-pressed',String(east));
    $('direction').textContent=Math.abs(wind())+' m/s'+(wind()>0?' east':wind()<0?' west':'');
    displayAir();
  }
  const up=new V(0,1,0);
  function yaw(){
    return circling?Math.atan2(flight[tick*stride+7],flight[tick*stride+9]):0;
  }
  function viewpoint(){
    const wide=cam.selectedIndex===2;
    heading=yaw();
    if(wide) controls.target.set(0,ridge?90:circling?82:50,circling?-27:0);
    else controls.target.fromArray(flight,tick*stride);
    const view=[new V(8,6,-21),new V(31,5,-8),ridge?new V(0,99,-349):circling?new V(250,147,-60):new V(156,124,-30)][cam.selectedIndex];
    if(!wide) view.applyAxisAngle(up,heading);
    camera.position.copy(controls.target).add(view);
    controls.update();
    dirty=true;
  }
  function charts(k:number) {
    const {c,w,h}=graph('plot');
    const x=(i:number)=>38+(w-46)*i/(frames-1);
    const y=(v:number)=>6+(h-14)*(top-v)/(top-bottom);
    const initial=Math.round(flight[1]);
    for(const v of [top,initial,bottom]){
      if(v===initial && Math.min(y(v)-y(top),y(bottom)-y(v))<14) continue;
      c.fillStyle='#a9bdca'; c.fillText(v+' m',0,y(v)+4);
      c.strokeStyle='#304755';c.beginPath();c.moveTo(38,y(v));c.lineTo(w,y(v));c.stroke();
    }
    for (const run of reference===flight?[flight]:[reference,flight]) {
      c.strokeStyle=run===flight?'#78f1ce':'#a6b9cc';c.lineWidth=2;
      c.setLineDash(run===flight?[]:[5,5]);c.beginPath();
      for(let i=0;i<frames;i++) c.lineTo(x(i),y(run[stride*i+1]));
      c.stroke();
    }
    c.setLineDash([]);
    for(const gate of gates){
      c.fillStyle='#ffb55e';c.beginPath();c.arc(x(gate),y(flight[gate*stride+1]),3,0,Math.PI*2);c.fill();
    }
    c.strokeStyle='white';c.lineWidth=1;c.beginPath();c.moveTo(x(tick),0);c.lineTo(x(tick),h);c.stroke();
    c.fillStyle='#78f1ce';c.beginPath();c.arc(x(tick),y(flight[k+1]),4,0,Math.PI*2);c.fill();
    const bars=graph('sections'), b=bars.c;
    const half=(i:number)=>flight.subarray(k+28+i,k+36+i).reduce((sum,n)=>sum+n,0);
    $('left').textContent=Math.round(half(8))+' N';
    $('right').textContent=Math.round(half(0))+' N';
    const zero=ridge?46:76;
    b.fillStyle='#324e60'; b.fillRect(0,zero,bars.w,1);
    b.fillRect(bars.w/2,5,1,84);
    b.fillStyle='#abc7d5'; b.fillText('m/s',bars.w/2-11,106);
    for(let i=0;i<16;i++) {
      const v=flight[k+27-i];
      b.fillStyle=v>0?'#ffab52':v<0?'#48c9ff':'#97b8c8';
      b.fillRect(i*bars.w/16+2,zero,bars.w/16-4,-v*7);
      if(i===0 || i===15) b.fillText(signed(v),i===0?0:bars.w-30,106);
    }
  }
  function draw(){
    const k=tick*stride;
    plane.position.fromArray(flight,k);
    plane.quaternion.fromArray(flight,k+3);
    trail.visible=circling || (ridge && cam.selectedIndex===2);
    if(trail.visible) trail.geometry.setDrawRange(0,Math.floor(tick/6)*6*6);
    if(cam.selectedIndex!==2){
      const next=yaw();
      camera.position.sub(controls.target).applyAxisAngle(up,next-heading).add(plane.position);
      heading=next;
      controls.target.copy(plane.position);
      controls.update();
    }
    const air=flight[k+19], climb=flight[k+8];
    const turns=Math.max(0,gates.filter(i=>i<=tick).length-1);
    $('phase').textContent=ridge?(!wind()?'Calm glide':air>0?'Windward · Lift':'Leeward · Sink'):
      circling && tick>=gates[0]?((turns>=2?'2 turns':'Turn '+(turns+1))+' · '+(climb>0?'Climbing':'Descending')):
      !input('rise').valueAsNumber?'Calm glide':air>.05?'Rising air':air<-.05?'Sinking air':flight[k+2]<0?'Approach':'Clear of thermal';
    $('laps').textContent=String(turns);
    const q=plane.quaternion;
    $('bank').textContent=Math.round(Math.atan2(2*(q.x*q.y+q.w*q.z),1-2*(q.x*q.x+q.z*q.z))*180/Math.PI)+'°';
    $('gain').textContent=signed(flight[k+1]-flight[1])+' m';
    $('alt').textContent=flight[k+1].toFixed(1)+' m';
    $('climb').textContent=signed(climb)+' m/s';
    $('climb').style.color=climb>=0?'var(--mint)':'#8fd6ff';
    $('speed').textContent=flight[k+10].toFixed(1)+' m/s';
    $('delta').textContent=signed(flight[k+1]-reference[k+1])+(ridge?' m vs flat':' m vs calm');
    timeline.valueAsNumber=tick;
    $('clock').textContent=(tick/60).toFixed(1)+' / '+frames/60+' s';
    charts(k);
    renderer.render(scene,camera);
  }
  function pause(on:boolean){
    running=!on;
    play.textContent=on?'Play':'Pause';
    last=performance.now();
  }
  play.onclick=()=>pause(running);
  $('restart').onclick=()=>{tick=0;elapsed=0;pause(false);dirty=true;};
  timeline.oninput=()=>{tick=timeline.valueAsNumber;pause(true);dirty=true;};
  $('centre').onclick=()=>{offset=0; launch();};
  $('edge').onclick=()=>{offset=6; launch();};
  $('west').onclick=()=>{east=false; launch();};
  $('east').onclick=()=>{east=true; launch();};
  $('reverse').onclick=()=>{sign=-sign; launch();};
  input('wind').onchange=launch;
  input('rise').oninput=()=>{ $('strength').textContent=input('rise').value+' m/s'; };
  input('pilot').onchange=input('rise').onchange=launch;
  input('air').onchange=displayAir;
  cam.onchange=viewpoint;
  controls.addEventListener('change',()=>{ dirty=true; });
  new ResizeObserver(()=>{
    camera.aspect=canvas.clientWidth/canvas.clientHeight;
    camera.zoom=Math.min(1,camera.aspect*.87);
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
    dirty=true;
  }).observe(canvas);
  function route(id:string){
    circling=id==='circle';
    ridge=id==='ridge';
    for(const key of ['circle','pass','ridge']) $(key).setAttribute('aria-pressed',String(key===id));
    $('turns').hidden=$('turnTip').hidden=!circling;
    $('crossing').hidden=$('passTip').hidden=id!=='pass';
    $('net').hidden=id==='pass';
    $('slopes').hidden=$('ridgeTip').hidden=!ridge;
    $('thermal').hidden=ridge;
    $('baseline').textContent=ridge?'Flat ground':circling?'Calm turn':'Calm glide';
    document.querySelector('h1')!.textContent=ridge?'Ridge soaring':'Thermal soaring';
    slope.visible=ridge;
    if(scene.fog instanceof T.Fog) scene.fog.near=ridge?350:145;
    hills.scale.set(ridge?2.3:1,1,ridge?2:1);
    tick=elapsed=0;
    launch();
    viewpoint();
    pause(false);
  }
  for(const id of ['circle','pass','ridge']) $(id).onclick=()=>route(id);
  route('circle');
  function animate(now:number){
    if(running && last){
      elapsed+=Math.min(250,now-last)*.06*Number(rate.value);
      const steps=Math.floor(elapsed);
      if(steps>0){elapsed-=steps; tick=(tick+steps)%frames;dirty=true;}
    }
    last=now;
    if(dirty){
      draw();dirty=false;
      $('status').hidden=true;play.disabled=false;
      document.documentElement.dataset.ready='1';
    }
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
}
start().catch(error=>{ $('status').textContent=String(error); });
