import * as T from 'three/webgpu';
import type {Piece, Village} from './valley-village.ts';

// All the trim rides with its own section. Batch by geometry, including
// wheels and branches, so the village adds just three visible draw calls.
export function villageView(scene:T.Scene, pieces:Piece[], scale:number) {
  const trim:{piece:Piece; shape:number; local:T.Matrix4; color:number}[]=[];
  const pose=new T.Object3D();
  for(const [index,piece] of pieces.entries()) {
    const {kind,color}=piece, h=piece.h/scale;
    function add(x:number,y:number,z:number,w:number,height:number,d:number,
                 paint:number,shape=0,rz=0,rx=0) {
      pose.position.set(x*scale,y*scale,z*scale);
      pose.rotation.set(rx,0,rz);
      pose.scale.set(w*scale,height*scale,d*scale);
      pose.updateMatrix();
      trim.push({piece,shape,local:pose.matrix.clone(),color:paint});
    }
    const dark=0x263a42, glass=0x375470, cream=0xffecd2;
    if(kind==='wall') {
      const side=pieces[index+1].kind==='roof' ? 1 : -1;
      add(0,0,0,1.99,3,4.98,color);
      add(0,-1.52,0,2,.83,5.02,0x77685e);
      // Exposed roof joists and interior framing when the house comes apart.
      for(const z of [-2,-1,0,1,2]) {
        add(0,1.5,z,2,.14,.15,0x845338);
        add(-side*.99,0,z,.12,3,.15,0x845338);
      }
      for(const s of [-1,1]) {
        add(0,.16,s*2.5,1.16,1.33,.08,cream);
        add(0,.16,s*2.55,.95,1.1,.07,glass);
        add(0,.16,s*2.6,.07,1.11,.04,cream);
        add(side,.22,s*1.42,.08,1.19,1.04,cream);
        add(side*1.05,.22,s*1.42,.08,.98,.88,glass);
      }
      add(side,-.34,0,.09,2.32,1.01,0x814632);
      add(side*1.11,-.46,-.27,.12,.12,.12,0xffdd79);
    } else if(kind==='roof') {
      for(const s of [-1,1]) {
        add(s*1.12,0,0,2.68,.24,5.54,color,0,-s*.49);
        add(s*1.09,-.2,0,2.6,.17,5.58,cream,0,-s*.49);
      }
      add(0,-.32,0,2.25,.77,4.98,0x8d4b33);
      add(0,.6,0,.27,.28,5.62,0x703735);
      add(-.94,.52,-1.54,.55,1.25,.65,0x68564b);
      add(-.94,1.17,-1.54,.71,.2,.79,cream);
    } else if(kind==='pine') {
      add(0,-h*.13,0,.23,h*.76,.23,0x70442c,1);
      add(0,-h*.01,0,h*.24,h*.57,h*.24,0x174b39,2);
      add(0,h*.19,0,h*.19,h*.52,h*.19,color,2);
      add(0,h*.36,0,h*.135,h*.37,h*.135,0x499354,2);
    } else {
      add(0,-.12,0,3.88,.69,1.84,color);
      add(-.24,.4,0,2.13,.6,1.65,dark);
      add(-.24,.75,0,2.19,.13,1.71,color);
      for(const s of [-1,1]) {
        add(-.24,.41,s*.82,.15,.6,.09,color);
        add(s*1.94,-.28,0,.11,.18,1.9,0x4d5252);
        add(1.96,.03,s*.61,.07,.17,.4,0xffedb3);
        add(-1.96,.03,s*.61,.07,.2,.37,0x951721);
        for(const x of [-1.23,1.23]) {
          add(x,-.47,s*.89,.37,.29,.37,0x25282b,1,0,Math.PI/2);
          add(x,-.47,s*1.04,.18,.04,.18,cream,1,0,Math.PI/2);
        }
      }
    }
  }
  const paint=new T.MeshStandardMaterial({flatShading:true});
  const groups=[new T.BoxGeometry(),new T.CylinderGeometry(1,1,1,10),new T.ConeGeometry(1,1,8)]
    .map((geometry,i)=>{
      const parts=trim.filter(t=>t.shape===i);
      const mesh=new T.InstancedMesh(geometry,paint,parts.length);
      mesh.frustumCulled=false;
      mesh.castShadow=mesh.receiveShadow=true;
      parts.forEach((t,j)=>mesh.setColorAt(j,new T.Color(t.color)));
      scene.add(mesh);
      return {mesh,parts};
    });
  const transforms=new Map(pieces.map(p=>[p,new T.Matrix4()]));
  const origin=new T.Vector3(), x=new T.Vector3(), y=x.clone(), z=x.clone(), matrix=new T.Matrix4();
  return (v:Village)=>{
    for(const [p,m] of transforms) {
      if(p.first<0) {m.makeTranslation(p.x,p.y,p.z);continue;}
      const a=v.positions, k=p.first*3;
      origin.fromArray(a,k);
      x.fromArray(a,k+3).sub(origin).normalize();
      y.fromArray(a,k+6).sub(origin).normalize();
      z.fromArray(a,k+12).sub(origin).normalize();
      m.makeBasis(x,y,z).setPosition(origin.lerp(pose.position.fromArray(a,k+21),.5));
    }
    for(const {mesh,parts} of groups) {
      parts.forEach(({piece,local},i)=>mesh.setMatrixAt(i,matrix.multiplyMatrices(transforms.get(piece)!,local)));
      mesh.instanceMatrix.needsUpdate=true;
    }
  };
}
