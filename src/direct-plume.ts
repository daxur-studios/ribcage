// Plan 034. One pass over a small set of nearby moving skins. Each
// sample first tests the nearest live triangle, regardless of winding.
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
  // Fraction of the tangential component retained on each strike, 0..1.
  deflect?:number;
}
export interface Nozzle {
  radius:number; // m at exit
  spread:number; // m of radius per m downstream
  reach:number;  // m along axis, then remaining metres along the path
  maxTurns?:number; // 0..16, default 1. The next hit absorbs the remainder.
}
export interface Trace {
  origin:Vector;
  end:Vector;
  part:number; // -1 escapes, -2 reaches the pad
  turned?:boolean;
}

export interface PlumeFloor {
  y:number;
  // Optional relief below y. Return the first hit parameter or Infinity.
  intersect?(origin:Vector,direction:Vector,limit:number):number;
  receive(at:Vector,force:Vector,joules:number,distance:number,turned:boolean):void;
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
function intersect(p:Float64Array,o:Vector,d:Vector,tri:Triangle,hit:Vector,min:number) {
  const a=3*tri[0],b=3*tri[1],c=3*tri[2];
  const x=p[b]-p[a],y=p[b+1]-p[a+1],z=p[b+2]-p[a+2];
  const i=p[c]-p[a],j=p[c+1]-p[a+1],k=p[c+2]-p[a+2];
  const u=d[1]*k-d[2]*j,v=d[2]*i-d[0]*k,w=d[0]*j-d[1]*i;
  const det=x*u+y*v+z*w;
  if (Math.abs(det)<1e-12) return false;
  const l=o[0]-p[a],m=o[1]-p[a+1],n=o[2]-p[a+2];
  const s=(l*u+m*v+n*w)/det;
  // A sliding ray lands exactly on the next panel's edge. Admit roundoff
  // there, without giving a node negative heat or changing primary hits.
  const eps=min>0?1e-10:0;
  if (s< -eps || s>1+eps) return false;
  const q=m*z-n*y,r=n*x-l*z,h=l*y-m*x;
  const t=(d[0]*q+d[1]*r+d[2]*h)/det;
  if (t< -eps || s+t>1+eps) return false;
  const distance=(i*q+j*r+k*h)/det;
  if (!(distance>min && distance<hit[0])) return false;
  hit[0]=distance;
  hit[1]=eps?Math.max(0,Math.min(1,s)):s;
  hit[2]=eps?Math.max(0,Math.min(1-hit[1],t)):t;
  return true;
}

function along(o:Vector,d:Vector,t:number):Vector {
  return [o[0]+d[0]*t,o[1]+d[1]*t,o[2]+d[2]*t];
}

// Sliding flow along the surface, independent of triangle winding.
// The shield receives incident minus outgoing momentum.
function tangent(p:Float64Array,[a,b,c]:Triangle,f:Vector,keep:number):Vector {
  const edge=(i:number):Vector=>[p[i*3]-p[a*3],p[i*3+1]-p[a*3+1],p[i*3+2]-p[a*3+2]];
  const n=unit(cross(edge(b),edge(c)));
  const normal=f[0]*n[0]+f[1]*n[1]+f[2]*n[2];
  return [(f[0]-normal*n[0])*keep,(f[1]-normal*n[1])*keep,(f[2]-normal*n[2])*keep];
}

// Refit once per cast. A part beyond the expanded segment cannot
// intercept this cone. A turned ray has its own, narrower bounds.
function bounds(p:Float64Array,part:PlumePart) {
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for (const tri of part.triangles) for (const i of tri) for (let k=0;k<3;k++) {
    const x=p[3*i+k];
    lo[k]=Math.min(lo[k],x);
    hi[k]=Math.max(hi[k],x);
  }
  return {lo,hi};
}
function overlaps(box:ReturnType<typeof bounds>,a:Vector,b:Vector,r:number) {
  for (let k=0;k<3;k++)
    if (box.lo[k]>Math.max(a[k],b[k])+r || box.hi[k]<Math.min(a[k],b[k])-r) return false;
  return true;
}

export class DirectPlume {
  readonly parts:PlumePart[];
  readonly heat:ExhaustHeat;
  readonly force:Float64Array;
  readonly loads:Float64Array; // sum of reaction magnitudes by part
  candidates=0; // parts overlapping the last primary cone

