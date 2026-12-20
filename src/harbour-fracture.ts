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
const pitchX = 10, pitchZ = 14, firstZ = -7;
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
  // Each probe cell holds just the walls a short ray could reach. Entries
  // point at live panels so a failure opens its shadow immediately.
  private shadows = new Map<number,Map<number,Panel[]>>();

  constructor(world:World, {town=false,alwaysSample=false}:StreetOptions={}) {
    this.world=world;
    this.columns=town?20:5;
    this.rows=town?10:2;
    this.firstX=town?-90:-20;
    this.alwaysSample=alwaysSample;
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
    if (p.kind==='wall') this.wallsLost++;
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

  private indexShadow(p:Panel) {
    const low=(j:number)=>Math.floor((p.origin[j]-p.size[j]/2-shadow)/shadow);
    const high=(j:number)=>Math.floor((p.origin[j]+p.size[j]/2+shadow)/shadow);
    for (let z=low(2);z<=high(2);z++) {
      let row=this.shadows.get(z);
      if (!row) this.shadows.set(z,row=new Map());
      for (let x=low(0);x<=high(0);x++) {
        let walls=row.get(x);
        if (!walls) row.set(x,walls=[]);
        walls.push(p);
      }
    }
  }

  // Directly address occupied plots in the regular harbour layout. Expand
  // by the wall extents so a boundary can reach a wall before its centre.
  // Row-major order preserves the exhaustive solver's release order.
  private *near(x:number,z:number,reach:number) {
    const left=Math.max(0,Math.ceil((x-reach-3.5-this.firstX)/pitchX));
    const right=Math.min(this.columns-1,Math.floor((x+reach+3.5-this.firstX)/pitchX));
    const top=Math.max(0,Math.ceil((z-reach-2.5-firstZ)/pitchZ));
    const bottom=Math.min(this.rows-1,Math.floor((z+reach+2.5-firstZ)/pitchZ));
    for (let row=top;row<=bottom;row++) for (let col=left;col<=right;col++) {
      yield this.houses[row*this.columns+col];
    }
  }

  // Short upwind ray through standing wall planes. No persistent wake.
  // The closest obstruction reduces horizontal speed, fading out over 9 m.
  sheltered(x:number,y:number,z:number,flow:Point):Point {
    const [u,v,w]=flow;
    if (y>3.4 || (!u && !w)) return flow;
    const walls=this.shadows.get(Math.floor(z/shadow))?.get(Math.floor(x/shadow));
    if (!walls) return flow;
    const speed=Math.hypot(u,w);
    if (speed<.01) return flow;
    let distance=shadow;
    for (const p of walls) {
      if (p.start>=0) continue;
      const alongZ=p.size[0]>p.size[2], normal=alongZ?w:u;
      if (!normal) continue;
      const t=(alongZ?z-p.origin[2]:x-p.origin[0])/normal;
      if (t<=0 || t*speed>=distance) continue;
      const offset=alongZ?x-t*u-p.origin[0]:z-t*w-p.origin[2];
      if (Math.abs(offset)<=p.size[alongZ?0:2]/2) distance=t*speed;
    }
    if (distance===shadow) return flow;
    const scale=.25+distance/12;
    return [u*scale,v,w*scale];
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
        const [u,v,w]=sample(...p.origin);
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
