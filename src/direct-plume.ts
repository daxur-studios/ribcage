// Plan 034. One pass over a small set of nearby moving skins. Each
// sample stops at the nearest live triangle, regardless of winding.
// Positions and engine readings must refer to the same step start.
import type { CommandBatch } from './commands.ts';
import type { EngineBurn } from './core.ts';
import { availablePerKg, ExhaustHeat } from './exhaust-heat.ts';
import { ringPoint } from './parts/shared.ts';
import type { Vector } from './wash.ts';

export type Triangle=[number,number,number]; // world node indices
export interface PlumePart {
  name:string;
  triangles:Triangle[];
}
export interface Nozzle {
  radius:number; // m at exit
  spread:number; // m of radius per m downstream
  reach:number;  // m along axis
}
export interface Trace {
  origin:Vector;
  end:Vector;
  part:number; // -1 escapes
}

const disk:ReadonlyArray<readonly [number,number]>=[
  [0,0],
  ...([6,12,24] as const).flatMap((count,i)=>
    Array.from({length:count},(_,k)=>ringPoint(count,k,(i+1)*.29))),
];

function cross([x,y,z]:Vector,[a,b,c]:Vector):Vector {
  return [y*c-z*b,z*a-x*c,x*b-y*a];
}
function unit([x,y,z]:Vector):Vector {
  const n=Math.sqrt(x*x+y*y+z*z);
  return [x/n,y/n,z/n];
}

// Double-sided ray/triangle test. Keep the first part on an exact tie.
// Write the winning distance and barycentric coordinates into scratch.
function intersect(p:Float64Array,o:Vector,d:Vector,tri:Triangle,hit:Vector) {
  const a=3*tri[0],b=3*tri[1],c=3*tri[2];
  const x=p[b]-p[a],y=p[b+1]-p[a+1],z=p[b+2]-p[a+2];
  const i=p[c]-p[a],j=p[c+1]-p[a+1],k=p[c+2]-p[a+2];
  const u=d[1]*k-d[2]*j,v=d[2]*i-d[0]*k,w=d[0]*j-d[1]*i;
  const det=x*u+y*v+z*w;
  if (Math.abs(det)<1e-12) return false;
  const l=o[0]-p[a],m=o[1]-p[a+1],n=o[2]-p[a+2];
  const s=(l*u+m*v+n*w)/det;
  if (s<0 || s>1) return false;
  const q=m*z-n*y,r=n*x-l*z,h=l*y-m*x;
  const t=(d[0]*q+d[1]*r+d[2]*h)/det;
  if (t<0 || s+t>1) return false;
  const distance=(i*q+j*r+k*h)/det;
  if (!(distance>0 && distance<hit[0])) return false;
  hit[0]=distance;
  hit[1]=s;
  hit[2]=t;
  return true;
}

export class DirectPlume {
  readonly parts:PlumePart[];
  readonly heat:ExhaustHeat;
  readonly force:Float64Array;
  readonly loads:Float64Array;

  constructor(nodes:number,parts:PlumePart[]) {
    this.parts=parts;
    this.heat=new ExhaustHeat(nodes);
    this.force=new Float64Array(3*nodes);
    this.loads=new Float64Array(parts.length);
  }

  // Call once per engine. The cone spreads the footprint, while each
  // sample carries an equal share of axial momentum and fuel heat.
  cast(p:Float64Array,burn:EngineBurn,shape:Nozzle,traces?:Trace[]) {
    const [x,y,z]=burn.exhaust;
    const thrust=Math.sqrt(x*x+y*y+z*z);
    if (!thrust) return 0;
    const axis=unit(burn.exhaust);
    const side=unit(cross(axis,Math.abs(axis[1])<.9?[0,1,0]:[1,0,0]));
    const up=cross(side,axis);
    const hit:Vector=[0,0,0];
    let stopped=0;
    for (const [u,v] of disk) {
      const origin:Vector=[0,0,0],dir:Vector=[0,0,0];
      for (let k=0;k<3;k++) {
        const offset=u*side[k]+v*up[k];
        origin[k]=burn.nozzle[k]+shape.radius*offset;
        dir[k]=axis[k]+shape.spread*offset;
      }
      hit[0]=shape.reach;
      let winner:Triangle|undefined,part=-1;
      for (let i=0;i<this.parts.length;i++) for (const tri of this.parts[i].triangles) {
        if (intersect(p,origin,dir,tri,hit)) { winner=tri; part=i; }
      }
      if (traces) traces.push({origin,part,end:[
        origin[0]+dir[0]*hit[0],origin[1]+dir[1]*hit[0],origin[2]+dir[2]*hit[0],
      ]});
      if (!winner) continue;
      stopped++;
      this.loads[part]+=thrust/disk.length;
      // The same weights give the correct moment about any pivot and
      // keep heat on the particular rim or chassis nodes under the jet.
      for (let k=0;k<3;k++) {
        const id=winner[k], share=(k?hit[k]:1-(hit[1]+hit[2]))/disk.length;
        this.force[3*id]+=x*share;
        this.force[3*id+1]+=y*share;
        this.force[3*id+2]+=z*share;
        this.heat.pending[id]+=burn.fuelKg*availablePerKg*share;
      }
    }
    return stopped/disk.length;
  }

  // Once after all engines, including on cutoff ticks. Only heat persists.
  send(b:CommandBatch,step:number) {
    const a=this.force;
    for (let i=0;i<a.length;i+=3)
      if (a[i] || a[i+1] || a[i+2]) b.addForce(i/3,a[i],a[i+1],a[i+2]);
    this.heat.send(b,step);
    a.fill(0);
    this.loads.fill(0);
  }
}
