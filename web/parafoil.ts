import * as T from 'three/webgpu';
import { Core, EVENT_BREAK, EVENT_FREEZE } from '../src/core.ts';
import { World } from '../src/world.ts';
import { assistedTurn, column, deflection, footHeight, moveBrakes, parafoil, steer, trimSteps } from '../src/parafoil-scene.ts';
import { landscape, target } from './parafoil-land.ts';

const $ = (id:string) => document.getElementById(id)!;
const control = (id:string) => $(id) as HTMLInputElement;
const V = T.Vector3;
const up = new V(0,1,0);
const play = $('play') as HTMLButtonElement;

// The ten canopy nodes are the corners of four adjacent panels. Render a
// ribbed skin between them. The thickness and the pilot are visual only.
function rig(scene:T.Scene) {
  const cells = 20, sides = 16, rings = 5;
  const geo = new T.BufferGeometry();
  const verts = new T.BufferAttribute(new Float32Array(cells*rings*sides*3),3);
  const faces:number[] = [], colours:number[] = [];
  const points = Array.from({length:11},()=>new V());
  for(let i=0;i<cells;i++) {
    const edge = Math.min(i,cells-1-i);
    for(let j=0;j<rings;j++) for(let k=0;k<sides;k++) {
      const v=(i*rings+j)*sides+k, next=k===sides-1?v-sides+1:v+1;
      if(j+1<rings) faces.push(v,next,v+sides,next,next+sides,v+sides);
      const c = new T.Color(edge<2 || edge===5 ? 0x103457 : edge===2 || edge===4 ? 0xfff4dc : 0xff5216);
      colours.push(...c.multiplyScalar(j===0||j===rings-1 ? .68 : 1).toArray());
    }
  }
  geo.setAttribute('position',verts);
  geo.setAttribute('color',new T.Float32BufferAttribute(colours,3));
  geo.setIndex(faces);
  const wing = new T.Mesh(geo,new T.MeshStandardMaterial({vertexColors:true,side:T.DoubleSide}));
  const cables = new T.BufferGeometry();
  const ends = new T.BufferAttribute(new Float32Array(60),3);
  cables.setAttribute('position',ends);
  const lines = new T.LineSegments(cables,new T.LineBasicMaterial({color:0x12304b}));
  wing.frustumCulled = lines.frustumCulled = false;
  const pilot = new T.Group();
  const part = (x:number,y:number,z:number,w:number,h:number,d:number,color:number,tilt=0) => {
    const m=new T.Mesh(new T.SphereGeometry(1,12,10),new T.MeshStandardMaterial({color}));
    m.position.set(x,y,z);
    m.scale.set(w,h,d);
    m.rotation.z=tilt;
    pilot.add(m);
  };
  part(0,0,0,.23,.47,.26,0xff6421,.22);
  part(-.18,-.05,0,.24,.52,.29,0x122542,.23);
  part(-.09,.51,0,.21,.22,.21,0xfffbde);
  part(.056,.51,0,.11,.095,.18,0x12314a);
  for(const s of [-1,1]) {
    part(.13,.23,s*.29,.08,.33,.085,0x202f49,-.5);
    part(.35,-.37,s*.12,.44,.14,.11,0x14233e,-.23);
    part(.7,-.62,s*.12,.12,.28,.11,0x203450,.11);
  }
  const shadow = new T.Mesh(new T.CircleGeometry(1,32),
    new T.MeshBasicMaterial({color:0x142334,transparent:true,opacity:.3,depthWrite:false}));
  shadow.rotation.x=-Math.PI/2;
  shadow.scale.set(1.6,4.5,1);
  scene.add(wing,lines,pilot,shadow);
  return (p:Float64Array, turn:number, brakes:number) => {
    points.forEach((v,i)=>v.fromArray(p,3*i));
    pilot.position.copy(points[0]);
    const forward=points[6].clone().sub(points[5]).normalize();
    const normal=points[9].clone().sub(points[1]).cross(forward).normalize();
    pilot.rotation.y=-Math.atan2(forward.z,forward.x);
    shadow.position.set(p[0],.035,p[2]);
    shadow.rotation.z=pilot.rotation.y;
    shadow.material.opacity=.32*Math.max(0,1-p[1]/45);
    // Show the commanded trailing edge on the skin. The centre line joins both halves.
    const left=deflection(0,turn,brakes), right=deflection(3,turn,brakes);
    const pull=(span:number)=>left+(right-left)*Math.max(0,Math.min(1,span-1.5));
    for(let i=1;i<=10;i++) {
      ends.setXYZ(2*i-2,...points[0].toArray());
      const end=points[i].clone();
      if(i%2) end.addScaledVector(normal,-pull((i-1)/2));
      ends.setXYZ(2*i-1,...end.toArray());
    }
    ends.needsUpdate=true;
    let idx=0;
    const v = new V();
    for(let i=0;i<cells;i++) {
      const section=Math.floor(i/5), a=1+section*2;
      for(let j=0;j<rings;j++) {
        const r=j/(rings-1), t=(i%5+r)/5;
        const back=points[a].clone().lerp(points[a+2],t);
        const front=points[a+1].clone().lerp(points[a+3],t);
        const drop=pull(section+t);
        for(let k=0;k<sides;k++) {
          const angle=2*Math.PI*k/sides, u=(1+Math.cos(angle))/2;
          const h=.2*Math.sin(Math.PI*u)+Math.sin(angle)*(.12+.15*u+.09*Math.sin(Math.PI*r));
          v.lerpVectors(back,front,u).addScaledVector(normal,h-drop*Math.max(0,1-3*u));
          verts.setXYZ(idx++,v.x,v.y,v.z);
        }
      }
    }
    verts.needsUpdate=true;
    geo.computeVertexNormals();
    return forward.setY(0).normalize();
  };
}

