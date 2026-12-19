// Plan 034. Standing panels carry loads in the support graph. Only cars
// and failed members need rigid bodies in the local fracture world.
import { CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE } from './commands.ts';
import type { Body, Point } from './harbour-scene.ts';
import type { World } from './world.ts';

type Panel = Body & { size: Point };
type House = { panels: Panel[]; rows: Uint32Array };
type Sample = (x:number, y:number, z:number) => Point;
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
  wallsLost = 0;
  unsupported = 0;
  tested = 0;
  private world: World;

  constructor(world:World) {
    this.world=world;
    const part = (kind:Body['kind'],origin:Point,size:Point,kg:number,reinforced=false):Panel => {
      const p={kind,origin,size,kg,reinforced,start:-1,ties:[]};
      this.pieces.push(p);
      return p;
    };
    for (const z of [-7,7]) for (let x=-20;x<=20;x+=10) {
      const strong=x===0;
      // The two long walls carry the roof. The gable ends stand independently.
      const panels=[
        ...[-1,1].map(s=>part('wall',[x,1.7,z+s*2.35],[7,3.4,.3],430,strong)),
        ...[-1,1].map(s=>part('wall',[x+s*3.35,1.7,z],[.3,3.4,4.4],320,strong)),
        part('roof',[x,3.55,z],[7.3,.3,5.4],570,strong),
      ];
      this.houses.push({panels,rows:Uint32Array.of(
        43,100,0,0,0,0,0,0, 43,100,0,0,0,0,0,0,
        32,100,0,0,0,0,0,0, 32,100,0,0,0,0,0,0,
        57,100,2,1,2,0,0,0,
      )});
    }
    for (const x of [-15,0,15]) this.release(part('car',[x,.84,0],[4.1,1.66,1.9],1000));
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
    if (p.kind==='wall') this.wallsLost++;
  }

  private contacts() {
    const data:number[]=[];
    for (const p of this.pieces) {
      data.push(p.start,8,6);
      if (p.start<0) data.push(...new Uint32Array(corners(p,0).buffer));
      data.push(...faces);
    }
    this.world.core.ruinGeometry(this.world.host,Uint32Array.from(data));
  }

  // Short upwind ray through standing wall planes. No persistent wake.
  // The closest obstruction reduces horizontal speed, fading out over 9 m.
  sheltered(x:number,y:number,z:number,flow:Point):Point {
    const [u,v,w]=flow, speed=Math.hypot(u,w);
    if (y>3.4 || speed<.01) return flow;
    let distance=9;
    for (const {panels} of this.houses) {
      for (let i=0;i<4;i++) {
        const p=panels[i];
        if (p.start>=0) continue;
        const alongZ=i<2, normal=alongZ?w:u;
        if (!normal) continue;
        const t=(alongZ?z-p.origin[2]:x-p.origin[0])/normal;
        if (t<=0 || t*speed>=distance) continue;
        const offset=alongZ?x-t*u-p.origin[0]:z-t*w-p.origin[2];
        if (Math.abs(offset)<=p.size[alongZ?0:2]/2) distance=t*speed;
      }
    }
    const scale=.25+distance/12;
    return [u*scale,v,w*scale];
  }

  // Check every standing member against the same pre-failure geometry.
  // Keep peak thresholds in physical units separate from support points.
  load(sample:Sample, centre?:number) {
    const failed:Panel[]=[];
    this.tested=0;
    for (const {panels,rows} of this.houses) {
      const roof=panels[4];
      if (centre!==undefined && Math.abs(roof.origin[0]-centre)>28+3.5) continue;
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
    if (failed.length) this.contacts();
    return failed.length;
  }

  step() {
    const {core,host}=this.world;
    core.debrisContacts([{host,x:0,z:0,turn:false}]);
    core.ruinStep(host);
  }
}
