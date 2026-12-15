/** Broad phase for debris leaving a plot. Only the nearby standing hulls
 * enter a local solver. Intact plots share the same immutable geometry. */
import type { Site, Structure, Vec } from './structures.ts';
import type { Shard } from './split-solid.ts';

export interface Hull {
  member:number;
  shape:Shard;
  xyz:Float64Array;
}

const templates = new WeakMap<Structure,Hull[]>();
export function intactHulls(model:Structure) {
  let hulls = templates.get(model);
  if (!hulls) {
    hulls = [];
    for (const [member,p] of model.parts.entries()) {
      if (!p.solid) continue;
      const shape = p.solid;
      const xyz = Float64Array.from(shape.vertices.flatMap(v=>v.map((x,k)=>x+p.center[k])));
      hulls.push({member,shape,xyz});
    }
    templates.set(model,hulls);
  }
  return hulls;
}

export function changeFrame(from:Site, to:Site, [x,y,z]:Vec, direction=false):Vec {
  const dx = (from.turn ? z : x) + (direction ? 0 : from.x-to.x);
  const dz = (from.turn ? -x : z) + (direction ? 0 : from.z-to.z);
  return to.turn ? [-dz,y,dx] : [dx,y,dz];
}

export interface Neighbour {
  id:number;
  site:Site;
  hulls:Hull[];
  settled?:boolean;
}

const cell = 10;
interface Plot {id:number; left:number; right:number; back:number; front:number; top:number}
export class PlotIndex {
  private grid = new Map<number,Map<number,Plot[]>>();
  private piles = new Map<number,Neighbour>();
  private retired = new Map<number,{keys:Set<number>; cells:Set<Plot[]>}>();
  private readonly stride:number;
  constructor(sites:Site[]) {
    this.stride = sites.length;
    const sizes = new Map<Structure,Vec>();
    for (const [id,s] of sites.entries()) {
      let half = sizes.get(s.model);
      if (!half) {
        half = [0,0,0];
        for (const {xyz} of intactHulls(s.model)) {
          for (let i=0;i<xyz.length;i++) half[i%3] = Math.max(half[i%3],Math.abs(xyz[i]));
        }
        sizes.set(s.model,half);
      }
      if (!half[1]) continue;
      const dx = half[s.turn ? 2 : 0], dz = half[s.turn ? 0 : 2];
      this.add({id,left:s.x-dx,right:s.x+dx,back:s.z-dz,front:s.z+dz,top:half[1]});
    }
  }

  private add(plot:Plot, cells?:Set<Plot[]>) {
    for (let x=Math.floor(plot.left/cell);x<=Math.floor(plot.right/cell);x++) {
      if (!this.grid.has(x)) this.grid.set(x,new Map());
      const row = this.grid.get(x)!;
      for (let z=Math.floor(plot.back/cell);z<=Math.floor(plot.front/cell);z++) {
        if (!row.has(z)) row.set(z,[]);
        const list = row.get(z)!;
        list.push(plot);
        cells?.add(list);
      }
    }
  }

  // Each retired hull gets its own negative key. A single shard in range
  // no longer pulls in every other piece of the same building.
  pile(key:number) { return this.piles.get(key); }

  ordered(found:Set<number>) {
    // Preserve the original plot order and within-plot hull order.
    return [...found].sort((a,b)=>a<0 && b<0 ?
      ((a+1)%this.stride - (b+1)%this.stride || b-a) : a-b);
  }

  forget(id:number) {
    const pile = this.retired.get(id);
    if (!pile) return;
    for (const list of pile.cells) {
      for (let j=list.length-1;j>=0;j--) if (pile.keys.has(list[j].id)) list.splice(j,1);
    }
    for (const key of pile.keys) this.piles.delete(key);
    this.retired.delete(id);
  }

  settle(id:number, site:Site, hulls:Hull[]) {
    this.forget(id);
    if (!hulls.length) return;
    const cells = new Set<Plot[]>(), keys = new Set<number>();
    this.retired.set(id,{keys,cells});
    for (const [i,hull] of hulls.entries()) {
      const key = -1-id-i*this.stride, {xyz} = hull;
      keys.add(key);
      this.piles.set(key,{id:key,site,hulls:[hull],settled:true});
      let left=Infinity, right=-Infinity, back=Infinity, front=-Infinity, top=-Infinity;
      for (let j=0;j<xyz.length;j+=3) {
        const x = site.x+(site.turn ? xyz[j+2] : xyz[j]);
        const z = site.z+(site.turn ? -xyz[j] : xyz[j+2]);
        left=Math.min(left,x); right=Math.max(right,x);
        back=Math.min(back,z); front=Math.max(front,z);
        top=Math.max(top,xyz[j+1]);
      }
      this.add({id:key,left,right,back,front,top},cells);
    }
  }

  query(id:number, site:Site, pose:Float64Array, first:number, count:number, found:Set<number>) {
    let left=Infinity, right=-Infinity, back=Infinity, front=-Infinity, low=Infinity;
    for (let j=first*3;j<(first+count)*3;j+=3) {
      const x = site.x+(site.turn ? pose[j+2] : pose[j]);
      const z = site.z+(site.turn ? -pose[j] : pose[j+2]);
      left=Math.min(left,x); right=Math.max(right,x);
      back=Math.min(back,z); front=Math.max(front,z);
      low=Math.min(low,pose[j+1]);
    }
    // Include the next tick before the narrow phase tests the exact faces.
    const pad = 1;
    left-=pad; right+=pad; back-=pad; front+=pad;
    for (let x=Math.floor(left/cell);x<=Math.floor(right/cell);x++) {
      const row = this.grid.get(x);
      if (!row) continue;
      for (let z=Math.floor(back/cell);z<=Math.floor(front/cell);z++) {
        const plots = row.get(z);
        if (!plots) continue;
        for (const p of plots) if (p.id!==id && p.left<=right && p.right>=left &&
            p.back<=front && p.front>=back && p.top>=low-pad) found.add(p.id);
      }
    }
  }
}
