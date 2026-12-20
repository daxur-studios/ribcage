// Rendering only. A centre slice through the live grid and a bounded
// spray of tracers emitted by actual erosion rows at physics ticks.
import * as T from 'three/webgpu';
import type { ExhaustSite } from '../src/exhaust-site.ts';

export function exhaustView(scene:T.Scene,profile:HTMLCanvasElement) {
  const ctx=profile.getContext('2d')!;
  const insert=new T.PlaneGeometry(3,3,12,12);
  insert.rotateX(-Math.PI/2);
  const colors=new T.BufferAttribute(new Float32Array(13*13*3),3);
  insert.setAttribute('color',colors);
  const bed=new T.Mesh(insert,new T.MeshStandardMaterial({vertexColors:true}));
  const base=new T.Color(),shade=new T.Color(),deep=new T.Color(0x613c26);
  const count=480;
  const spray=new T.InstancedMesh(new T.IcosahedronGeometry(.042),
    new T.MeshBasicMaterial({color:0xffd994}),count);
  spray.frustumCulled=false;
  scene.add(bed,spray);
  const grains=Array.from({length:count},()=>({x:0,z:0,y:0,dx:0,dz:0,up:0,born:-100}));
  let next=0,owed=0;
  const grain=new T.Object3D();
  function emit(s:ExhaustSite,tick:number) {
    for (const row of s.rows) {
      owed+=row.mass*4;
      while (owed>=1) {
        owed--;
        const g=grains[next++%count],a=next*2.4;
        const x=row.point.x+.36*Math.sin(a),z=row.point.z+.36*Math.cos(a);
        const direction=Math.hypot(row.throw.x,row.throw.z)>.01 ? row.throw : {x,z};
        const speed=(3+next%7)/Math.max(.01,Math.hypot(direction.x,direction.z));
        Object.assign(g,{x,z,y:row.point.y,dx:direction.x*speed,dz:direction.z*speed,up:1.4+(next%9)*.24,born:tick});
      }
    }
  }
  function draw(s:ExhaustSite,tick:number,barriers:boolean) {
    if (!tick) {
      next=owed=0;
      for (const g of grains) g.born=-100;
    }
    const sand=s.surface==='Sand';
    base.setHex(sand?0xe8b774:0x708c9c);
    const p=insert.getAttribute('position');
    const height=(x:number,z:number)=>s.patch.heights[58+x+128*(58+z)];
    for (let j=0;j<=12;j++) for (let i=0;i<=12;i++) {
      const k=i+j*13,h=height(i,j);
      p.setY(k,h+.003);
      shade.copy(base).lerp(deep,Math.min(1,-10*h));
      colors.setXYZ(k,shade.r,shade.g,shade.b);
    }
    colors.needsUpdate=true;
    p.needsUpdate=true;
    insert.computeVertexNormals();
    spray.count=0;
    for (const g of grains) {
      const age=(tick-g.born)/60,y=g.y+.09+age*(g.up-4.905*age);
      if (y<0 || age>.85) continue;
      const x=g.x+g.dx*age;
      if (barriers && Math.abs(x)>2.81) {
        const hit=(Math.sign(x)*2.81-g.x)/g.dx;
        if (Math.abs(g.z+hit*g.dz)<2.1) continue;
      }
      grain.position.set(x,y,g.z+g.dz*age);
      grain.scale.setScalar(1.2-age);
      grain.updateMatrix();
      spray.setMatrixAt(spray.count++,grain.matrix);
    }
    spray.instanceMatrix.needsUpdate=true;

    ctx.fillStyle='#203a4b';
    ctx.fillRect(0,0,360,144);
    ctx.beginPath();
    for (let i=0;i<=12;i++) ctx.lineTo(30*i,24-1200*height(i,6));
    ctx.lineTo(360,144);
    ctx.lineTo(0,144);
    ctx.fillStyle=sand?'#c18f57':'#708c9c';
    ctx.fill();
    ctx.strokeStyle='#ffdaa0';
    ctx.lineWidth=4;
    ctx.stroke();
    ctx.fillStyle='#fffc';
    for (let i=0;i<360;i+=12) ctx.fillRect(i,23,6,2);
  }
  return {bed,spray,emit,draw};
}
