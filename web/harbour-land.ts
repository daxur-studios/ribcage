import * as T from 'three/webgpu';
import type { Body, Harbour } from '../src/harbour-scene.ts';

const cube = new T.BoxGeometry();
const ball = new T.SphereGeometry(1,24,12);
const materials = new Map<number,T.MeshStandardMaterial>();
function solid(parent:T.Object3D, geo:T.BufferGeometry, colour:number, x:number,y:number,z:number,w:number,h:number,d:number) {
  if (!materials.has(colour)) materials.set(colour,new T.MeshStandardMaterial({color:colour,flatShading:true}));
  const mesh = new T.Mesh(geo,materials.get(colour));
  mesh.position.set(x,y,z);
  mesh.scale.set(w,h,d);
  parent.add(mesh);
  return mesh;
}
const box = (p:T.Object3D,...args:[number,number,number,number,number,number,number]) => solid(p,cube,...args);
const cream = 0xfff3d3, navy = 0x17354a, red = 0xe64224;

export function skyline(scene:T.Scene) {
  const hill = new T.ConeGeometry(1,1,9);
  for (let i=-12;i<=12;i++) {
    const h = 30+24*Math.cos(3*i)+27*Math.cos(.7*i)**2;
    solid(scene,hill,0x507688,i*31,h/2-4,-226,88,h,63);
    if (h>54) solid(scene,hill,cream,i*31,h*.88-4,-226,22,h*.25,16);
  }
  box(scene,0x3f6462,0,-1,-118,580,6,34);
  for (let i=-23;i<=23;i++) {
    if (i>=-8 && i<=-5) continue;
    const h=6+Math.abs(Math.sin(i*4.2+1))*17+(i===2?22:0);
    const x=i*6,z=-113+7*Math.cos(3*i);
    box(scene,i%2?0x506978:0x31576a,x,h/2,z,5.8,h,7);
    box(scene,0x254150,x,h,z,3,2,4);
    for (let j=3;j<h;j+=4) box(scene,j%3?0x92b8b8:0xffcf88,x,j,z+3.55,4,.65,.1);
  }
  // A miniature observation tower across the bay.
  for (const s of [-1,1]) box(scene,cream,-40+s*1.7,17,-105,1,32,1).rotation.z=s*.08;
  box(scene,cream,-40,22,-105,.7,44,.7);
  solid(scene,ball,cream,-40,33,-105,6,1.8,6);
  solid(scene,ball,navy,-40,33.6,-105,5.6,1.25,5.6);
  solid(scene,ball,red,-40,34.5,-105,4,.8,4);
  box(scene,red,-40,44,-105,.35,4,.35);
}

export function street(group:T.Group, roofs:Body[]) {
  box(group,0x739368,0,-2.04,60,500,4,148);
  box(group,0x556170,0,-.02,0,500,.05,7.2);
  for (let i=-12;i<=12;i++) box(group,cream,i*4,.018,0,2,.015,.12);
  for (const z of [-4,4]) box(group,0xbdbdb0,0,.05,z,500,.12,.9);
  for (const {origin:[x,,z]} of roofs) {
    box(group,0x536e55,x+.38,.016,z-.42,7.65,.02,5.8);
    box(group,0xdad2bd,x,.014,z+2.98,1.6,.02,.93);
    for (const s of [-1,1]) box(group,0x325d47,x+3.96,.46,z+s*1.28,.68,.9,2.57);
  }
  const pine = new T.ConeGeometry(1,1,7);
  for (let i=-11;i<=11;i++) {
    const x=i*5, z=Math.abs(x)<25 ? -11.7 : -5+(i%5)*2;
    const h=3+Math.sin(i*2)*1.1;
    box(group,0x6c5141,x,.9,z,.35,1.8,.35);
    for (let j=0;j<2;j++) solid(group,pine,j?0x2e6554:0x17493f,x,1+h*.43+j*h*.4,z,1.35-j*.35,h,1.35-j*.35);
  }
  roofs.forEach(({origin:[x,,z]}) => {
    box(group,0x584839,x,.12,z,6.9,.24,5);
  });
}