async function start() {
  const core=await Core.load(new Uint8Array(await (await fetch('./beam_core.wasm')).arrayBuffer()));
  const renderer=new T.WebGPURenderer({canvas:$('sky') as HTMLCanvasElement,antialias:true,forceWebGL:true});
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(49,1,.1,4800);
  scene.background=new T.Color(0x97d4f3);
  scene.fog=new T.FogExp2(0xc0e3ef,.00056);
  scene.add(new T.HemisphereLight(0xffffff,0xffebd4,1.75));
  const sun=new T.DirectionalLight(0xfff7e6,2.3);
  sun.position.set(-4,7,3);
  scene.add(sun);
  landscape(scene);
  const pose=rig(scene);
  const map=($('map') as HTMLCanvasElement).getContext('2d')!;
  const arrows=Array.from({length:75},()=>{
    const arrow=new T.ArrowHelper(up,new V(),1,0x22ffd9);
    scene.add(arrow);
    return arrow;
  });
  const launch = () => control('weather').value;
  const trail: T.Vector3[]=[];
  const held = new Set<string>();
  let w:World, p:Float64Array, tick=0, flying=false, ended=false, pending=0;
  let brakes=0, turn=0;
  const velocity=new V(), facing=new V();
  function release() {
    for(const id of held) $(id).classList.remove('active');
    held.clear();
  }
  function pause() {
    release();
    flying=false;
    play.textContent=ended?'Fly again':tick?'Resume':'Fly';
    $('cue').className='';
    if(!ended) $('cue').innerText=tick?'Paused · Space to resume':launch()==='landing'
      ? 'Press Fly · Hold Flare at about 7 m and keep holding'
      : 'Press Fly or steer to start · Aim for the orange target';
  }
  function resume() {
    if(ended) restart();
    flying=true;
    play.textContent='Pause';
  }
  function advance(trim=false) {
    if(!trim) {
      const input=Number(held.has('right'))-Number(held.has('left'));
      turn=control('assist').checked?assistedTurn(p,input):input;
      brakes=moveBrakes(brakes,held.has('flare') ? 1 : held.has('brake') ? .5 : 0);
      if(w.apply(steer(turn,brakes)).rejected) throw Error('Control rejected');
    }
    w.step();
    const q=w.positions();
    velocity.fromArray(q).sub(new V().fromArray(p)).multiplyScalar(60);
    p=q;
    if(!trim && ++tick%12===0) trail.push(new V().fromArray(p));
    const failure=w.events().find(e=>e.kind===EVENT_BREAK||e.kind===EVENT_FREEZE);
    if(failure||p[1]<=footHeight) {
      ended=true;
      pause();
      const miss=Math.hypot(p[0]-target[0],p[2]-target[1]);
      const speed=Math.hypot(velocity.x,velocity.z);
      $('cue').className='result';
      $('cue').innerText=failure?(failure.kind===EVENT_BREAK?'Rig broke':'Solver stopped'):
        (miss<=58?'On target':'Off target')+' · '+Math.round(miss)+' m from centre\n'+
        (-velocity.y).toFixed(1)+' m/s down · '+speed.toFixed(1)+' m/s across ground';
    }
  }
  function restart() {
    w?.free();
    w=new World(core);
    const b=parafoil(launch()==='head'?-4:0,launch()==='landing');
    if(launch()==='lift') b.setThermal(column);
    if(launch()==='gust') b.setWeather({east:0,north:-4,gust:.45,seed:173});
    if(w.apply(b).rejected) throw Error('Setup rejected');
    ended=false;
    tick=pending=brakes=turn=0;
    trail.length=0;
    facing.set(0,0,0);
    pause();
    p=w.positions();
    // Fly the release swing once from rest, before handing over a trimmed wing.
    for(let i=0;i<trimSteps&&!ended;i++) advance(true);
    trail.push(new V().fromArray(p));
    draw();
  }
  function chart(at:T.Vector3, forward:T.Vector3) {
    map.clearRect(0,0,380,380);
    map.save();
    map.translate(190,190);
    map.strokeStyle='#ffffff27';
    map.lineWidth=2;
    for(const r of [60,120,178]) {
      map.beginPath(); map.arc(0,0,r,0,Math.PI*2); map.stroke();
    }
    map.fillStyle='white'; map.font='bold 24px system-ui'; map.fillText('N',-10,-150);
    const scale=Math.min(.46,155/(at.distanceTo(new V(target[0],at.y,target[1]))+60));
    function spot(x:number,z:number,r:number,colour:string) {
      map.fillStyle=colour;
      map.beginPath();map.arc((x-at.x)*scale,(z-at.z)*scale,r*scale,0,Math.PI*2);map.fill();
    }
    if(launch()==='lift') spot(column.base[0],column.base[2],column.radius/2,'#5cffe576');
    spot(target[0],target[1],58,'white');
    spot(target[0],target[1],42,'#ff622f');
    map.beginPath();
    for(const t of trail) map.lineTo((t.x-at.x)*scale,(t.z-at.z)*scale);
    map.strokeStyle='#fff'; map.lineWidth=4; map.stroke();
    map.rotate(Math.atan2(forward.x,-forward.z));
    map.beginPath();map.moveTo(0,-21);map.lineTo(13,16);map.lineTo(0,10);map.lineTo(-13,16);
    map.fillStyle='#ffde74'; map.fill();map.restore();
  }
  function draw() {
    const at=new V().fromArray(p);
    const forward=pose(p,turn,brakes);
    if(!facing.lengthSq()) facing.copy(forward);
    const centre=at.clone().addScaledVector(up,3);
    const orbit=control('camera').value;
    const distance=Math.max(16,14/camera.aspect);
    camera.position.copy(centre);
    if(orbit==='Above') camera.position.add(new V(-.1,Math.max(38,distance*2),0));
    else {
      const back=facing.clone().applyAxisAngle(up,orbit==='Orbit'?tick/240+1:orbit==='Side'?Math.PI/2:0);
      camera.position.addScaledVector(back,-distance).addScaledVector(up,distance*(orbit==='Side' ? .12 : .26));
    }
    camera.lookAt(centre);
    chart(at,forward);
    const [x,y,z]=w.windAt(p[15],p[16],p[17]);
    const climb=velocity.y;
    const height=Math.max(0,at.y-footHeight);
    $('alt').innerText=height.toFixed(height<20?1:0);
    $('pull').innerText=Math.round(100*brakes)+'%';
    $('travel').firstElementChild!.setAttribute('style','transform:scaleX('+brakes+')');
    $('speed').innerText=Math.hypot(velocity.x,velocity.z).toFixed(1);
    $('climb').innerText=(climb>0?'+':'')+climb.toFixed(1);
    $('climb').style.color=climb>0?'#7ffade':'white';
    $('bearing').innerText=((Math.round(90+Math.atan2(forward.z,forward.x)*180/Math.PI)+360)%360)+'°';
    $('air').innerText=launch()==='lift'?'Air '+(y<0?'↓ ':'↑ ')+Math.abs(y).toFixed(1)+' m/s':
      'Wind '+Math.hypot(x,z).toFixed(1)+' m/s';
    if(flying) {
      const hint=launch()==='lift' && y>1 ? 'In the thermal · Hold a turn to stay close'
        : launch()==='lift' && control('arrows').checked ? 'Mint marks rising air · Orange marks the target'
        : 'Hold ← or → to turn · Aim for the orange target';
      const now=height<=7.8 && climb<0 && !held.has('flare');
      $('cue').className=now?'now':'';
      $('cue').innerText=held.has('flare')?(height>10?'Full pull · Lift fades as you slow':'Flaring · Hold through touchdown')
        : now?'Hold Flare now · ↓ or S'
        : held.has('brake')?'Half brakes · Release to regain speed'
        : height<24?'Get ready · Hold Flare near 7 m'
        : held.size?'Turning · '+(control('assist').checked?'Release to level':'Countersteer to level')
        : launch()==='landing'?'Glide straight · Wait for the green flare cue':hint;
    }
    arrows.forEach((a,i)=>{
      a.visible=false;
      if(!control('arrows').checked) return;
      const lift=launch()==='lift';
      const angle=2*Math.PI*(i%25)/25;
      const r=lift?column.radius*(i%2 ? .32 : .18):48;
      const pos=a.position.set((lift?column.base[0]:at.x)+r*Math.cos(angle),
        lift?146+(Math.floor(i/25)-1)*33+(tick/9%33)-16:at.y+(Math.floor(i/25)-1)*12,
        (lift?column.base[2]:at.z)+r*Math.sin(angle));
      const v=new V(...w.windAt(pos.x,pos.y,pos.z));
      if(v.length()<.15||pos.distanceTo(centre)<13) return;
      a.visible=true;
      a.setLength(v.length()*2,Math.min(3,v.length()),Math.min(2,v.length()*.7));
      a.setDirection(v.normalize());
    });
    renderer.render(scene,camera);
  }

  function resize() {
    const {clientWidth:w,clientHeight:h}=$('view');
    camera.aspect=w/h;
    camera.updateProjectionMatrix();
    renderer.setSize(w,h,false);
  }
  resize();
  restart();
  new ResizeObserver(()=>{resize();draw();}).observe($('view'));
  play.disabled=false;
  play.onclick=()=>flying?pause():resume();
  $('reset').onclick=restart;
  control('weather').onchange=()=>{control('weather').blur();restart();};
  control('camera').onchange=()=>{control('camera').blur();draw();};
  control('arrows').onchange=draw;
  function hold(side:string,down:boolean) {
    if(down&&!ended) { resume(); held.add(side); }
    else held.delete(side);
    $(side).classList.toggle('active',held.has(side));
  }
  for(const side of ['left','right','brake','flare']) {
    const btn=$(side);
    btn.onpointerdown=e=>{btn.setPointerCapture(e.pointerId); hold(side,true);};
    btn.onpointerup=btn.onpointercancel=()=>hold(side,false);
    btn.onlostpointercapture=()=>hold(side,false);
  }
  const key=(e:KeyboardEvent)=>{
    if(e.target instanceof HTMLSelectElement && e.type==='keydown' && !['KeyA','KeyD','KeyR','KeyB','KeyS'].includes(e.code)) return;
    const down=e.type==='keydown';
    const side=({ArrowLeft:'left',ArrowRight:'right',KeyA:'left',KeyD:'right',
      KeyB:'brake',ArrowDown:'flare',KeyS:'flare'} as Record<string,string>)[e.code];
    if(!side&&e.code!=='Space'&&e.code!=='KeyR') return;
    e.preventDefault();
    if(e.repeat) return;
    if(side) hold(side,down);
    else if(down) {
      if(e.code==='KeyR') restart();
      else if(flying) pause();
      else resume();
    }
  };
  window.onkeydown=window.onkeyup=key;
  window.onblur=()=>{if(flying)pause();};
  let last=performance.now();
  function frame(now:number) {
    if(flying) {
      pending+=Math.min(.15,(now-last)/1000)*60;
      while(pending>=1&&flying) {
        advance();
        facing.lerp(new V().fromArray(p,18).sub(new V().fromArray(p,15)).setY(0).normalize(),.055).normalize();
        pending--;
      }
      draw();
    }
    last=now;
    requestAnimationFrame(frame);
  }
  document.documentElement.dataset.ready='1';
  requestAnimationFrame(frame);
}
start().catch(err=>{ $('cue').innerText=String(err); console.error(err); });
