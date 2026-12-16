import * as T from 'three/webgpu';
import { RADIUS, type Station } from '../src/station-scene.ts';

const cube = new T.BoxGeometry();
const ball = new T.SphereGeometry(0.5, 20, 14);
const shell = 0xdee8f0, slate = 0x344b67, navy = 0x16253b, orange = 0xff822a, ice = 0x8de6ff;
const paint = new Map<number, T.Material>();
function part(parent: T.Object3D, x: number, y: number, z: number, w: number, h: number, d: number,
  color: number, geometry: T.BufferGeometry = cube) {
  if (!paint.has(color)) paint.set(color, color === ice ? new T.MeshBasicMaterial({ color }) :
    new T.MeshStandardMaterial({ color, roughness: 0.68, metalness: 0.14 }));
  const m = new T.Mesh(geometry, paint.get(color)!);
  m.position.set(x,y,z);
  m.scale.set(w,h,d);
  m.castShadow = m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** Batch the fixed architecture once in ring coordinates. */
function structure() {
  const g = new T.Group();
  // Cut away only the camera-facing half in the close view. Keep the
  // inhabited facet visible even when the camera passes over its neighbours.
  function section() {
    const shell = new T.Group();
    const blocks = new T.InstancedMesh(cube, new T.MeshStandardMaterial({ roughness: 0.73 }), 1000);
    const lights = new T.InstancedMesh(cube, new T.MeshBasicMaterial(), 320);
    blocks.castShadow = blocks.receiveShadow = true;
    blocks.count = lights.count = 0;
    shell.add(blocks, lights);
    g.add(shell);
    return {shell, blocks, lights};
  }
  const left = section(), right = section(), centre = section();
  let current = centre;
  const m = new T.Object3D(), tint = new T.Color(), frame = new T.Matrix4();
  function box(x:number, y:number, z:number, w:number, h:number, d:number, colour:number, angle = 0) {
    const batch = colour === ice ? current.lights : current.blocks;
    m.position.set(x,y,z);
    m.rotation.z = angle;
    m.scale.set(w,h,d);
    m.updateMatrix();
    batch.setMatrixAt(batch.count, m.matrix.premultiply(frame));
    batch.setColorAt(batch.count++, tint.setHex(colour));
  }
  const width = 2 * RADIUS * Math.tan(Math.PI/16);
  for (let i = 0; i < 16; i++) {
    current = i===0 || i===8 ? centre : i<8 ? right : left;
    frame.makeRotationZ(i * Math.PI/8).multiply(new T.Matrix4().makeTranslation(0,-RADIUS,0));
    const trim = i === 0 ? orange : i % 4 === 0 ? 0x438bb9 : slate;
    box(0,-0.75,0,width+0.18,1.44,16,navy);
    box(0,-1.41,0,width+0.4,0.35,15.3,slate);
    for (const sign of [-1,1]) {
      box(0,-1.63,sign*5.4,width+0.3,0.12,0.45,i===0?orange:shell);
      box(0,-1.63,sign*2.3,width-0.6,0.12,3.3,navy);
      for (let j=-2;j<=2;j++) box(1.7*j,-1.71,sign*2.3,1.55,0.08,2.92,i===0?orange:slate);
      box(0,-0.8,sign*8,width,1.28,0.25,trim);
      box(0,-0.78,sign*8.15,width-0.9,0.43,0.09,navy);
      for (let j=-3;j<=3;j++) box(j,-0.78,sign*8.21,0.72,0.19,0.06,ice);
      box(0,-0.2,sign*8.08,width,0.34,0.32,shell);
      box(0,0.08,sign*7.8,width,0.16,0.22,trim);
      box(sign*(width/2-0.16),-0.01,0,0.2,0.06,15.6,slate);
      box(sign*(width/2-0.16),0.025,0,0.045,0.02,15,ice);
    }
    if (i !== 0) {
      box(0,-0.03,0,width-0.38,0.06,15.8,0x697e96);
      for (const side of [-1,1]) {
        const z = side*5.2;
        box(0,0.92,z,7.6,1.84,4,slate);
        box(0,1.92,z,7.8,0.22,4.2,shell);
        box(0,0.38,z,7.8,0.4,4.1,trim);
        for(const k of [-1,1]) {
          box(k*3.81,1.27,z,0.04,0.55,3.8,navy);
          for(let l=-2;l<=2;l++) box(k*3.84,1.27,z+l*0.7,0.025,0.28,0.52,ice);
        }
      }
      if (i % 4 === 2) {
        for (const z of [-5,5]) {
          box(0,12,z,1.05,21,1.2,shell);
          box(0,12,z+Math.sign(z)*0.64,0.6,21,0.14,slate);
          for (let k=0;k<5;k++) box(0,4+4*k,z,1.25,0.4,1.58,trim);
        }
      }
      continue;
    }
    // The walking lane, recessed tie-down tracks and painted cargo bays.
    for (let j=-4;j<4;j++) {
      for (let k=-2;k<=2;k++) {
        box(k*1.81,-0.042,2*j+1,1.79,0.084,1.975,k===0?0x879db4:0x4f6580);
      }
      for (const s of [-1,1]) {
        box(s*1.12,0.006,2*j+1,0.09,0.01,1.97,orange);
        box(s*3.82,0.006,2*j+1,0.24,0.01,1.96,navy);
        box(s*3.82,0.013,2*j+1,0.09,0.008,1.45,ice);
        box(s*0.7,0.008,2*j+1,0.06,0.01,0.29,shell);
      }
    }
    for (const s of [-1,1]) {
      for (const z of [-4,0,4]) for (const a of [-1,1]) for (const b of [-1,1]) {
        box(s*2.45+a*0.7,0.014,z+b*0.56,0.05,0.02,0.32,shell);
        box(s*2.45+a*0.56,0.014,z+b*0.7,0.32,0.02,0.05,shell);
      }
      for(let j=-2;j<=2;j++) box(j*2.15,0.53,s*7.8,0.09,1.05,0.09,slate);
      box(0,1.04,s*7.8,8.7,0.08,0.08,orange);
      box(0,0.54,s*7.8,8.7,0.04,0.04,shell);
    }
  }
  const drum = new T.CylinderGeometry(1,1,1,40);
  function hub(r:number, length:number, z:number, color:number) {
    part(g,0,0,z,r,length,r,color,drum).rotation.x = Math.PI/2;
  }
  hub(3.2,19,0,shell);
  for (const s of [-1,1]) {
    hub(3.6,2,s*5,slate);
    hub(3.3,0.5,s*8,orange);
    hub(2.65,1,s*9.6,navy);
    hub(2.1,0.25,s*10.15,ice);
    hub(1.82,0.28,s*10.32,slate);
  }
  return { ring:g, cutaway(cameraX:number) {
    left.shell.visible = cameraX >= -1;
    right.shell.visible = cameraX <= 1;
  }};
}

function cargo(parent: T.Object3D) {
  const g = new T.Group();
  parent.add(g);
  part(g,0,0,0,0.78,0.76,0.78,0xb4c6d5);
  const strip = new T.MeshBasicMaterial();
  for (const s of [-1,1]) {
    part(g,0,s*0.31,0,0.82,0.1,0.82,navy);
    part(g,s*0.22,0,0,0.085,0.82,0.8,slate);
    part(g,s*0.394,0,0,0.02,0.27,0.48,navy);
    part(g,s*0.407,0,0,0.018,0.13,0.36,ice).material = strip;
    part(g,0,0,s*0.4,0.26,0.13,0.016,ice).material = strip;
  }
  part(g,0,0.39,0,0.26,0.025,0.48,ice).material = strip;
  return {g,strip};
}

const at = (p: Float64Array, i: number) => new T.Vector3().fromArray(p,3*i);
function pose(g:T.Object3D, p:Float64Array, first:number, foot=false) {
  const a = at(p,first);
  const x = at(p,first+1).sub(a).normalize();
  const second = at(p,first+2).sub(a).normalize();
  const y = foot ? second.cross(x).normalize() : second;
  g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x,y,x.clone().cross(y)));
  g.position.copy(a).lerp(at(p,first+(foot?3:7)),0.5);
}

