// Plan 034. Standing panels carry loads in the support graph. Only cars
// and failed members need rigid bodies in the local fracture world.
import { CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE } from './commands.ts';
import type { Body, Point } from './harbour-scene.ts';
import type { World } from './world.ts';

type Panel = Body & { size: Point; fixed?: Uint32Array };
type House = { panels: Panel[]; rows: Uint32Array };
type Sample = (x:number, y:number, z:number) => Point;
export type StreetOptions = { town?: boolean; alwaysSample?: boolean };
export const vortexRadius = 28;
const shadow = 9;
const cell = shadow/2;
type Wall = { panel:Panel; x:number; z:number; alongZ:boolean; half:number };
const pitchX = 10, pitchZ = 14, firstZ = -7;
const wallReachX = 3.5, wallReachZ = 2.5;
// Corner bits in harbour order X, Z, Y. Winding faces outwards.
const faces = [4,0,1,3,2, 4,4,6,7,5, 4,0,4,5,1, 4,2,3,7,6, 4,0,2,6,4, 4,1,5,7,3];

function corners(p:Panel, inset:number) {
  const a = new Float64Array(24);
  for (let i=0;i<8;i++) for (let j=0;j<3;j++) {
    a[3*i+j]=p.origin[j]+(i & [1,4,2][j] ? 1 : -1)*(p.size[j]/2-inset);
  }
  return a;
}

export class FractureStreet {
  houses: House[] = [];
  pieces: Panel[] = [];
  moving: Panel[] = [];
  wallsLost = 0;
  roofsLost = 0;
  unsupported = 0;
  tested = 0;
  private world: World;
  private columns: number;
  private rows: number;
  private firstX: number;
  private alwaysSample: boolean;
  private geometry: Uint32Array;
  private installed = 0;
  // Four lists per cell, one for each horizontal wind quadrant.
  private shadows: Wall[][];
  private stride: number;
  private left: number;
  private top: number;

  constructor(world:World, {town=false,alwaysSample=false}:StreetOptions={}) {
    this.world=world;
    this.columns=town?20:5;
    this.rows=town?10:2;
    this.firstX=town?-90:-20;
    this.alwaysSample=alwaysSample;
    const mx=shadow+wallReachX, mz=shadow+wallReachZ;
    this.left=Math.floor((this.firstX-mx)/cell);
    this.top=Math.floor((firstZ-mz)/cell);
    this.stride=Math.floor((this.firstX+(this.columns-1)*pitchX+mx)/cell)-this.left+1;
    const height=Math.floor((firstZ+(this.rows-1)*pitchZ+mz)/cell)-this.top+1;
    this.shadows=Array.from({length:4*this.stride*height},()=>[]);
    const part = (kind:Body['kind'],origin:Point,size:Point,kg:number,reinforced=false):Panel => {
      const p={kind,origin,size,kg,reinforced,start:-1,ties:[]};
      this.pieces.push(p);
      return p;
    };
    for (let row=0;row<this.rows;row++) for (let col=0;col<this.columns;col++) {
      const x=this.firstX+col*pitchX, z=firstZ+row*pitchZ;
      const strong=x===0;
      // The two long walls carry the roof. The gable ends stand independently.
      const panels=[
        ...[-1,1].map(s=>part('wall',[x,1.7,z+s*2.35],[7,3.4,.3],430,strong)),
        ...[-1,1].map(s=>part('wall',[x+s*3.35,1.7,z],[.3,3.4,4.4],320,strong)),
        part('roof',[x,3.55,z],[7.3,.3,5.4],570,strong),
      ];
      for (const panel of panels.slice(0,4)) this.indexShadow(panel);
      this.houses.push({panels,rows:Uint32Array.of(
        43,100,0,0,0,0,0,0, 43,100,0,0,0,0,0,0,
        32,100,0,0,0,0,0,0, 32,100,0,0,0,0,0,0,
        57,100,2,1,2,0,0,0,
      )});
    }
    for (const x of [-15,0,15]) this.release(part('car',[x,.84,0],[4.1,1.66,1.9],1000));
    this.geometry=new Uint32Array(this.pieces.length*(3+48+faces.length));
    this.contacts();
  }

  private release(p:Panel) {
    const b=new CommandBatch(), r=p.kind==='car'?.18:.045;
    const a=corners(p,r), first=p.start=this.world.nodeCount;
    b.addSegment(NO_SEGMENT,SEG_NEVER_LIVE,0,0);
    for (let i=0;i<8;i++) {
      b.addNode(a[i*3],a[i*3+1],a[i*3+2],8/p.kg,r);
      b.setNodeSegment(first+i,first/8);
    }
    b.makeRigid(first/8);
    if (this.world.apply(b).rejected) throw Error('Failed street release');
    this.moving.push(p);
    if (p.kind==='wall') {
      this.wallsLost++;
      this.indexShadow(p,true);
    }
    if (p.kind==='roof') this.roofsLost++;
  }

  private contacts() {
    const data=this.geometry;
    let k=0;
    for (const p of this.pieces) {
      data[k++]=p.start;
      data[k++]=8;
      data[k++]=6;
      if (p.start<0) {
        p.fixed??=new Uint32Array(corners(p,0).buffer);
        data.set(p.fixed,k);
        k+=48;
      }
      data.set(faces,k);
      k+=faces.length;
    }
    this.world.core.ruinGeometry(this.world.host,data.subarray(0,k));
    this.installed=this.moving.length;
  }

