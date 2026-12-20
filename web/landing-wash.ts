import * as T from 'three/webgpu';
import { Core } from '../src/core.ts';
import { centreOf } from '../src/landing.ts';
import { LandingWash, sites } from '../src/landing-wash.ts';
import { PadYard, type YardMode } from '../src/pad-yard.ts';
import type { SiteSurface } from '../src/exhaust-site.ts';
import type { Guard } from '../src/plume-strike.ts';
import { TANK_FIRES } from '../src/propellants.ts';
import { strikeView } from './strike-view.ts';
import { exhaustView } from './exhaust-view.ts';
import { panelSize, type Vector } from '../src/wash.ts';

const el=(id:string)=>document.getElementById(id)!;
const checked=(id:string)=>(el(id) as HTMLInputElement).checked;
const play=el('play') as HTMLButtonElement;
const V=T.Vector3, up=new V(0,1,0);
const dark=0x182a3c, ivory=0xf5f6ea, gold=0xffa621, violet=0xa68bff;
const steel=0x859bac, mint=0x64e5de;

async function start() {
  const [core,hopper]=await Promise.all([
    fetch('./beam_core.wasm').then(r=>r.arrayBuffer()).then(bytes=>Core.load(bytes)),
    fetch('./hopper.craft.json').then(r=>r.text()),
  ]);
  const canvas=el('view') as HTMLCanvasElement;
  const renderer=new T.WebGPURenderer({canvas,antialias:true,forceWebGL:true});
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
  const scene=new T.Scene(), camera=new T.OrthographicCamera(-12,12,7,-7,.1,120);
  const sun=new T.DirectionalLight(0xffedce,2.5);
  sun.position.set(-4,9,5);
  scene.add(sun,new T.HemisphereLight(0xe3f4ff,0x9aaab3,1.8));
  const selector=el('scene') as HTMLSelectElement;
  function resize() {
    const w=canvas.clientWidth,h=canvas.clientHeight, top=checked('top');
    renderer.setSize(w,h,false);
    const close=selector.value==='Strike' && !checked('wide');
    const height=close?Math.max(4.6,5.5*h/w):Math.max(top?16:14,22*h/w), width=height*w/h;
    Object.assign(camera,{left:-width/2,right:width/2,top:height/2,bottom:-height/2});
    if (close && !top) camera.position.set(6,9,28);
    else camera.position.set(0,top?34:16,top?.01:28);
    camera.lookAt(0,top?0:close?1.4:4.35,0);
    camera.updateProjectionMatrix();
  }
  addEventListener('resize',resize);
  resize();

  function group() {const g=new T.Group(); scene.add(g); return g}
  function mesh(parent:T.Object3D,geometry:T.BufferGeometry,colour:number,xyz:Vector) {
    const m=new T.Mesh(geometry,new T.MeshStandardMaterial({color:colour}));
    parent.add(m);
    m.position.set(...xyz);
    return m;
  }
  function box(parent:T.Object3D,size:Vector,xyz:Vector,colour:number) {
    return mesh(parent,new T.BoxGeometry(...size),colour,xyz);
  }
  function cylinder(parent:T.Object3D,r1:number,r2:number,h:number,y:number,colour:number) {
    return mesh(parent,new T.CylinderGeometry(r1,r2,h,40),colour,[0,y,0]);
  }
  function ring(r:number,width:number,colour:number) {
    const o=mesh(scene,new T.RingGeometry(r-width,r,128),colour,[0,.008,0]);
    o.rotation.x=-Math.PI/2;
    return o;
  }
  const floor=box(scene,[130,.3,130],[0,-.19,0],0x213844);
  const grid=new T.GridHelper(90,45,0x48626f,0x324e5c);
  scene.add(grid);
  const pad=cylinder(scene,8.6,8.6,.05,-.025,0x435968);
  const shape=new T.Shape(),opening=new T.Path();
  shape.absarc(0,0,8.6,0,Math.PI*2,false);
  opening.moveTo(-1.5,-1.5);
  opening.lineTo(-1.5,1.5);
  opening.lineTo(1.5,1.5);
  opening.lineTo(1.5,-1.5);
  shape.holes.push(opening);
  const apron=mesh(scene,new T.ShapeGeometry(shape,48),0x435968,[0,0,0]);
  apron.rotation.x=-Math.PI/2;
  const podView=strikeView(scene);
  const siteView=exhaustView(scene,el('relief') as HTMLCanvasElement);
  ring(8.46,.07,steel);
  ring(6.5,.035,0x9ab4bd);
  ring(2.95,.11,ivory);
  const inner=ring(1.5,.04,steel);
  for (let i=0;i<64;i++) {
    const a=i*Math.PI/32;
    box(scene,[.14,.02,i%4?.28:.62],[8*Math.sin(a),.01,8*Math.cos(a)],i%4?steel:gold).rotation.y=a;
  }
  for (const x of [-1,1]) for (const z of [-1,1]) {
    box(scene,[1.6,.016,.07],[x*5,.01,z*.4],steel);
    box(scene,[.07,.016,1.6],[x*.4,.01,z*5],steel);
  }

  const rocket=group();
  // The stock hopper's bell, tank and capsule, measured up from the tail.
  cylinder(rocket,.31,.5,.64,.32,dark);
  cylinder(rocket,.51,.51,.065,.04,steel);
  cylinder(rocket,.97,.32,.38,.82,steel);
  cylinder(rocket,1,1,2.5,2.25,ivory);
  for (const y of [1.08,3.44]) cylinder(rocket,1.015,1.015,.14,y,dark);
  cylinder(rocket,1.01,1.01,.45,1.49,gold);
  cylinder(rocket,.6,1,1.2,4.1,ivory);
  cylinder(rocket,.001,.6,.3,4.85,gold);
  cylinder(rocket,.735,.85,.34,4.15,dark);
  for (const x of [-.24,.24]) box(rocket,[.31,.18,.08],[x,4.15,.77],mint);
  for (let i=0;i<8;i++) {
    const a=i*Math.PI/4;
    box(rocket,[.08,1.49,.04],[Math.sin(a),2.53,Math.cos(a)],steel).rotation.y=a;
  }
  const legs=Array.from({length:4},()=>({
    strut:cylinder(scene,.1,.14,1,0,steel), piston:cylinder(scene,.086,.086,1,0,gold),
    foot:box(scene,[.48,.1,.48],[0,0,0],dark),
  }));
  function connect(m:T.Mesh,a:T.Vector3,b:T.Vector3) {
    m.position.lerpVectors(a,b,.5);
    m.scale.y=a.distanceTo(b);
    m.quaternion.setFromUnitVectors(up,b.clone().sub(a).normalize());
  }
  const shadow=cylinder(scene,1.15,1.15,.012,.02,0x293b46);
  const flame=group();
  for (const [r,h,color] of [[.48,1,0xff9328],[.39,.81,0xffde6a],[.28,.64,0xfffbe0]]) {
    const cone=new T.Mesh(new T.CylinderGeometry(r,.035,h,24),
      new T.MeshBasicMaterial({color,transparent:true,opacity:r>.3?.52:1,depthWrite:false}));
    cone.position.y=-h/2;
    flame.add(cone);
  }
  const arrows=Array.from({length:48},()=>{
    const a=new T.ArrowHelper(new V(1,0,0),new V(),1,0xffcc77);
    scene.add(a);
    return a;
  });
  const panelGroup=group(),yardGroup=group();
  const targets=sites.map(([x,z],id)=>{
    const g=new T.Group(), colour=id===4?violet:gold;
    panelGroup.add(g);
    box(g,panelSize,[0,0,0],colour);
    for (const side of [-1,1]) box(g,[.08,.95,.38],[side*.32,0,0],dark);
    box(g,[.36,.09,.38],[0,0,0],ivory);
    box(panelGroup,[1,.013,.48],[x,.015,z],colour);
    const track=box(panelGroup,[.046,.01,1],[x,.02,z],colour);
    return {g,track,x,z};
  });

  const cab=new T.Group(), wheels=Array.from({length:4},()=>new T.Group());
  yardGroup.add(cab,...wheels);
  const parking=box(yardGroup,[2.8,.014,1.95],[0,.016,0],0x354755);
  for (const s of [-1,1]) box(parking,[2.8,.01,.045],[0,.012,s*.96],gold);
  box(cab,[2,.5,1.2],[0,0,0],gold);
  box(cab,[1.06,.44,1.04],[-.25,.45,0],dark);
  box(cab,[.94,.28,1.07],[-.25,.47,0],0x61b9cf);
  box(cab,[1.02,.07,1.09],[-.25,.68,0],ivory);
  box(cab,[.11,.3,1.09],[-.22,.47,0],dark);
  for (const s of [-1,1]) {
    box(cab,[.07,.12,.25],[s,.11,.38],s>0?0xe54f2d:ivory);
    box(cab,[.07,.12,.25],[s,.11,-.38],s>0?0xe54f2d:ivory);
  }
  const rims=wheels.map(wheel=>{
    const rim=cylinder(wheel,.45,.45,.29,0,dark);
    rim.rotation.x=Math.PI/2;
    cylinder(wheel,.25,.25,.31,0,steel).rotation.x=Math.PI/2;
    box(wheel,[.08,.43,.32],[0,0,0],ivory);
    return rim;
  });
  const sections:T.Group[]=[];
  function drawYard(y:PadYard) {
    const orient=(g:T.Group,t:PadYard['car'])=>{
      g.position.set(...t.center);
      g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(
        new V(...t.axes[0]),new V(...t.axes[1]),new V(...t.axes[2])));
    };
    orient(cab,y.car);
    parking.position.x=y.car.rest[0];
    y.tyres.forEach((t,i)=>{
      const g=wheels[i];
      g.position.set(...t.center);
      const rim=new V().fromArray(y.wheelPose,3*y.chassis.wheels[i].hinge[5]).sub(g.position);
      g.rotation.z=Math.atan2(rim.y,rim.x);
      const temp=y.site?.temperatures[y.chassis.wheels[i].nodes[0]]??288;
      rims[i].material.color.setHex(dark).lerp(new T.Color(0xff5125),Math.min(1,Math.max(0,(temp-288)/8)));
    });
    const pieces=[...y.shed,...y.barriers];
    pieces.forEach((t,i)=>{
      if (!sections[i]) {
        const g=sections[i]=new T.Group();
        yardGroup.add(g);
        const [x,ht,z]=t.size,roof=t.kind==='roof',barrier=t.kind==='barrier';
        box(g,t.size,[0,0,0],roof?0x237f91:barrier?0x4a6073:ivory);
        if (roof) {
          for (const dz of [-.55,0,.55]) box(g,[x,.04,.05],[0,ht/2,dz],mint);
          box(g,[x,.12,z+.01],[0,0,0],mint);
        } else {
          for (const sign of [-1,1]) box(g,[x+.02,ht,.06],[0,0,sign*(z/2-.04)],steel);
          box(g,[x+.025,.24,z],[0,ht*.27,0],barrier?gold:0x167e91);
          if (barrier) {
            box(g,[x+.05,.04,z],[0,ht/2,0],gold);
            for (let j=-4;j<=4;j++) {
              box(g,[x+.04,.27,.15],[0,ht*.27,j*.44],dark).rotation.x=.42;
              box(g,[x+.06,.05,.18],[0,ht/2,j*.44],dark);
            }
          }
        }
      }
      orient(sections[i],t);
    });
    sections.forEach((g,i)=>g.visible=i<pieces.length);
    el('distance').textContent=y.travel.toFixed(2)+' m';
    el('far').textContent=y.lost+' / '+y.shed.length;
    el('hint').textContent=!enabled?'Control run · The wheels are free. Exhaust forces are off.':
      y.mode==='Barriers'?'The barriers intercept the exhaust before it reaches either target.':
      y.mode==='Reinforced'?'Stronger anchors hold the walls. The rover is still exposed.':
      y.lost?'The wall anchors failed. Watch the roof lose its support.':
      'The rover has no drive input. Watch the near wall of the shed.';
    if (y.site) {
      const s=y.site;
      siteView.draw(s,y.tick,y.barriers.length>0);
      el('cut').textContent=(s.depth*100).toFixed(1)+' cm';
      el('eroded').textContent=Math.round(s.mass)+' kg';
      el('temp').textContent=(Math.max(...s.temperatures)-273.15).toFixed(1)+' °C';
      if (s.strike) {
        const r=s.strike;
        podView.draw(r,y.tick,checked('arrows'));
        const kn=(n:number)=>(n/1000).toFixed(1)+' kN';
        const open=r.strips.filter(t=>t.open).length;
        el('distance').textContent=r.strips.length?open+' / 3':'None';
        el('far').textContent=r.burning?'Burning':'Leaking';
        el('temp').textContent=Math.round(r.temperature)+' K';
        el('peak').textContent=Math.round(r.peak)+' K';
        el('ignition').textContent=TANK_FIRES.jet.ignition+' K';
        el('burnt').textContent=r.burned.toFixed(2)+' kg';
        el('shield').textContent=kn(r.force-r.tankForce);
        el('load').textContent=kn(r.tankForce);
        el('down').textContent=kn(s.press);
        el('side').textContent=kn(s.radial);
        el('hint').textContent=!enabled?'Control · Exhaust coupling off. The leak stays cold.':
          r.burning?'The hot tank lit the leak. Fuel keeps burning after cutoff.':
          open?'The centre strip melted. The jet can now reach the tank.':
          r.strips.length?'White dots mark direct hits. Each strip turns red as it heats up.':
          'The tank starts with a cold leak. Watch for ignition at 500 K.';
        return;
      }
      el('hint').textContent=!enabled?'Control · Exhaust pressure, heating and erosion are off.':
        y.mode==='Barriers'?'Barriers shield the rover and shed. The ground still takes the jet.':
        s.surface==='Sand'?'Dust tracks eroded sand. Orange wheels show warming.':
        'The hard pad resists erosion. Watch the wheels warm as the rover rolls.';
    }
  }
  let guard:Guard='Bare';
  const sceneName=new URLSearchParams(location.search).get('scene');
  if (sceneName==='yard') selector.value='Yard';
  if (sceneName==='site') selector.value='Site';
  if (sceneName==='strike') selector.value='Strike';
  let mode:YardMode='Exposed';
  let surface:SiteSurface='Sand';
  let h:LandingWash|PadYard, running=false,kg=6, enabled=true, debt=0,last=0;
  function reset() {
    h?.free();
    const strike=selector.value==='Strike';
    const site=selector.value==='Site'||strike,yard=selector.value!=='Panels';
    resize();
    podView.rig.visible=strike;
    el('telemetry').hidden=el('guards').hidden=!strike;
    floor.position.y=site?-.35:-.19;
    grid.position.y=site?-.19:0;
    pad.visible=shadow.visible=inner.visible=!site;
    siteView.bed.visible=siteView.spray.visible=apron.visible=site;
    el('heat').hidden=el('sand').hidden=!site;
    el('profile').hidden=el('surface').hidden=!site||strike;
    el('sensor').textContent=strike?'Tank wall':'Rover peak';
    el('tank').hidden=site;
    yardGroup.visible=el('masses').hidden=yard;
    panelGroup.visible=el('yard').hidden=!yard;
    if (strike) el('yard').hidden=true;
    el('metric').textContent=strike?'Melted':yard?'Rover travel':'Gold average';
    el('damage').textContent=strike?'Fuel':yard?'Loose parts':'Violet travel';
    h=strike?new PadYard(core,hopper,'Exposed','Sand',guard):yard?new PadYard(core,hopper,mode,site?surface:undefined):new LandingWash(core,hopper,100,kg);
    h.enabled=enabled;
    running=false;
    debt=0;
    play.textContent='Land rocket';
    for (const id of ['on','off','light','heavy','Exposed','Reinforced','Barriers','Sand','Slab','Bare','Thin','Aluminium','Steel']) {
      const active=id===guard || id===surface || id===mode || id===(enabled?'on':'off') || id===(kg===6?'light':'heavy');
      el(id).setAttribute('aria-pressed',String(active));
    }
    draw();
  }
  function draw() {
    const {jet,p,tick}=h, craft=h.flight.loaded.craft;
    const {tail,head}=craft.thrusters[0];
    const pos=(i:number)=>new V().fromArray(p,3*i);
    rocket.position.copy(pos(tail));
    rocket.quaternion.setFromUnitVectors(up,pos(head).sub(pos(tail)).normalize());
    shadow.scale.setScalar(1+Math.max(0,h.height)*.12);
    legs.forEach(({strut,piston,foot},i)=>{
      const ids=craft.tree.find(t=>t.id==='leg'+i)!.nodeOf;
      const point=(k:number)=>new V(...centreOf(p,ids.slice(k,k+4)));
      connect(strut,point(0),point(8));
      connect(piston,point(8),point(16));
      foot.position.copy(point(16));
    });
    const direction=new V(...jet.axis);
    flame.visible=jet.engine>0;
    flame.position.copy(rocket.position);
    flame.quaternion.setFromUnitVectors(up,direction.negate());
    const strike=h instanceof PadYard?h.site?.strike:undefined;
    const stop=strike?.hits.at(-1)?.y??0;
    flame.scale.y=Math.min(flame.position.y-stop,jet.engine/13000)*(1-.035*Math.sin(tick*2));
    arrows.forEach((a,i)=>{
      const angle=i*Math.PI/6,r=1.3+Math.floor(i/12)*1.34;
      a.position.set(jet.x+r*Math.sin(angle),.18,jet.z+r*Math.cos(angle));
      const v=new V(...jet.sample(a.position.x,.18,a.position.z));
      a.visible=enabled && checked('arrows') && v.length()>1;
      if (!a.visible) return;
      const reach=h instanceof PadYard?h.reach(Math.sin(angle),Math.cos(angle),.18):jet.reach;
      const length=Math.min(1.18,v.length()*.034,reach-r);
      if (length<.08) {a.visible=false;return}
      a.setDirection(v.normalize());
      a.setLength(length,.38*length,.22*length);
    });
    el('height').textContent=Math.max(0,h.height).toFixed(2)+' m';
    el('fuel').textContent=h.fuel.toFixed(1)+' kg';
    el('thrust').textContent=(jet.engine/1000).toFixed(1)+' kN';
    el('time').textContent=(tick/60).toFixed(2)+' / 5.00 s';
    if (h instanceof PadYard) drawYard(h);
    else drawPanels(h);
    renderer.render(scene,camera);
  }
  function drawPanels({deck,jet,touchdown}:LandingWash) {
    targets.forEach(({g,track,x,z},id)=>{
      const at=(i:number)=>new V().fromArray(deck.p,id*24+3*i);
      const side=at(1).sub(at(0)).normalize(), vertical=at(4).sub(at(0)).normalize();
      g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(side,vertical,side.clone().cross(vertical)));
      g.position.set(...deck.centre(id));
      track.position.set((g.position.x+x)/2,.024,(g.position.z+z)/2);
      track.rotation.y=Math.atan2(g.position.x-x,g.position.z-z);
      track.scale.z=deck.travel(id);
    });
    el('distance').textContent=([0,1,2,3].reduce((s,i)=>s+deck.travel(i),0)/4).toFixed(2)+' m';
    el('far').textContent=deck.travel(4).toFixed(2)+' m';
    el('hint').textContent=!enabled?'Control run · The rocket burns fuel with panel forces disabled.':
      touchdown!==null && !jet.engine?'Engine off · Gold lines show travel from the starting marks.':
      jet.thrust?'Exhaust spreads across the pad. Violet sits beyond its reach.':
      'Watch the four gold panels as the hopper descends.';
  }
  selector.onchange=reset;
  for (const key of ['Bare','Thin','Aluminium','Steel'] as const)
    el(key).onclick=()=>{guard=key;reset()};
  el('wide').onchange=()=>{resize();draw()};
  for (const key of ['Sand','Slab'] as const) el(key).onclick=()=>{surface=key;reset()};
  for (const key of ['Exposed','Reinforced','Barriers'] as const)
    el(key).onclick=()=>{mode=key;reset()};
  el('on').onclick=()=>{enabled=true; reset()};
  el('off').onclick=()=>{enabled=false; reset()};
  el('light').onclick=()=>{kg=6; reset()};
  el('heavy').onclick=()=>{kg=12; reset()};
  el('reset').onclick=reset;
  el('arrows').onchange=draw;
  el('top').onchange=()=>{resize();draw()};
  addEventListener('resize',draw);
  play.onclick=()=>{
    if (h.tick===300) reset();
    running=!running;
    play.textContent=running?'Pause':'Resume';
  };
  function frame(now:number) {
    if (running) {
      debt+=Math.min((now-last)*.06,6)*(checked('slow')?.5:1);
      while (debt>=1 && h.tick<300) {
        h.step();
        if (h instanceof PadYard && h.site) siteView.emit(h.site,h.tick);
        debt--;
      }
      if (h.tick===300) {running=false;play.textContent='Replay'}
      draw();
    }
    last=now;
    requestAnimationFrame(frame);
  }
  reset();
  play.disabled=false;
  requestAnimationFrame(frame);
}
start().catch(e=>{el('hint').textContent=e.message;console.error(e)});
