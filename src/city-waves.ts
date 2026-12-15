/** Bridge between world-space events and the local fracture worlds.
 * The visual experiment slows propagation to one metre per fixed tick.
 * Schedule once per standing member, in site then member order. */
import type { CoreBlast } from './core.ts';
import { memberMass, type FractureCity } from './fracture.ts';
import { firstContact, type Contact } from './rubble.ts';
import type { Shard } from './split-solid.ts';
import type { Site, Structure, Vec } from './structures.ts';

function local(s:Site, [x,y,z]:Vec):Vec {
  return s.turn ? [s.z-z,y,x-s.x] : [x-s.x,y,z-s.z];
}

const templates = new WeakMap<Structure,ReturnType<typeof bounds>>();
function bounds(model:Structure) {
  const standing = new Map<number,Shard[]>();
  const half = [0,0,0];
  for (const [i,p] of model.parts.entries()) {
    if (!p.solid) continue;
    standing.set(i,[p.solid]);
    for (const v of p.solid.vertices)
      for (let j=0;j<3;j++) half[j] = Math.max(half[j],Math.abs(p.center[j]+v[j]));
  }
  return {standing,half};
}
function template(m:Structure) {
  if (!templates.has(m)) templates.set(m,bounds(m));
  return templates.get(m)!;
}

/** A single closest contact across all plots, including previously cut faces. */
export function sweepCity(city:FractureCity, from:Vec, delta:Vec, radius:number, mass:number) {
  let best: {id:number; hit:Contact} | undefined;
  const next = from.map((x,k)=>x+delta[k]) as Vec;
  const minX = Math.min(from[0],next[0])-radius, maxX = Math.max(from[0],next[0])+radius;
  const minZ = Math.min(from[2],next[2])-radius, maxZ = Math.max(from[2],next[2])+radius;
  const minY = Math.min(from[1],next[1])-radius;
  for (let id=0;id<city.sites.length;id++) {
    const s = city.sites[id];
    const {standing,half} = template(s.model);
    const dx = half[s.turn ? 2 : 0], dz = half[s.turn ? 0 : 2];
    if (s.x+dx<minX || s.x-dx>maxX || s.z+dz<minZ || s.z-dz>maxZ || half[1]<minY) continue;
    const a = local(s,from), b = local(s,next);
    const live = city.damaged.get(id)?.remaining ?? standing;
    const hit = firstContact(s.model.parts,live,a,b.map((x,k)=>x-a[k]) as Vec,radius,mass,1/60);
    if (hit && (!best || hit.fraction<best.hit.fraction)) best = {id,hit};
  }
  return best;
}

interface Arrival {id:number; member:number; distance:number; direction:Vec}
export class CityWave {
  readonly event: CoreBlast;
  readonly arrivals = new Map<number,Arrival[]>();
  age = 0;
  get done() { return this.age>=this.event.radius; }
  constructor(city:FractureCity, event:CoreBlast) {
    this.event = event;
    for (const [id,s] of city.sites.entries()) {
      const origin = local(s,[event.x,event.y,event.z]);
      if (template(s.model).half.some((d,k)=>Math.abs(origin[k])>d+event.radius)) continue;
      for (const [member,p] of s.model.parts.entries()) {
        if (!p.solid || p.fixed) continue;
        const offset = p.center.map((x,k)=>x-origin[k]);
        const distance = Math.sqrt(offset.reduce((sum,x)=>sum+x*x,0));
        if (distance>event.radius) continue;
        const direction:Vec = distance ? offset.map(v=>v/distance) as Vec : [0,1,0];
        const tick = Math.max(1,Math.ceil(distance));
        if (!this.arrivals.has(tick)) this.arrivals.set(tick,[]);
        this.arrivals.get(tick)!.push({id,member,distance,direction});
      }
    }
  }

  advance(city:FractureCity) {
    const due = this.arrivals.get(++this.age);
    if (!due) return;
    this.arrivals.delete(this.age);
    const groups = new Map<number,Contact[]>();
    for (const {id,member,distance,direction} of due) {
      const s = city.sites[id], p = s.model.parts[member];
      const live = (city.damaged.get(id)?.remaining ?? template(s.model).standing).get(member);
      if (!live?.length) continue;
      // The remaining fraction approximates exposure after a previous cut.
      const shape = live.reduce((a,b)=>a.volume>=b.volume ? a : b);
      const fraction = live.reduce((sum,x)=>sum+x.volume,0)/p.solid!.volume;
      const [w,h,d] = p.size;
      const area = Math.abs(direction[0])*h*d + Math.abs(direction[1])*w*d + Math.abs(direction[2])*w*h;
      const impulse = city.core.fractureWave(distance,this.event)*area*fraction;
      if (!impulse) continue;
      const speed = impulse/(memberMass(p)*fraction);
      const wave = direction.map(x=>x*Math.min(22,speed*.65)) as Vec;
      const radius = Math.min(w,h,d)/2;
      const point = p.center.map((x,k)=>x+shape.center[k]-radius*direction[k]) as Vec;
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id)!.push({member,shape,point,normal:direction.map(x=>-x) as Vec,
        wave,radius,impulse,speed,fraction:1});
    }
    for (const [id,hits] of groups) city.receive(id,hits);
  }
}