function wall(g:T.Group,x:number,z:number) {
  const plot=Math.round(x/10), paint=[0xefbc63,0xd6efe5,0x82bab9,0xe28a65,0xe6dec4][plot+2];
  const side=Math.abs(x-plot*10)>1;
  box(g,paint,0,0,0,side?.3:7,3.4,side?4.4:.3);
  if (side) return;
  const sign=Math.sign(z-Math.sign(z)*7);
  if (sign>0) box(g,navy,0,-.6,.16,1.05,2.2,.1);
  for (const dx of [-2,2]) {
    box(g,cream,dx,.1,sign*.17,1.65,1.48,.15);
    box(g,navy,dx,.1,sign*.25,1.42,1.25,.1);
    box(g,cream,dx,.1,sign*.32,.08,1.25,.06);
  }
}

export function model(parent:T.Group, body:Body) {
  const g = new T.Group();
  parent.add(g);
  const [x,,z]=body.origin;
  if (body.kind==='wall') {
    wall(g,x,z);
  } else if (body.kind==='roof') {
    if (body.ties.length) for (const s of [-1,1]) {
      for (const [a,c] of [[x+s*3.35,z],[x,z+s*2.35]]) {
        const fixed=new T.Group();
        fixed.position.set(a,1.7,c);
        wall(fixed,a,c);
        parent.add(fixed);
      }
    }
    for (const side of [-1,1]) {
      const panel=box(g,body.reinforced?0x107073:0xe75327,0,.55,side*1.38,7.45,.23,3.1);
      panel.rotation.x=side*.42;
    }
    box(g,0x654336,0,0,0,7.3,.19,5.4);
    box(g,cream,-2.2,1.15,-.9,.6,1.2,.7);
  } else if (body.kind==='car') {
    const paint=body.origin[0]===0 ? 0xff5026 : 0xffc342;
    box(g,paint,0,-.12,0,4.18,.69,1.86);
    box(g,navy,-.16,.44,0,2.36,.68,1.64);
    box(g,paint,-.16,.8,0,2.36,.12,1.72);
    for (const s of [-1,1]) {
      box(g,cream,2.1,-.02,s*.58,.06,.22,.44);
      for (const x of [-1.37,1.37]) solid(g,ball,0x122030,x,-.46,s*.86,.37,.37,.2);
    }
  } else if (body.kind==='boat') {
    box(g,navy,0,-.1,0,4,.38,1.6);
    box(g,cream,0,.18,0,4,.2,1.62);
    box(g,red,0,.1,0,4.02,.08,1.65);
    box(g,navy,0,-.85,0,.9,1,.1);
    for (const s of [-1,1]) {
      box(g,0xa76a3c,0,.33,s*.74,4,.16,.095);
      box(g,navy,-.52,.35,s*.53,1.85,.11,.22);
      solid(g,ball,cream,-.9,.18,s*.84,.13,.19,.12);
    }
    for (const x of [-1.45,-.7,.07]) box(g,0xca8a48,x,.43,0,.26,.07,1.3);
    box(g,navy,-2.05,.1,0,.15,.87,.1);
    const mast = new T.Group();
    mast.rotation.y=.963;
    g.add(mast);
    box(mast,navy,.99,2.18,0,.07,4,.07);
    box(mast,navy,0,.79,0,2.25,.08,.08);
    box(mast,red,.69,4.08,0,.58,.2,.03);
    for (let i=0;i<10;i++) {
      const sail=box(mast,i===2||i===3?red:i===4?0xffb344:cream,-.9+i*.2,2.31,.22*Math.sin(i*.35),.238,3,.06);
      sail.rotation.y=-.38*Math.cos(i*.35);
    }
  } else {
    solid(g,ball,cream,0,0,0,12,4.5,4.5);
    solid(g,ball,red,0,0,0,12.08,1.05,4.62);
    box(g,navy,0,-4.6,0,5,1.7,2.4);
    for (const s of [-1,1]) {
      box(g,red,-9,s*2.2,0,3.5,4,.25).rotation.z=s*.44;
      box(g,red,-9,0,s*2.2,3.5,.25,4);
      for (let i=-2;i<=2;i++) box(g,0x93d6e0,i*.86,-4.77,s*1.22,.65,.55,.1);
    }
  }
  const v=(i:number,h:Harbour)=>new T.Vector3().fromArray(h.p,3*(body.start+i));
  return (h:Harbour) => {
    g.position.set(...h.centreOf(body));
    if (body.start<0) return;
    const x=v(1,h).sub(v(0,h)).normalize();
    const y=v(2,h).sub(v(0,h)).cross(x).normalize();
    g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x,y,x.clone().cross(y)));
  };
}