/** The suit follows the existing walker's rigid segments and actual hinge nodes. */
export function walkerModel(deck: T.Object3D) {
  const suit = new T.Group();
  deck.add(suit);
  part(suit,0,0,0,0.44,0.61,0.33,orange);
  part(suit,0,0.05,-0.2,0.36,0.52,0.18,shell);
  part(suit,0,-0.22,0,0.47,0.1,0.35,navy);
  part(suit,0,0.12,0.17,0.32,0.18,0.04,shell);
  part(suit,0,0.46,0,0.43,0.43,0.43,shell,ball);
  part(suit,0,0.47,0.085,0.42,0.29,0.32,navy,ball);
  part(suit,0,0.515,0.227,0.2,0.03,0.035,ice,ball);
  const boots = [0,1].map(()=>part(deck,0,0,0,0.18,0.1,0.32,navy));
  const limbs = Array.from({length:8},(_,i)=>part(deck,0,0,0,0.15,1,0.15,i%2?shell:orange));
  const joints = Array.from({length:12},()=>part(deck,0,0,0,0.18,0.18,0.18,navy,ball));
  // The joint centres give the length axis but leave roll unconstrained.
  // Use the hinge pins on this segment for its transverse axis, including
  // when the limb hangs vertically or the walker turns around.
  const basis = new T.Matrix4();
  const x = new T.Vector3(), y = new T.Vector3(), z = new T.Vector3();
  function limb(i:number, a:T.Vector3, b:T.Vector3, p:Float64Array, pin:number, reversed=false) {
    const m = limbs[i];
    m.position.copy(a).lerp(b,0.5);
    m.scale.y = y.subVectors(a,b).length();
    y.normalize();
    x.fromArray(p,3*pin).sub(z.fromArray(p,3*(pin+1)));
    if (reversed) x.negate();
    z.crossVectors(x,y).normalize();
    x.crossVectors(y,z);
    m.quaternion.setFromRotationMatrix(basis.makeBasis(x,y,z));
  }
  return {limbs, update(p: Float64Array, w: Station['walker']) {
    pose(suit,p,w.torso[0]);
    const joint = (i:number) => at(p,i).lerp(at(p,i+1),0.5);
    for(let i=0;i<2;i++) {
      const h = w.torso[0]+16+18*i;
      const arm = w.armHinges[i];
      const points = [joint(h+3),joint(h+6),joint(h+15),joint(arm.shoulder+3),joint(arm.elbow),at(p,w.hands[i])];
      points.forEach((v,j)=>joints[i*6+j].position.copy(v));
      limb(i*2,points[0],points[1],p,h+3);
      // The knee is built with the opposite pin order to hip and elbow.
      limb(i*2+1,joint(h+9),joint(h+12),p,h+9,true);
      limb(4+i*2,points[3],points[4],p,arm.shoulder+3);
      limb(5+i*2,joint(arm.elbow+3),points[5],p,arm.elbow+3);
      pose(boots[i],p,w.feet[4*i],true);
    }
  }};
}

