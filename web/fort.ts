/** Masonry facing, arrow loops, cornices and battlements are baked into
 * their supporting solid. No per-stone meshes or physics objects. */
import * as T from 'three/webgpu';
import type { Member, Vec } from '../src/structures.ts';
import type { Fragment } from '../src/fracture.ts';

const limestone = [0xd0c9aa,0xc6c2a5,0xdad2b8,0xd6d1b8,0xcfc9b0,0xd8d3bb];
const foot = [0x898474,0xa89c81,0xa99e8a,0x928a78,0x9e937d];
const cream = 0xe4ddbf, slate = 0x4b5256, iron = 0x333c41, gold = 0xe0aa53;
const box = new T.BoxGeometry();

// Trace the visible fracture edges starting at the lip of a crater. Only
// standing chips get a dark fissure. Rebuild once per change of ownership.
export function fissures(parts:Member[], fragments:Fragment[]) {
  const lips=new Set<Vec>(), pos:number[]=[];
  for (const f of fragments) if (!f.anchored)
    for (const v of f.shape.vertices) lips.add(v);
  for (const f of fragments) {
    const p=parts[f.parent];
    if (!f.anchored || p.role!=='wall') continue;
    const d=p.size[0]>p.size[2] ? 2 : 0, k=2-d;
    for (const {loop,interior} of f.shape.faces) {
      if (interior || !loop.every(v=>v[d]===loop[0][d])) continue;
      for (let i=0;i<loop.length;i++) {
        let a=loop[i], b=loop[(i+1)%loop.length];
        if (!lips.has(a)) [a,b]=[b,a];
        if (!lips.has(a) || lips.has(b)) continue;
        // Skip the rectangular perimeter of the original solid.
        if ([k,1].some(j=>a[j]===b[j] && Math.abs(a[j])===p.size[j]/2)) continue;
        const dx=b[k]-a[k], dy=b[1]-a[1], length=Math.hypot(dx,dy);
        if (length<.12) continue;
        const steps=Math.ceil(length/.13);
        const point=(t:number,w:number)=>{
          const v=p.center.slice();
          v[k]+=a[k]+dx*t-dy*w/length;
          v[1]+=a[1]+dy*t+dx*w/length;
          v[d]+=a[d]+Math.sign(a[d])*.002;
          return v;
        };
        let left=point(0,-.023), right=point(0,.023);
        for (let j=1;j<=steps;j++) {
          const t=j/steps, width=.023*(1-t);
          const kink=(j%2 ? .014 : -.009)*(1-t);
          const l=point(t,kink-width), r=point(t,kink+width);
          pos.push(...left,...right,...l,...l,...right,...r);
          left=l; right=r;
        }
      }
    }
  }
  return new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(pos,3));
}

// Follow the original courses across cuts without attaching a second
// decorative mesh to every shard. Reserve the last cell for cut stone.
export function brokenMasonry(weather:T.DataTexture) {
  const cell=256, size=2*cell;
  const pixels=new Uint8Array(size*size*4).fill(255), color=new T.Color();
  const grain=weather.image;
  for (let rows=3;rows<=6;rows++) {
    const k=rows-3, palette=rows===3 ? foot : limestone;
    for (let y=0;y<cell;y++) for (let x=0;x<cell;x++) {
      const b=y*rows/cell, a=x*3/cell+.5*(Math.floor(b)%2);
      const noise=grain.data![4*(Math.floor(y*grain.height/cell)*grain.width+Math.floor(x*grain.width/cell))]/255;
      color.setHex(rows===6 ? 0xffffff : palette[(Math.floor(a)*7+Math.floor(b)*3+1)%palette.length]);
      const light=rows===6 ? noise*noise : b%1<.035 || a%1<.017 ? .46 : noise;
      const n=4*((Math.floor(k/2)*cell+y)*size+(k%2)*cell+x);
      pixels[n]=255*color.r*light;
      pixels[n+1]=255*color.g*light;
      pixels[n+2]=255*color.b*light;
    }
  }
  const map=new T.DataTexture(pixels,size,size);
  map.magFilter=T.LinearFilter;
  map.minFilter=T.LinearMipmapLinearFilter;
  map.generateMipmaps=true;
  map.needsUpdate=true;
  function uv(p:Member,v:Vec,output:number[],facing:boolean) {
    if (!facing) {
      output.push(.75+.23*(v[0]/p.size[0]+v[2]/p.size[2]),.75+.23*(v[1]/p.size[1]+.5*v[2]/p.size[2]));
      return;
    }
    const k=Math.round(p.size[1]/.49)-3, axis=p.size[0]>p.size[2] ? 0 : 2;
    output.push((k%2+.5+.99*v[axis]/p.size[axis])/2,(Math.floor(k/2)+.5+.99*v[1]/p.size[1])/2);
  }
  return {map,uv};
}