  // Extend the wall bounds downwind only. Remove a fallen wall from the
  // same lists after the whole street has seen the pre-failure geometry.
  private indexShadow(p:Panel,remove=false) {
    const [x,,z]=p.origin, alongZ=p.size[0]>p.size[2];
    const half=p.size[alongZ?0:2]/2, dx=alongZ?half:0, dz=alongZ?0:half;
    const wall={panel:p,x,z,alongZ,half};
    for (let q=0;q<4;q++) {
      const x0=Math.floor((x-dx-(q&1?shadow:0))/cell)-this.left;
      const x1=Math.floor((x+dx+(q&1?0:shadow))/cell)-this.left;
      const z0=Math.floor((z-dz-(q&2?shadow:0))/cell)-this.top;
      const z1=Math.floor((z+dz+(q&2?0:shadow))/cell)-this.top;
      for (let row=z0;row<=z1;row++) for (let col=x0;col<=x1;col++) {
        const walls=this.shadows[4*(row*this.stride+col)+q];
        if (remove) {
          const i=walls.findIndex(w=>w.panel===p);
          if (i<0) throw Error('Missing shelter wall');
          walls.splice(i,1);
        } else walls.push(wall);
      }
    }
  }

  // Directly address occupied plots in the regular harbour layout. Expand
  // by the wall extents so a boundary can reach a wall before its centre.
  // Row-major order preserves the exhaustive solver's release order.
  private *near(x:number,z:number,reach:number) {
    const left=Math.max(0,Math.ceil((x-reach-wallReachX-this.firstX)/pitchX));
    const right=Math.min(this.columns-1,Math.floor((x+reach+wallReachX-this.firstX)/pitchX));
    const top=Math.max(0,Math.ceil((z-reach-wallReachZ-firstZ)/pitchZ));
    const bottom=Math.min(this.rows-1,Math.floor((z+reach+wallReachZ-firstZ)/pitchZ));
    for (let row=top;row<=bottom;row++) for (let col=left;col<=right;col++) {
      yield this.houses[row*this.columns+col];
    }
  }

  // Short upwind ray through standing wall planes. No persistent wake.
  // The closest obstruction reduces horizontal speed, fading out over 9 m.
  sheltered(x:number,y:number,z:number,flow:Point):Point {
    const u=flow[0], w=flow[2];
    if (y>3.4 || (!u && !w)) return flow;
    const col=Math.floor(x/cell)-this.left, row=Math.floor(z/cell)-this.top;
    const index=4*(row*this.stride+col)+(u<0?1:0)+(w<0?2:0);
    if (col<0 || col>=this.stride || index<0 || index>=this.shadows.length) return flow;
    const walls=this.shadows[index];
    // All intersections on this ray have the same speed. Convert only
    // the nearest hit to metres, and skip the norm entirely on misses.
    let nearest=Infinity;
    for (let i=0;i<walls.length;i++) {
      const p=walls[i];
      const normal=p.alongZ?w:u;
      if (!normal) continue;
      const t=(p.alongZ?z-p.z:x-p.x)/normal;
      if (t<=0 || t>=nearest) continue;
      const offset=p.alongZ?x-t*u-p.x:z-t*w-p.z;
      if (Math.abs(offset)<=p.half) nearest=t;
    }
    if (nearest===Infinity) return flow;
    const speed=Math.hypot(u,w), distance=nearest*speed;
    if (speed<.01 || distance>=shadow) return flow;
    const scale=.25+distance/12;
    return [u*scale,flow[1],w*scale];
  }

  // Check every standing member against the same pre-failure geometry.
  // Keep peak thresholds in physical units separate from support points.
  load(sample:Sample, centre?:number, strength=1) {
    const failed:Panel[]=[];
    this.tested=0;
    // Only the isolated tornado has zero background flow. Global storm
    // gusts can still load every plot, even far from the harbour road.
    if (!this.alwaysSample && strength===0) return 0;
    const plots=this.alwaysSample || centre===undefined ? this.houses : this.near(centre,0,vortexRadius);
    for (const {panels,rows} of plots) {
      let changed=false;
      for (let i=0;i<5;i++) {
        const p=panels[i];
        if (p.start>=0) continue;
        this.tested++;
        const [u,v,w]=sample(p.origin[0],p.origin[1],p.origin[2]);
        const factor=p.reinforced?6:1;
        if (i===4) {
          // Net uplift after dead weight, N. Roof pressure includes suction.
          const lift=.5*1.225*35*(.75*(u*u+w*w)+v*Math.abs(v))-p.kg*9.81;
          // Alternate fixing strengths along the street to exercise both
          // direct pull-out and loss of the supporting wall.
          const pullOut=Math.abs(p.origin[0])===20?32000:65000;
          if (lift<=pullOut*factor) continue;
        } else {
          // Signed face pressure, N/m². Weaker suction on the lee side.
          // Compare overturning moment per metre at the footing, N m/m.
          const inward=(i%2?-1:1)*(i<2?w:u);
          const pressure=.5*1.225*inward*Math.abs(inward)*(inward>0?1:.55);
          if (Math.abs(pressure)*3.4**2/2<=6400*factor) continue;
        }
        rows[8*i+5]=rows[8*i+1];
        changed=true;
      }
      if (!changed) continue;
      this.world.core.resolveSupports(rows);
      panels.forEach((p,i)=>{
        if (p.start<0 && rows[8*i+7]) {
          if (rows[8*i+7]===2) this.unsupported++;
          failed.push(p);
        }
      });
    }
    for (const p of failed) this.release(p);
    return failed.length;
  }

  step(timing?: {rebuildMs?:number}) {
    if (this.installed!==this.moving.length) {
      const start=timing ? performance.now() : 0;
      this.contacts();
      if (timing) timing.rebuildMs=performance.now()-start;
    }
    const {core,host}=this.world;
    core.debrisContacts([{host,x:0,z:0,turn:false}]);
    core.ruinStep(host);
  }
}
