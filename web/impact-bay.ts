import * as T from 'three/webgpu';
import type { ImpactScene } from '../src/impact-scene.ts';
import { pitch, spans } from '../src/impact-scene.ts';
import { IMPACT_WAVE_SPEED, QUAKE_P_SPEED, QUAKE_S_SPEED, WAVE_QUAKE } from '../src/ground-wave.ts';
import { machArrivalTime } from '../src/meteor-spec.ts';
import type { Vec } from '../src/structures.ts';

// Keep hundreds of plots in a handful of draws. Coordinates within a
// façade are relative to its structural section, even after it releases.
class Batch {
  mesh:T.InstancedMesh;
  private temp = new T.Object3D();
  private tint = new T.Color();
  constructor(scene:T.Scene, geometry:T.BufferGeometry, capacity:number, light=false) {
    this.mesh = new T.InstancedMesh(geometry, light ? new T.MeshBasicMaterial() :
      new T.MeshStandardMaterial({flatShading:true,roughness:.86}),capacity);
    this.mesh.castShadow = this.mesh.receiveShadow = !light;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    scene.add(this.mesh);
  }
  add(x:number,y:number,z:number,w:number,h:number,d:number,color:number,frame?:T.Matrix4,tilt=0,yaw=0) {
    const t = this.temp, m = this.mesh;
    t.position.set(x,y,z);
    t.scale.set(w,h,d);
    t.rotation.set(0,yaw,tilt);
    t.updateMatrix();
    if (frame) t.matrix.premultiply(frame);
    m.setColorAt(m.count,this.tint.setHex(color));
    m.setMatrixAt(m.count++,t.matrix);
  }
  update() {
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

export class Bay {
  private land:Batch;
  private foliage:Batch;
  private buildings:Batch;
  private rocks:Batch;
  private hot:Batch;
  private cloud:Batch;
  private rings:T.Mesh<T.RingGeometry,T.MeshBasicMaterial>[] = [];
  private seismicRings:T.Mesh<T.RingGeometry,T.MeshBasicMaterial>[] = [];
  private craterGroup:T.Group;
  private craterRim:T.Mesh<T.TorusGeometry,T.MeshStandardMaterial>;
  private craterScorch:T.Mesh<T.CircleGeometry,T.MeshStandardMaterial>;
  private craterMolten:T.Mesh<T.CircleGeometry,T.MeshBasicMaterial>;
  private vent:T.Group;
  private marker:T.Group;
  private glow = new T.PointLight(0xff8532,0,46);
  private x = new T.Vector3();
  private y = new T.Vector3();
  private z = new T.Vector3();
  private frame = new T.Matrix4();
  private shards:T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>;
  constructor(scene:T.Scene) {
    const box = new T.BoxGeometry(), sphere = new T.DodecahedronGeometry(1);
    this.land = new Batch(scene,box,6000);
    this.foliage = new Batch(scene,sphere,1400);
    this.buildings = new Batch(scene,box,40000);
    this.rocks = new Batch(scene,new T.IcosahedronGeometry(1,1),160);
    this.cloud = new Batch(scene,sphere,2400);
    this.hot = new Batch(scene,sphere,2400,true);
    this.shards = new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial({flatShading:true,vertexColors:true}));
    this.shards.frustumCulled = false;
    this.shards.castShadow = this.shards.receiveShadow = true;
    scene.add(this.shards,this.glow);
    for (let i=0;i<3;i++) {
      const r = new T.Mesh(new T.RingGeometry(i===1 ? .8 : .97,1,128),
        new T.MeshBasicMaterial({color:i===1?0xffb358:0xffffd3,side:T.DoubleSide,transparent:true,depthWrite:false,depthTest:i!==2}));
      r.rotation.x = -Math.PI/2;
      scene.add(r);
      this.rings.push(r);
    }
    for (let i=0;i<2;i++) {
      const sr = new T.Mesh(new T.RingGeometry(i===0 ? .92 : .84, 1, 128),
        new T.MeshBasicMaterial({color:i===0 ? 0xff7a33 : 0xd4a373, side:T.DoubleSide, transparent:true, depthWrite:false}));
      sr.rotation.x = -Math.PI/2;
      sr.visible = false;
      scene.add(sr);
      this.seismicRings.push(sr);
    }
    this.craterGroup = new T.Group();
    this.craterRim = new T.Mesh(
      new T.TorusGeometry(1, 0.14, 8, 28),
      new T.MeshStandardMaterial({color:0x3f332c, flatShading:true, roughness:.95}),
    );
    this.craterRim.rotation.x = Math.PI / 2;
    this.craterRim.position.y = 0.04;
    this.craterScorch = new T.Mesh(
      new T.CircleGeometry(1.18, 28),
      new T.MeshStandardMaterial({color:0x231d1a, roughness:.98}),
    );
    this.craterScorch.rotation.x = -Math.PI / 2;
    this.craterScorch.position.y = 0.025;
    this.craterMolten = new T.Mesh(
      new T.CircleGeometry(0.68, 24),
      new T.MeshBasicMaterial({color:0xff741c}),
    );
    this.craterMolten.rotation.x = -Math.PI / 2;
    this.craterMolten.position.y = 0.055;
    this.craterGroup.add(this.craterScorch, this.craterRim, this.craterMolten);
    this.craterGroup.visible = false;
    scene.add(this.craterGroup);
    this.marker = new T.Group();
    for (const r of [1.7,2.3]) {
      const ring = new T.Mesh(new T.RingGeometry(r-.14,r,64),new T.MeshBasicMaterial({color:0xffec82,side:T.DoubleSide}));
      ring.rotation.x = -Math.PI/2;
      this.marker.add(ring);
    }
    this.vent = new T.Group();
    for (const [top,bottom,h,y,color] of [[1.85,6.1,5.8,2.88,0x654640],[1.58,1.9,.42,5.9,0x321e29],[1.26,1.26,.11,6.1,0xff6417]]) {
      const ring = new T.Mesh(new T.CylinderGeometry(top,bottom,h,11),new T.MeshStandardMaterial({color,flatShading:true}));
      ring.position.y = y;
      ring.castShadow = true;
      this.vent.add(ring);
    }
    scene.add(this.marker,this.vent);
  }

  layout(sim:ImpactScene) {
    const {district,source} = sim.setup;
    const half = pitch*(spans[district]+.5), side = half*2;
    const b = this.land, f = this.foliage;
    b.mesh.count = f.mesh.count = 0;
    b.add(0,-1.9,0,1200,.25,1200,0x288e9f);
    b.add(0,-1.1,0,side+3,1.9,side+3,0xc18e67);
    b.add(0,-.25,0,side+3,.27,side+3,0xffe6bc);
    b.add(0,-.2,0,side,.28,side,0x586372);
    for (let i=0;i<520;i++) {
      const x = (i*71%317-158)*.9, z = (i*89%377-188)*.75;
      if (Math.abs(x)<half+2 && Math.abs(z)<half+2) continue;
      b.add(x,-1.765,z,1+i%4,.02,.17,i%3?0x52b6bc:0x98dbd6);
    }
    for (let x=-half;x<=half;x+=pitch) for (let z=-half;z<half;z+=2) {
      b.add(x,-.05,z+.45,.105,.01,.84,0xe8d9b6);
      b.add(z+.45,-.05,x,.84,.01,.105,0xe8d9b6);
    }
    for (const [id,s] of sim.city.sites.entries()) {
      const {x,z} = s, garden = s.model.kind==='villa';
      b.add(x,-.09,z,8.3,.16,8.3,0xddd3ba);
      b.add(x,-.055,z,7.7,.11,7.7,garden ? 0x92af62 : 0xb7b7a9);
      for (let k=0;k<(garden?2:1);k++) {
        const px=x+(k?3.48:-3.48), pz=z+(k?-3.42:3.42);
        const h = 1.1+(id*7+k*5)%8*.16;
        b.add(px,h*.45,pz,.16,h,.16,0x755235);
        f.add(px,h,pz,.55,.95,.55,[0x207561,0x408055,0x709a42][(id+k)%3]);
      }
    }
    b.add(0,-.032,0,8.3,.1,8.3,0xdebd8a);
    for (const sign of [-1,1]) {
      b.add(sign*half*.5,-.82,half+4,2,.3,6,0xab6e48);
      for (let i=0;i<3;i++) b.add(sign*half*.5+.94,-.88,half+2+i*2,.26,1.72,.26,0x70442c);
      b.add(sign*half*.5-2,-1.43,half+5,1.4,.7,3.2,0xfcf1dc);
      b.add(sign*half*.5-2,-.95,half+5,1,.56,1.6,0x47647c);
    }
    this.vent.visible = source==='volcano';
    this.marker.position.set(...sim.target);
    this.marker.position.y += .1;
    b.update();
    f.update();
  }

  draw(sim:ImpactScene) {
    const b = this.buildings;
    b.mesh.count = 0;
    const vertices:number[] = [], colors:number[] = [];
    for (const [id,s] of sim.city.sites.entries()) {
      const r = sim.city.damaged.get(id), pose = r?.positions;
      const villa = s.model.kind==='villa';
      const stone = [0xffe1ae,0xf1b18e,0xffefcc,0xfbd596][id%4];
      const roof = [0xc9472a,0xd45a2c,0x973535,0xbc4934][id%4];
      const glass = [0x286073,0x44758a,0x3b556b,0x527f85][id%4];
      for (const [i,p] of s.model.parts.entries()) {
        if (r?.split.has(i)) continue;
        const [x,y,z] = p.center, side = Math.sign(x), front = Math.sign(z);
        const frame = this.frame.identity().setPosition(x+s.x,y,z+s.z);
        if (pose && r!.loose.has(i)) {
          const a = i*24;
          const edge = (k:number,v:T.Vector3)=>v.set(pose[a+k]-pose[a],pose[a+k+1]-pose[a+1],pose[a+k+2]-pose[a+2]).normalize();
          frame.makeBasis(edge(3,this.x),edge(6,this.y),edge(12,this.z));
          frame.setPosition((pose[a]+pose[a+21])/2+s.x,(pose[a+1]+pose[a+22])/2,(pose[a+2]+pose[a+23])/2+s.z);
        }
        if (villa) {
          b.add(0,-.32,0,3.2,3.34,3,stone,frame);
          b.add(0,-1.79,0,3.26,.39,3.06,0xae8f70,frame);
          b.add(0,1.72,0,3.69,.34,3.37,roof,frame,-side*.29);
          b.add(-side*1.54,2.26,0,.24,.21,3.35,0xfc9254,frame);
          b.add(side*.16,-.22,front*1.51,.81,1.15,.1,0x334653,frame);
          b.add(side*.16,-.86,front*1.57,1.12,.14,.19,0xfff1ca,frame);
          b.add(side*1.61,-.22,0,.09,1.15,.8,0x334653,frame);
          if (i===1) b.add(.36,2.16,0,.68,1.57,.72,0xd8ad88,frame);
          if (i===3) b.add(-1.1,-.94,1.52,.88,2.1,.12,0x663b30,frame);
        } else {
          const trim = id%3 ? 0xd2d8cc : 0xf7b778;
          b.add(0,0,0,3.09,5,6.16,glass,frame);
          for (const h of [-1.25,1.25]) {
            b.add(0,h-.94,0,3.22,.64,6.41,trim,frame);
            for (const sign of [-1,1]) {
              b.add(-side*.42,h,sign*3.1,1.36,1.1,.08,(id+i+sign+h*4)%5 ? 0x83bbc1:0xffcb73,frame);
              b.add(side*1.55,h,sign*1.4,.08,1.1,1.82,(id+i+sign)%6 ? 0x7eadb8:0xffca60,frame);
            }
          }
          for (const sign of [-1,1]) b.add(side*1.4,0,sign*2.99,.36,5,.36,trim,frame);
          if (i>=s.model.parts.length-2) {
            b.add(0,2.5,0,3.26,.48,6.48,trim,frame);
            b.add(-side*.71,3,0,1.46,.97,3.74,0x657077,frame);
            if (i%2 && id%2) b.add(-.53,4.32,0,.14,2.8,.14,0xe7d7c6,frame);
          }
        }
      }
      if (pose) for (const f of r!.fragments) {
        const tint = new T.Color(villa ? stone : glass);
        for (const face of f.shape.faces) {
          const c = face.interior ? new T.Color(0x916c58) : tint;
          for (let k=2;k<face.loop.length;k++) for (const j of [0,k-1,k]) {
            const a = 3*(f.first+f.shape.vertices.indexOf(face.loop[j]));
            vertices.push(pose[a]+s.x,pose[a+1],pose[a+2]+s.z);
            colors.push(c.r,c.g,c.b);
          }
        }
      }
    }
    b.update();
    const g = this.shards.geometry;
    if (g.getAttribute('position')?.count!==vertices.length/3) {
      g.dispose();
      const next = this.shards.geometry = new T.BufferGeometry();
      next.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
      next.setAttribute('color',new T.Float32BufferAttribute(colors,3));
    } else {
      g.getAttribute('position').array.set(vertices);
      g.getAttribute('position').needsUpdate = true;
    }
    this.shards.visible = vertices.length>0;
    this.effects(sim);
  }

  private effects(sim:ImpactScene) {
    const {hot,cloud,rocks} = this;
    hot.mesh.count = cloud.mesh.count = rocks.mesh.count = 0;
    this.marker.visible = !sim.explosions && !this.vent.visible;
    this.glow.intensity = 0;
    for (const [i,r] of this.rings.entries()) {
      const wave = sim.waves.at(-1);
      r.visible = !!wave;
      if (!wave) continue;
      const {x,y,z,radius} = wave.event;
      const arc = i===2 ? wave.age : Math.sqrt(Math.max(0,wave.age**2-y**2));
      r.position.set(x,i===2 ? y+.22 : .21,z);
      r.scale.setScalar(Math.max(.01,arc*(1-.055*i)));
      r.material.opacity = Math.min(.94,(1-wave.age/radius)*3)*(i===1 ? .44 : i===2 ? .65 : 1);
    }
    const gw = sim.groundWaves.at(-1);
    for (const [i,sr] of this.seismicRings.entries()) {
      if (!gw) { sr.visible = false; continue; }
      const elapsed = Math.max(0, (sim.tick - gw.startTick) / 60);
      // Scale visual ring speed to city viewport so P-wave / S-wave / impact tremor read clearly.
      const speed = gw.kind === WAVE_QUAKE ? (i === 0 ? QUAKE_P_SPEED * 0.12 : QUAKE_S_SPEED * 0.12) : (IMPACT_WAVE_SPEED * 0.14);
      const rad = elapsed * speed;
      const show = (gw.kind === WAVE_QUAKE || i === 0) && rad > 0.2 && rad < gw.radius;
      sr.visible = show;
      if (!show) continue;
      sr.position.set(gw.origin[0], 0.14 + i * 0.03, gw.origin[2]);
      sr.scale.setScalar(rad);
      sr.material.opacity = Math.max(0, (1 - rad / gw.radius) * (i === 0 ? 0.85 : 0.6));
    }
    for (const stone of sim.stones) {
      const {pos:[x,y,z],velocity:[a,b,c],radius:r,meteor} = stone;
      rocks.add(x,y,z,r,r,r,meteor?0x502c24:0x423531,undefined,sim.tick*.08);
      const n = meteor ? 22 : 5;
      for (let i=0;i<n;i++) {
        const t = (i+1)*(meteor?.016:.021), u = r*(1-i/n);
        const jitter = .32*u*Math.sin(i*2+sim.tick*.38);
        hot.add(x-t*a+jitter,y-t*b,z-t*c,u,u,u,i<n*.28?0xffeb8d:i<n*.6?0xff9624:0xed481a);
        if (meteor && i%2===0) {
          cloud.add(x-t*a*1.7,y-t*b*1.7,z-t*c*1.7+u,r*.76,r*.79,r*.76,0x796660);
          hot.add(x-t*a*1.45-jitter*5,y-t*b*1.4,z-t*c+u,.13,.24,.13,0xffd05a);
        }
      }
      if (meteor) {
        this.glow.position.set(x,y-2,z);
        this.glow.intensity = 220;
      }
    }
    if (this.vent.visible) for (let i=0;i<11;i++) {
      const a = i*2.4, h = 1+.36*Math.sin(sim.tick*.17+i);
      hot.add(Math.sin(a)*.83,6.16,Math.cos(a)*.83,.44,h,.44,i%2?0xffb300:0xff530d);
    }
    for (const {at:[x,y,z],size,primary,tick} of sim.flashes) {
      const age = sim.tick-tick, t = age/(primary?90:27);
      if (t>=1) continue;
      if (primary && age<18) {
        this.glow.position.set(x,y+3,z);
        this.glow.intensity = 2400*(1-age/18);
      }
      for (let i=0;i<(primary?44:5);i++) {
        const a = i*2.4, reach = size*Math.sqrt(t)*(primary?6:3)*(.45+(i%7)*.12);
        const h = t*(primary?16:3)*((i%5)*.3+.26);
        const r = size*(1-t)*(.55+i%4*.23);
        const px = x+reach*Math.cos(a), py = y+h, pz = z+reach*Math.sin(a);
        if (primary && age<23 && i%4) hot.add(px,py,pz,r*1.25,r*1.7,r*1.25,i%3?0xff9623:0xffed9a);
        else cloud.add(px,py,pz,r,r,r,i%3?0x987967:0x605455);
        if (primary && t<.48) hot.add(x+2.4*reach*Math.cos(a),y+h*2,z+2.4*reach*Math.sin(a),.095,.22,.095,0xffad35);
      }
    }
    // Shallow scorched crater + raised rim + cooling molten floor (Large meteor).
    const crater = sim.craters.at(-1);
    if (crater) {
      const age = Math.max(0, sim.tick - crater.startTick);
      this.craterGroup.visible = true;
      this.craterGroup.position.set(crater.origin[0], 0, crater.origin[2]);
      this.craterGroup.scale.set(crater.radius, 1, crater.radius);
      this.craterMolten.visible = crater.molten;
      if (crater.molten) {
        const cool = Math.min(1, age / 360);
        const pulse = 0.5 + 0.5 * Math.sin(sim.tick * 0.14);
        const col = new T.Color(0xff9c2a).lerp(new T.Color(0x9e2408), cool * 0.72 + (1 - pulse) * 0.14);
        this.craterMolten.material.color.copy(col);
        if (this.glow.intensity < 180) {
          this.glow.position.set(crater.origin[0], 2.2, crater.origin[2]);
          this.glow.intensity = 180 * (1 - cool * 0.65);
        }
        // Rising embers directly off the molten crater floor.
        for (let i = 0; i < 14; i++) {
          const a = i * 2.39996 + sim.tick * 0.015;
          const r = crater.radius * (0.15 + ((i * 37) % 100) / 180);
          const lift = ((sim.tick * 0.14 + i * 1.7) % 11);
          hot.add(
            crater.origin[0] + Math.cos(a) * r,
            0.3 + lift,
            crater.origin[2] + Math.sin(a) * r,
            0.14, 0.22, 0.14,
            i % 2 ? 0xffc845 : 0xff6218,
          );
        }
      }
    } else {
      this.craterGroup.visible = false;
    }

    // Persistent luminous plasma entry trails + swept Mach cone ground arrival dust cue.
    for (const trail of sim.trails) {
      const age = sim.tick - trail.impactTick;
      if (age < 0 || age > 75) continue;
      const fade = 1 - age / 75;
      const samples = 18;
      for (let i = 0; i < samples; i++) {
        const u = i / (samples - 1);
        const px = trail.startPos[0] + (trail.endPos[0] - trail.startPos[0]) * u;
        const py = trail.startPos[1] + (trail.endPos[1] - trail.startPos[1]) * u;
        const pz = trail.startPos[2] + (trail.endPos[2] - trail.startPos[2]) * u;
        const rad = (0.28 + 0.55 * u) * fade;
        if (age < 28 && i % 2 === 0) {
          hot.add(px, py, pz, rad * 0.65, rad * 0.65, rad * 0.65, u > 0.6 ? 0xffeb8d : 0xff8a24);
        }
        cloud.add(px, py + age * 0.04, pz, rad * 1.4, rad * 1.1, rad * 1.4, 0x8b7b74);
      }
      // Swept Mach arrival condensation/dust ring sampled on the ground plane.
      if (age <= 40) {
        const tNow = (sim.tick - trail.startTick) / 60;
        const machV = Math.max(trail.speed * 10, 460);
        for (let i = 0; i < 16; i++) {
          const ang = (i / 16) * Math.PI * 2;
          const dist = 4 + age * 0.9;
          const gx = trail.endPos[0] + Math.cos(ang) * dist;
          const gz = trail.endPos[2] + Math.sin(ang) * dist;
          const tArr = machArrivalTime([gx, 0, gz], trail.startPos, trail.dir, trail.length, machV, 340, 0);
          if (Math.abs(tNow - tArr) < 0.25) {
            const s = (1 - age / 40) * 0.9;
            cloud.add(gx, 0.45, gz, s, s * 0.5, s, 0xd8c6b4);
          }
        }
      }
    }

    // Large meteor recovery: inward near-ground dust rush, rising mushroom stem/cap, delayed fiery fallout.
    if (sim.lastSpec?.mushroom && crater) {
      const age = sim.tick - crater.startTick;
      if (age > 12 && age < 320) {
        const t = Math.min(1, (age - 12) / 140);
        const fade = age > 240 ? Math.max(0, 1 - (age - 240) / 80) : 1;
        const stemH = 4 + t * 24;
        // Rising stem column
        for (let i = 0; i < 14; i++) {
          const u = i / 13;
          const y = 1.2 + u * stemH;
          const w = (2.1 - u * 0.55 + Math.sin(u * 6 + sim.tick * 0.08) * 0.25) * fade;
          const a = i * 2.1 + sim.tick * 0.03;
          cloud.add(
            crater.origin[0] + Math.cos(a) * 0.7,
            y,
            crater.origin[2] + Math.sin(a) * 0.7,
            w, w * 1.15, w,
            i % 3 === 0 ? 0x625450 : 0x8c776c,
          );
          if (age < 130 && i < 6) {
            hot.add(crater.origin[0], y, crater.origin[2], w * 0.55, w * 0.7, w * 0.55, 0xff7b22);
          }
        }
        // Expanding mushroom cap
        const capR = (3.5 + t * 11.5) * fade;
        for (let i = 0; i < 20; i++) {
          const a = (i / 20) * Math.PI * 2 + sim.tick * 0.008;
          const r = capR * (0.45 + (i % 3) * 0.28);
          const cy = stemH + 1.5 + Math.cos((i % 3) * 1.1) * 1.8;
          const s = (2.4 + t * 2.2) * fade;
          cloud.add(
            crater.origin[0] + Math.cos(a) * r,
            cy,
            crater.origin[2] + Math.sin(a) * r,
            s * 1.2, s * 0.75, s * 1.2,
            i % 2 ? 0x7c6860 : 0x574c4c,
          );
          if (age < 110 && i % 4 === 0) {
            hot.add(
              crater.origin[0] + Math.cos(a) * r * 0.55,
              cy - 0.6,
              crater.origin[2] + Math.sin(a) * r * 0.55,
              s * 0.45, s * 0.35, s * 0.45,
              0xff9c33,
            );
          }
        }
        // Near-ground inward dust rush during recovery
        if (age > 24 && age < 190) {
          for (let i = 0; i < 16; i++) {
            const a = i * 2.39996;
            const phase = ((age * 0.025 + i * 0.17) % 1);
            const r = crater.radius * (2.8 - phase * 2.0);
            const s = (0.7 + phase * 0.7) * fade;
            cloud.add(
              crater.origin[0] + Math.cos(a) * r,
              0.55 + phase * 1.4,
              crater.origin[2] + Math.sin(a) * r,
              s, s * 0.6, s,
              0x9a8474,
            );
          }
        }
        // Delayed glowing fallout arcing back down
        if (age > 55 && age < 220) {
          for (let i = 0; i < 18; i++) {
            const a = i * 2.39996 + 0.4;
            const cycle = ((age - 55 + i * 9) % 90) / 90;
            const r = crater.radius * (1.2 + (i % 5) * 0.65) + cycle * 6;
            const y = Math.max(0.15, (1 - cycle) * (18 + (i % 4) * 5));
            hot.add(
              crater.origin[0] + Math.cos(a) * r,
              y,
              crater.origin[2] + Math.sin(a) * r,
              0.16, 0.28, 0.16,
              i % 2 ? 0xffae34 : 0xff5a1a,
            );
          }
        }
      }
    }

    for (const batch of [hot,cloud,rocks]) batch.update();
  }
}
