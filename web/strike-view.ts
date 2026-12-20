// Plan 034. Draw the actual guard state, first impacts and tank fire.
// The enlarged plate edges, thermal colours and flames are visual aids.
import * as T from 'three/webgpu';
import { deck, radius, span, width, type PlumeStrike } from '../src/plume-strike.ts';

export function strikeView(scene:T.Scene) {
  const rig=new T.Group();
  scene.add(rig);
  function solid(g:T.BufferGeometry,color:number,parent:T.Object3D=rig) {
    const mesh=new T.Mesh(g,new T.MeshStandardMaterial({color}));
    parent.add(mesh);
    return mesh;
  }
  const tank=new T.Group();
  rig.add(tank);
  const pod=solid(new T.SphereGeometry(radius,32,24),0xf5ae45,tank);
  for (const y of [-.14,.14]) {
    const band=solid(new T.TorusGeometry(.357,.024,8,36),0x183140,tank);
    band.rotation.x=Math.PI/2;
    band.position.y=y;
  }
  const plates=[-1,0,1].map(i=>{
    const m=solid(new T.BoxGeometry(width-.018,.05,span),0x72acbb);
    m.position.set(i*width,deck-.025,0);
    for (const z of [-1,1]) {
      const rail=solid(new T.BoxGeometry(.072,deck-.05,.072),0x253849,m);
      rail.position.set(0,-deck/2,z*(span/2-.04));
      const cap=solid(new T.CylinderGeometry(.065,.065,.03,16),0xd1dadd,m);
      cap.position.set(0,.025,z*(span/2-.08));
    }
    return m;
  });
  const dots=Array.from({length:13},()=>{
    const dot=new T.Mesh(new T.SphereGeometry(.045,12,8),new T.MeshBasicMaterial({color:0xffffc5}));
    rig.add(dot);
    return dot;
  });
  const fire=new T.Group();
  tank.add(fire);
  const tongues=Array.from({length:18},(_,i)=>{
    const angle=2.4*i,r=.33+.045*(i%4);
    const m=new T.Mesh(new T.ConeGeometry(.135,1,10),new T.MeshBasicMaterial({
      color:[0xff5e16,0xffb32f,0xffee86][i%3],transparent:true,opacity:.76,depthWrite:false}));
    m.position.set(r*Math.cos(angle),0,r*Math.sin(angle));
    fire.add(m);
    return m;
  });
  const hot=new T.Color(0xff4a21);
  function draw(r:PlumeStrike,tick:number,markers:boolean) {
    tank.position.fromArray(r.centre);
    pod.material.color.setHex(0xf5ae45).lerp(hot,Math.min(1,(r.temperature-288)/240));
    fire.visible=r.burning;
    tongues.forEach((m,i)=>{
      m.scale.y=.51+.52*(.5+.5*Math.sin(i*23+tick*.47));
      m.position.y=m.scale.y/2-.11;
      m.rotation.z=.12*Math.sin(tick*.27+i);
    });
    plates.forEach((m,i)=>{
      const s=r.strips[i];
      m.visible=!!s && !s.open;
      if (!m.visible) return;
      const t=Math.min(1,(s.temperature-288)/600);
      m.material.color.setHex(0x72acbb).lerp(hot,t);
      m.material.emissive.setHex(0xff4500).multiplyScalar(.5*t);
    });
    dots.forEach((m,i)=>{
      const p=r.hits[i];
      m.visible=markers && !!p;
      if (p) m.position.set(p.x,p.y+.03,p.z);
    });
  }
  return {rig,draw};
}
