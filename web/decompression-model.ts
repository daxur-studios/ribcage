import * as T from 'three/webgpu';
import { apertures, type Setup, thickness } from './decompression-sim.ts';

const ice = 0x8cffff, steel = 0x526886, trim = 0xa8bed2, dark = 0x14243c, gold = 0xffac38;
const cube = new T.BoxGeometry();
const paint = new Map<number, T.Material>();
function box(parent: T.Object3D, colour: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  if (!paint.has(colour)) paint.set(colour, colour === ice ? new T.MeshBasicMaterial({color: colour}) :
    new T.MeshStandardMaterial({color: colour, roughness: 0.65, metalness: 0.16}));
  const mesh = new T.Mesh(cube, paint.get(colour)!);
  mesh.position.set(x,y,z);
  mesh.scale.set(w,h,d);
  parent.add(mesh);
  return mesh;
}

export function cabin(scene: T.Scene) {
  const hull = new T.Group();
  scene.add(hull);
  // Four metres long, 2.4 m wide, 2.5 m high. Cut away the near wall.
  box(hull,dark,1.27,0.95,-2,0.16,2.5,4);
  box(hull,steel,0,0.95,-4.09,2.4,2.5,0.18);
  for (const s of [-1,1]) {
    const y = 0.95+s*1.33;
    box(hull,dark,0,y,-2,2.56,0.16,4.12);
    box(hull,trim,-1.28,y,-2,0.06,0.11,4.1);
    box(hull,steel,1.12,y-s*0.17,-2,0.32,0.32,4).rotation.z = Math.PI/4;
    box(hull,ice,0.9,y-s*0.21,-2,0.045,0.04,3.88);
    for (let i=0; i<8; i++) {
      const z = -0.25-i*0.5;
      box(hull,steel,-0.12,y-s*0.08,z,2.15,0.035,0.48);
      box(hull,dark,-1.315,y,z,0.02,0.055,0.24);
      box(hull,ice,-1.327,y,z,0.01,0.025,0.18);
    }
  }
  for (let i=0; i<4; i++) {
    const z = -0.5-i;
    box(hull,steel,1.17,0.95,z,0.06,1.9,0.91);
    box(hull,dark,1.13,1.11,z,0.05,0.91,0.74);
    box(hull,0x263d5a,1.1,1.11,z,0.025,0.81,0.65);
    box(hull,ice,1.11,1.72,z,0.04,0.04,0.58);
    box(hull,trim,1.095,0.41,z,0.1,0.035,0.25);
    for (let j=0; j<4; j++) box(hull,dark,1.11,0.12+j*0.044,z,0.09,0.023,0.46);
    for (const s of [-1,1]) box(hull,trim,1.09,1.1,z+s*0.31,0.05,0.14,0.032);
  }
  box(hull,gold,-0.38,-0.19,-0.32,1.5,0.045,0.05);
  // Removable insert covers the aperture until the first flow tick.
  const wall = new T.Group(), insert = new T.Group();
  scene.add(wall,insert);
  return { insert, configure(setup: Setup) {
    wall.clear();
    insert.clear();
    const {width:w, height:h, y} = apertures[setup.opening];
    const bottom = y-h/2, top = y+h/2;
    const z = thickness/2;
    // Slice off the near jamb so the head, hands and feet stay visible.
    box(wall,trim,0,(bottom-0.3)/2,z,2.4,bottom+0.3,thickness);
    box(wall,trim,0,(top+2.2)/2,z,2.4,2.2-top,thickness);
    box(wall,steel,(1.2+w/2)/2,y,z,1.2-w/2,h,thickness);
    for (const s of [-1,1]) {
      const edge = y+s*(h/2+0.04);
      box(wall,dark,0,edge,z,2.46,0.09,0.19);
      for (let j=0; j<12; j++) box(wall,gold,-1.13+j*0.2,edge,z,0.1,0.092,0.195);
      box(wall,ice,0,edge-s*0.044,z,w,0.012,0.19);
    }
    box(wall,gold,w/2+0.024,y,z,0.052,h,0.15);
    box(insert,dark,0,y,z,w,h,0.065);
    box(insert,0x328ca7,0,y,z,w-0.04,h-0.05,0.072);
    box(insert,ice,-w/2,y,z,0.012,h,0.055);
    if (setup.opening === 'hatch') {
      box(insert,steel,0,y,z,w-0.08,h-0.12,0.075);
      for (const s of [-1,1]) box(insert,trim,0,y+s*0.54,z,w-0.16,0.62,0.082);
      box(insert,ice,0,y,z,w-0.15,0.045,0.085);
    }
    if (setup.strapped) {
      const back = -setup.distance-0.34;
      box(wall,steel,0,0.69,back,0.52,1.98,0.12);
      box(wall,dark,0,1.19,back+0.065,0.52,0.82,0.09);
      for (const sign of [-1,1]) {
        box(wall,gold,sign*0.235,1.14,back+0.27,0.035,0.084,0.54);
        box(wall,gold,sign*0.134,1.3,back+0.54,0.055,0.4,0.03).rotation.z = -sign*0.34;
      }
      box(wall,gold,0,1.14,back+0.54,0.5,0.084,0.04);
    }
  }};
}

// Illustrative streaks. Their number follows mass flow and their phase
// comes from the saved tick so paused frames and backward seeks agree.
export function stream(scene: T.Scene) {
  const count = 320;
  const geometry = new T.BufferGeometry();
  const vertices = new T.BufferAttribute(new Float32Array(count*6),3);
  geometry.setAttribute('position',vertices);
  const lines = new T.LineSegments(geometry,new T.LineBasicMaterial({
    color:0x8dfff8, transparent:true, opacity:0.68, depthWrite:false,
  }));
  lines.frustumCulled = false;
  scene.add(lines);
  const fraction = (n:number) => n-Math.floor(n);
  return (setup: Setup, tick: number, flow: number) => {
    const a = apertures[setup.opening];
    const n = Math.floor(count*Math.min(1,Math.sqrt(flow/160)));
    geometry.setDrawRange(0,2*n);
    for (let i=0; i<n; i++) {
      const z = fraction(i*0.754877666 + tick*(0.043+0.028*fraction(i*0.371)))*6.4-2.5;
      const u = fraction(i*0.618033989)-0.5, v = fraction(i*0.414213562)-0.5;
      for (let j=0; j<2; j++) {
        const d = z+j*(0.06+0.25/(1+z*z));
        const spread = Math.max(0, -d, (d-thickness)*0.48);
        vertices.setXYZ(i*2+j,u*Math.min(2.28,a.width+spread),
          a.y+v*Math.min(1.9,a.height+spread),d);
      }
    }
    vertices.needsUpdate = true;
  };
}

export function stars(scene: T.Scene) {
  const points = [];
  for (let i=0; i<6000; i++) {
    const y = (i+0.5)/3000-1, r = Math.sqrt(1-y*y);
    points.push(75*r*Math.cos(2.39996*i),75*y,75*r*Math.sin(2.39996*i));
  }
  const sky = new T.BufferGeometry();
  sky.setAttribute('position',new T.Float32BufferAttribute(points,3));
  scene.add(new T.Points(sky,new T.PointsMaterial({size:0.14,color:0x9bbedd})));
}