export function stationModel() {
  const {ring,cutaway} = structure();
  const deck = new T.Group();
  deck.position.y = -RADIUS;
  ring.add(deck);
  const crates = Array.from({length:6},()=>cargo(deck));
  // A short trail through the measured centre of the tossed crate, in deck
  // coordinates. Sample on physics ticks so the path is independent of FPS.
  const trail = new T.InstancedMesh(ball,new T.MeshBasicMaterial({color:0xffbd68}),48);
  trail.count = 0;
  trail.frustumCulled = false;
  deck.add(trail);
  let launch = -Infinity;
  const {limbs, update} = walkerModel(deck);
  return {ring,cutaway,limbs,
    trace(tick:number) {
      launch = tick;
      trail.count = 0;
    },
    sample(sim:Station) {
      const age = sim.tick-launch;
      if (age > 160 || age <= 0) {
        trail.count = 0;
        launch = -Infinity;
      } else if (age <= 96 && age%2 === 0 && !sim.parked[0]) {
        const i = sim.cargo[0];
        const c = at(sim.positions,i).lerp(at(sim.positions,i+7),0.5);
        trail.setMatrixAt(trail.count++,new T.Matrix4().makeScale(0.045,0.045,0.045).setPosition(c));
        trail.instanceMatrix.needsUpdate = true;
      }
    },
    update(sim:Station) {
    const p = sim.positions, w = sim.walker;
    crates.forEach(({g,strip},i)=>{
      pose(g,p,sim.cargo[i]);
      strip.color.setHex(sim.parked[i]?0x46ffe2:0xff9d37);
    });
    update(p, w);
  }};
}