export function fortPiece(p:Member) {
  const [cx,cy,cz]=p.center, [w,h,d]=p.size;
  const pos:number[]=[], colors:number[]=[], uv:number[]=[], indices:number[]=[];
  const color=new T.Color(), point=new T.Vector3(), matrix=new T.Matrix4();
  let seed=Math.round(cx*173+cy*137+cz*257);
  const pick=(a:number[])=>a[((seed=Math.imul(seed,1664525)+1013904223)>>>0)%a.length];
  function vertex(x:number,y:number,z:number) {
    pos.push(x,y,z);
    const shade=Math.min(1,.52+Math.max(0,cy+y)*.32);
    colors.push(color.r*shade,color.g*shade,color.b*shade);
    uv.push((cx+x+.6*(cz+z))*.42,(cy+y+.35*(cz+z))*.42);
  }
  const v=p.solid!.vertices;
  for (const {loop} of p.solid!.faces) {
    const top=loop.every(a=>a[1]===h/2);
    color.setHex(p.role==='gate' ? 0x35251f : p.material==='wood' ? (p.role==='joist' ? 0x724127 : 0x543829)
      : top ? 0x898a83 : 0xa5a18f);
    const n=pos.length/3;
    for (const a of loop) vertex(...a);
    indices.push(n,n+1,n+2,n,n+2,n+3);
  }

  function block(tint:number,x:number,y:number,z:number,a:number,b:number,c:number,angle=0,tilt=0) {
    const first=pos.length/3, attr=box.attributes.position;
    color.setHex(tint);
    matrix.makeRotationFromEuler(new T.Euler(0,angle,tilt,'YXZ')).scale(new T.Vector3(a,b,c)).setPosition(x,y,z);
    for (let i=0;i<attr.count;i++) {
      point.fromBufferAttribute(attr,i).applyMatrix4(matrix);
      vertex(point.x,point.y,point.z);
    }
    for (const j of box.index!.array) indices.push(first+j);
  }
  const base=cy-h/2, cap=p.role==='parapet' || base>7.6;
  const bastion=p.role==='bastion', tower=p.role==='tower';
  const bridge=p.role==='parapet' && d>4;
  // Walk each exterior edge in order. The local positive Z axis points
  // outwards, even on the diagonal facets of the bastions.
  function facing(a:Vec,b:Vec,front:boolean) {
    const dx=b[0]-a[0], dz=b[2]-a[2], length=Math.hypot(dx,dz);
    const u=dx/length, t=dz/length;
    function strip(tint:number,x:number,y:number,z:number,W:number,H:number,D:number,tilt=0) {
      block(tint,a[0]+u*x-t*z,y-h/2,a[2]+t*x+u*z,W,H,D,-Math.atan2(t,u),tilt);
    }
    const mid=length/2;
    if (p.role==='gate') {
      const boards=Math.ceil(length/.24);
      for (let i=0;i<boards;i++) {
        const x=(i+.5)*length/boards;
        const high=h+(front?1:-1)*p.rises![1]*(x/length-.5);
        strip(pick([0x794327,0x814727,0x955632]),x,high/2,.012,length/boards-.014,high,.04);
      }
      for (const y of [.35,1.42,2.85]) {
        strip(iron,mid,y,.055,length,.18,.08);
        strip(gold,mid,y,.11,.075,.075,.04);
      }
      if (Math.abs(cx)<.5) {
        const side=Math.sign(cx)*(front?1:-1);
        strip(iron,mid-side*(mid-.09),h/2,.075,.12,h,.07);
        strip(gold,mid-side*.06,1.83,.09,.18,.28,.08);
      }
      return;
    }
    if (p.role==='arch') {
      const rise=p.rises![0]*(front?1:-1);
      const angle=Math.atan2(rise,length);
      const width=Math.hypot(length,rise);
      const course=Math.ceil(width/.51);
      for (let i=0;i<course;i++) {
        const f=(i+.5)/course;
        strip(Math.abs(cx)<.5 ? cream : pick(foot),length*f-.22*Math.sin(angle),
          rise*(f-.5)+.22*Math.cos(angle),.06,width/course+.065,.44,.16,angle);
      }
      return;
    }
    const rows=Math.max(1,Math.round(h/.49)), row=h/rows;
    const cols=Math.max(1,Math.round(length/1.08));
    for (let j=0;j<rows;j++) for (let i=0;i<cols+(j%2);i++) {
      const lo=Math.max(0,i-.5*(j%2))*length/cols;
      const hi=Math.min(cols,i+1-.5*(j%2))*length/cols;
      strip(pick(base===0 && j<3 ? foot : limestone),(lo+hi)/2,(j+.5)*row,.001,hi-lo-.017,row-.016,.036);
    }
    const band=(tint:number,y:number,height:number,depth:number) =>
      strip(tint,mid,y,0,length+.015,height,depth*2);
    if (base===0) {
      band(0x787568,.18,.36,.19);
      band(0xbab197,1.14,.22,.135);
    }
    if (tower && !cap) {
      band(0xbcb49b,h-.105,.21,.1);
      for (const x of [.15,length-.15]) {
        if (length<4 && Math.abs(cx+u*(x-mid))>2.45 && Math.abs(cx+u*(x-mid))<6.75) continue;
        strip(0xb4aa92,x,h/2,.055,.29,h,.115);
      }
    }
    if (base>1 && !cap && (tower || bastion) && length>1.4) {
      strip(0xa9a28a,mid,h*.55,.035,.42,1.25,.07);
      strip(0x272d2b,mid,h*.55,.074,.16,1.01,.03);
      strip(0x363632,mid,h*.61,.078,.31,.14,.03);
      strip(cream,mid,h*.55-.6,.06,.49,.11,.15);
    }
    if (tower && base===3 && front) {
      // Split-tail heraldic banner hung from a brass crossbar.
      strip(gold,mid,h-.22,.19,1.55,.09,.11);
      strip(0x166478,mid,h/2+.14,.17,1.16,2.48,.05);
      for (const dir of [-1,1]) {
        strip(gold,mid+.49*dir,h/2+.14,.208,.045,2.47,.03);
        strip(0x166478,mid+.36*dir,.17,.17,.44,.34,.05);
      }
      strip(gold,mid,1.67,.218,.63,.63,.04,Math.PI/4);
      strip(0x1a6370,mid,1.67,.248,.35,.35,.04,Math.PI/4);
    }
    if (!cap) return;
    band(slate,.1,.2,.18);
    band(cream,.245,.09,.135);
    if (tower || bastion) {
      const corbels=Math.max(2,Math.round(length/.72));
      for (let i=0;i<corbels;i++) strip(0x857d6a,(i+.5)*length/corbels,-.12,.04,.23,.36,.21);
    }
    const count=Math.max(1,Math.round(length/(tower ? 1.04 : .91)));
    const step=length/count;
    strip(0xc8c2a6,mid,h+.18,-.11,length,.36,.48);
    strip(cream,mid,h+.37,-.11,length,.08,.52);
    for (let i=0;i<count;i++) {
      const x=(i+.5)*step;
      strip(pick(limestone),x,h+.65,-.11,step*.57,.52,.48);
      strip(cream,x,h+.95,-.11,step*.63,.09,.54);
    }
  }

  if (p.role==='deck') {
    // Scribe the planks to the inner polygon, including the tapered ends.
    const count=Math.ceil(d/.27), [a,b]=p.widths ?? [w,w];
    for (let j=0;j<count;j++) {
      color.setHex(pick([0xae7547,0x965d34,0xc18751,0xb57c48]));
      const n=pos.length/3;
      for (const t of [(j+.025)/count,(j+.975)/count]) {
        const end=(a+t*(b-a))/2;
        for (const x of [-end,end]) vertex(x,h/2+.002,(t-.5)*d);
      }
      indices.push(n,n+2,n+3,n,n+3,n+1);
    }
  } else if (tower || bastion) {
    facing(v[4],v[5],cz>0 && Math.abs(v[4][2]-v[5][2])<1e-8);
  } else if (p.role!=='joist') {
    if (!bridge && d>w && !p.rises) {
      facing(v[0],v[4],false);
      facing(v[5],v[1],false);
    } else {
      facing(v[4],v[5],true);
      facing(v[1],v[0],false);
    }
  }
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
