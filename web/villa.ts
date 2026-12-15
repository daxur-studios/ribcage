/** Bake the finish once per structural member. Positions start on the same
 * boundary as fracture. Tiles, mortar and mouldings add no contact nodes. */
import * as T from 'three/webgpu';
import type { Member } from '../src/structures.ts';

const box = new T.BoxGeometry(), roll = new T.CylinderGeometry(.47,.53,1,8);
const timber = 0x593a2c, limestone = 0xbca78c, plaster = 0xebe2dd;
const clay = [0xa55938,0xbc7045,0x9f5033,0xc88456,0xb76641,0xd79c6a,0x994a2a];
const stone = [0x968171,0xab9484,0xaa927e,0x9c8673,0xb69b80];
function sequence(seed: number) {
  return () => ((seed = Math.imul(seed,1664525)+1013904223) >>> 0)/4294967296;
}

/** Tileable limewash and grass, built locally without image assets. */
export function weather(grass = false) {
  const n = 256, random = sequence(375);
  const pixels = new Uint8Array(n*n*4);
  const layers = [4,8,16,32,64,128,256].map(k => {
    const field = Float32Array.from({length:k*k},() => random()-.5);
    return (x: number,y: number) => {
      const a = x*k/n, b = y*k/n, i = Math.floor(a), j = Math.floor(b);
      const row = (v:number) => field[(v%k)*k+i]*(1-a+i)+field[(v%k)*k+(i+1)%k]*(a-i);
      return row(j)*(1-b+j)+row(j+1)*(b-j);
    };
  });
  for (let i=0;i<n*n;i++) {
    const f = layers.reduce((s,noise) => s+noise(i%n,Math.floor(i/n)),0);
    const grey = Math.min(255,Math.max(70,(grass ? 177 : 219)+f*(grass ? 43 : 35)));
    pixels.set([grey,grey,grey,255],i*4);
  }
  const map = new T.DataTexture(pixels,n,n);
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  if (grass) map.repeat.setScalar(320);
  return map;
}

function tileLayout(p: Member) {
  const [w,,d] = p.size;
  const across = !!p.pitch![0], sign = Math.sign(p.pitch![0] || p.pitch![1]);
  const width = across ? d : w, depth = across ? w : d;
  const strips = Math.round(width/.2), courses = Math.round(depth/.29);
  const [x,y,z] = p.center;
  const random = sequence(Math.round(x*491+y*721+z*359));
  const next = () => clay[Math.floor(random()*clay.length)];
  return {across,sign,width,depth,strips,courses,next};
}

/** Paint the same courses onto the broken top faces. Store coordinates
 * before the pieces move, so the pattern meets across the cut. The first
 * cell is white for ordinary vertex-coloured masonry and fresh cuts. */
export function brokenTiles(parts: Member[]) {
  const decks = parts.filter(p => p.pitch);
  const side = Math.ceil(Math.sqrt(decks.length+1)), cell = 192, size = side*cell;
  const pixels = new Uint8Array(size*size*4).fill(255);
  const layouts = new Map<Member,ReturnType<typeof tileLayout> & {u:number;v:number}>();
  for (const [i,p] of decks.entries()) {
    const u = (i+1)%side, v = Math.floor((i+1)/side);
    const layout = tileLayout(p);
    layouts.set(p,{...layout,u,v});
    const {strips,courses,next} = layout;
    const colors = Array.from({length:strips*courses},()=>new T.Color(next()));
    for (let y=0;y<cell;y++) for (let x=0;x<cell;x++) {
      const a = x*strips/cell, b = y*courses/cell;
      const c = colors[Math.floor(b)*strips+Math.floor(a)];
      const light = b%1>.94 ? .32 : .43+.57*Math.sin(Math.PI*(a%1));
      const n = ((cell*v+y)*size+cell*u+x)*4;
      pixels[n] = c.r*light*255;
      pixels[n+1] = c.g*light*255;
      pixels[n+2] = c.b*light*255;
    }
  }
  const map = new T.DataTexture(pixels,size,size);
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  function uv(p: Member,x:number,z:number,output:number[]) {
    const {across,sign,width,depth,u,v} = layouts.get(p)!;
    output.push((u+.5+.99*(across?z:x)/width)/side,(v+.5-.99*sign*(across?x:z)/depth)/side);
  }
  return {map,uv};
}