  constructor(nodes:number,parts:PlumePart[]) {
    this.parts=parts;
    this.heat=new ExhaustHeat(nodes);
    this.force=new Float64Array(3*nodes);
    this.loads=new Float64Array(parts.length);
  }

  // Call once per engine. The cone spreads the footprint, while each
  // sample carries an equal share of axial momentum and fuel heat.
  // Returns the fraction first hitting a part, before any deflection.
  cast(p:Float64Array,burn:EngineBurn,shape:Nozzle,traces?:Trace[],floor?:PlumeFloor) {
    const turns=shape.maxTurns??1;
    if (!Number.isInteger(turns) || turns<0 || turns>16) throw RangeError('Expected 0 to 16 plume turns');
    this.candidates=0;
    const [x,y,z]=burn.exhaust;
    const thrust=Math.sqrt(x*x+y*y+z*z);
    if (!thrust) return 0;
    const axis=unit(burn.exhaust);
    const side=unit(cross(axis,Math.abs(axis[1])<.9?[0,1,0]:[1,0,0]));
    const up=cross(side,axis);
    const boxes=this.parts.map(part=>bounds(p,part));
    const tip=along(burn.nozzle,axis,shape.reach);
    const direct:number[]=[];
    for (let i=0;i<boxes.length;i++)
      if (overlaps(boxes[i],burn.nozzle,tip,shape.radius+shape.reach*shape.spread)) direct.push(i);
    this.candidates=direct.length;
    if (!this.candidates && !floor && !traces) return 0;
    const hit:Vector=[0,0,0];
    const incident:Vector=[x/disk.length,y/disk.length,z/disk.length];
    const dose=burn.fuelKg*availablePerKg/disk.length;
    let stopped=0;
    for (const [u,v] of disk) {
      const origin:Vector=[0,0,0],dir:Vector=[0,0,0];
      for (let k=0;k<3;k++) {
        const offset=u*side[k]+v*up[k];
        origin[k]=burn.nozzle[k]+shape.radius*offset;
        dir[k]=axis[k]+shape.spread*offset;
      }
      let o=origin,d=dir,remaining=shape.reach,f=incident,j=dose;
      let previous:Triangle|undefined;
      for (let leg=0;leg<=turns;leg++) {
        const turned=leg>0;
        const ground=floor?.intersect?.(o,d,remaining) ??
          (floor && d[1]<0 ? (floor.y-o[1])/d[1] : Infinity);
        let part=ground>=0 && ground<remaining ? -2 : -1;
        hit[0]=part===-2?ground:remaining;
        const end=turned?along(o,d,hit[0]):tip;
        let winner:Triangle|undefined;
        const count=turned?boxes.length:direct.length;
        for (let n=0;n<count;n++) {
          const i=turned?n:direct[n];
          if (turned && !overlaps(boxes[i],o,end,1e-8)) continue;
          for (const tri of this.parts[i].triangles) {
            if (tri===previous) continue;
            if (intersect(p,o,d,tri,hit,turned?1e-8:0)) { winner=tri; part=i; }
          }
        }
        if (!winner && part===-1 && !traces) break;
        const at=along(o,d,hit[0]);
        if (traces) traces.push({origin:o,part,end:at,turned});
        if (part===-2) floor!.receive(at,f,j,shape.reach-remaining+hit[0],turned);
        if (!winner) break;
        if (!turned) stopped++;
        const keep=leg===turns?0:Math.min(1,this.parts[part].deflect??0);
        const out:Vector=keep>0?tangent(p,winner,f,keep):[0,0,0];
        // Compare the cutoff to the original sample. Heat follows the
        // fraction of this leg's momentum left after the turn.
        const magnitude=keep>0?Math.hypot(...out):0;
        const residual=magnitude*disk.length/thrust;
        const carry=residual>1e-8 ? Math.min(1,turned?magnitude/Math.hypot(...f):residual) : 0;
        const reaction=carry?along(f,out,-1):f;
        this.loads[part]+=!turned && !carry?thrust/disk.length:Math.hypot(...reaction);
        // Preserve moment by applying the reaction at the contact point.
        for (let k=0;k<3;k++) {
          const id=winner[k],share=k?hit[k]:1-(hit[1]+hit[2]);
          for (let m=0;m<3;m++) this.force[3*id+m]+=reaction[m]*share;
          this.heat.pending[id]+=j*(1-carry)*share;
        }
        if (!carry) break;
        previous=winner;
        remaining-=hit[0];
        o=at;
        d=unit(out);
        f=out;
        j*=carry;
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