export function villaPiece(p: Member) {
  const [cx,cy,cz] = p.center, [w,h,d] = p.size;
  const random = sequence(Math.round(cx*491+cy*721+cz*359));
  const vertices:number[] = [], colors:number[] = [], indices:number[] = [], uv:number[] = [];
  const point = new T.Vector3(), matrix = new T.Matrix4(), color = new T.Color();
  function vertex(x:number,y:number,z:number,brightness=1) {
    vertices.push(x,y,z);
    colors.push(color.r*brightness,color.g*brightness,color.b*brightness);
    uv.push((cx+x+.63*(cz+z))*.52,(cy+y+.37*(cz+z))*.52);
  }
  const base = p.role==='pier' || p.role==='floor' || p.role==='chimney' ? 0x756759 :
    p.material==='stone' || p.role==='wall' ? plaster : timber;
  color.setHex(base);
  for (const {loop} of p.solid!.faces) {
    const first = vertices.length/3;
    const reveal = p.reveal;
    const recessed = reveal && loop.every(v => v[reveal[0]]*reveal[1]>0);
    for (const [x,y,z] of loop) {
      const shade = recessed ? .13 : cy+y<.1 ? .38 : p.role==='gable' ? .67 : 1;
      vertex(x,y,z,shade);
    }
    for (let j=2;j<loop.length;j++) indices.push(first,first+j-1,first+j);
  }

  function part(tint:number,x:number,y:number,z:number,a:number,b:number,c:number,
    shape:T.BufferGeometry=box,rx=0,rz=0) {
    const first = vertices.length/3, pos = shape.attributes.position;
    color.setHex(tint);
    matrix.makeRotationFromEuler(new T.Euler(rx,0,rz)).scale(new T.Vector3(a,b,c)).setPosition(x,y,z);
    for (let i=0;i<pos.count;i++) {
      point.fromBufferAttribute(pos,i).applyMatrix4(matrix);
      if (p.pitch) point.y += p.pitch[0]*point.x+p.pitch[1]*point.z;
      if (p.basePitch && point.y < -h/2+.01) point.y += point.z*p.basePitch;
      vertex(point.x,point.y,point.z,.88+.22*pos.getY(i));
    }
    if (shape.index) for (const i of shape.index.array) indices.push(first+i);
    else for (let i=0;i<pos.count;i++) indices.push(first+i);
  }

  if (p.pitch) {
    const {across,sign,width,depth,strips,courses,next} = tileLayout(p);
    const step = width/strips, row = depth/courses;
    for (let j=0;j<courses;j++) {
      const v = sign*(depth/2-(j+.5)*row);
      part(0x88452f,across?v:0,h/2+.012,across?0:v,across?row-.006:w,.035,across?d:row-.006);
      for (let i=0;i<strips;i++) {
        const u = (i+.5)*step-width/2;
        part(next(),across?v:u,h/2+.032,across?u:v,
          .152,row-.009,.152,roll,across?0:Math.PI/2,across?Math.PI/2:0);
      }
    }
    for (let i=0;i<strips;i+=2) {
      const u = (i+.5)*step-width/2;
      part(0x724632,across?0:u,-h/2-.021,across?u:0,across?w:.085,.075,across?.085:d);
    }
    if (sign<0) part(0xd69261,across?-w/2:0,h/2+.116,across?0:-d/2,
      .19,width,.19,roll,across?Math.PI/2:0,across?0:Math.PI/2);
  } else if (p.role==='pier' || p.role==='chimney') {
    const flue = p.role==='chimney';
    const n = Math.round(h/.31);
    for (let i=0;i<n;i++) {
      const offset = random()*.026+.048;
      part(stone[Math.floor(random()*stone.length)],0,(i+.5)*h/n-h/2,0,
        w+offset,h/n-.012,d+offset);
    }
    if (flue) {
      part(0x594738,0,h/2-.09,0,w+.11,.09,d+.11);
      part(0x292222,0,h/2+.005,0,w,.015,d);
      for (const s of [-1,1]) {
        part(limestone,s*w/2,h/2,0,.105,.13,d+.1);
        part(limestone,0,h/2,s*d/2,w-.1,.13,.105);
      }
    } else {
      for (const s of [-1,1]) {
        part(0x806955,0,s*(h/2-.15),0,w+.13,.12,d+.13);
        part(limestone,0,s*(h/2-.065),0,w+.21,.13,d+.21);
      }
    }
  } else if (p.role==='floor') {
    const a = Math.round(w/.41), b = Math.round(d/.41);
    for (let i=0;i<a;i++) for (let j=0;j<b;j++) {
      const border = i===1 || j===1 || i===a-2 || j===b-2;
      part(border ? 0x854d34 : (i+j)%2 ? 0xcfaf89 : 0xc6a47e,
        (i+.5)*w/a-w/2,h/2+.008,(j+.5)*d/b-d/2,w/a-.012,.016,d/b-.012);
    }
  } else if (p.role==='wall') {
    if (cy-h/2<.01) {
      part(0x96816d,0,-h/2+.102,0,w+.008,.2,d+.008);
      part(limestone,0,-h/2+.215,0,w+.038,.042,d+.038);
    }
    if (p.finish==='sill') {
      part(0xa58b70,0,h/2-.062,0,w+.135,.115,d+.135);
      part(limestone,0,h/2-.016,0,w+.16,.042,d+.16);
    }
  } else if (p.role==='lintel') {
    if (p.finish==='window') {
      const side = d>w;
      part(plaster,0,0,0,w+.004,h,d+.004);
      part(0x8a7360,0,-.026,0,side?w+.072:.62,.133,side?.62:d+.072);
    } else {
      part(p.finish==='door' ? 0x987554 : 0x75513a,0,.04,0,w+.026,.065,d+.026);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
