/** Convex fracture in member-local metres. Faces wind outwards. The two
 * halves of each cut share their cap vertices, in opposite winding order. */
import type { Member, Vec } from './structures.ts';

// Both sides of a cut keep the same key even after further subdivisions.
interface Face { loop: Vec[]; interior: boolean; joint?: object }
export interface Shard {
  faces: Face[];
  vertices: Vec[];
  center: Vec;
  volume: number;
}

const sub = (a: Vec, b: Vec): Vec => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const dot = (a: Vec, b: Vec) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a: Vec, b: Vec): Vec =>
  [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const mix = (a: Vec, b: Vec, t: number) => a.map((v,k) => v + t * (b[k]-v)) as Vec;

function solid(faces: Face[]): Shard {
  const vertices = [...new Set(faces.flatMap(f => f.loop))];
  const origin = vertices[0], center: Vec = [0,0,0];
  let volume = 0;
  for (const {loop} of faces) {
    const a = loop[0];
    for (let j = 2; j < loop.length; j++) {
      const b = loop[j-1], c = loop[j];
      const v = dot(sub(a,origin), cross(sub(b,origin), sub(c,origin))) / 6;
      volume += v;
      for (let k = 0; k < 3; k++) center[k] += v * (origin[k]+a[k]+b[k]+c[k]) / 4;
    }
  }
  for (let k = 0; k < 3; k++) center[k] /= volume;
  return {faces, vertices, center, volume};
}

export interface SweepHit {
  fraction: number;
  point: Vec;
  normal: Vec;
}

/** Include a shared face on both sides. Stable cut order breaks ties. */
export function containsPoint(shape: Shard, point: Vec) {
  return shape.faces.every(({loop:[a,b,c]})=>{
    const normal = cross(sub(b,a),sub(c,a));
    return dot(normal,sub(point,a)) <= 1e-8*Math.hypot(...normal);
  });
}

// A swept sphere touches a convex polyhedron on a face, the cylindrical
// part of an edge, or a vertex. Test all three, including exposed cut caps.
// All inputs and the contact point are in the same (member-local) frame.
export function sweepSphere(shape: Shard, from: Vec, delta: Vec, radius: number): SweepHit | undefined {
  let first: SweepHit | undefined;
  const accept = (fraction: number, point: Vec, normal: Vec) => {
    if (fraction>=0 && fraction<=1 && (!first || fraction<first.fraction) && dot(normal,delta)<0)
      first = {fraction,point,normal};
  };
  const at = (t:number) => from.map((x,k)=>x+t*delta[k]) as Vec;
  function round(a:Vec, edge?:Vec) {
    const rel = sub(from,a);
    const perpendicular = (v:Vec) => {
      if (!edge) return v;
      const t = dot(v,edge)/dot(edge,edge);
      return v.map((x,k)=>x-t*edge[k]) as Vec;
    };
    const v = perpendicular(delta), w = perpendicular(rel);
    const A = dot(v,v), B = dot(w,v), C = dot(w,w)-radius*radius;
    const disc = B*B-A*C;
    if (A<1e-18 || B>=0 || disc<0) return;
    const t = Math.max(0,(-B-Math.sqrt(disc))/A);
    if (t>1 || (first && t>=first.fraction)) return;
    const center = at(t);
    let point = a;
    if (edge) {
      const u = dot(sub(center,a),edge)/dot(edge,edge);
      if (u<0 || u>1) return;
      point = a.map((x,k)=>x+u*edge[k]) as Vec;
    }
    const n = sub(center,point), len = Math.hypot(...n);
    if (len>0) accept(t,point,n.map(x=>x/len) as Vec);
  }
  for (const {loop} of shape.faces) {
    const a = loop[0];
    const n = cross(sub(loop[1],a),sub(loop[2],a)), len = Math.hypot(...n);
    if (!len) continue;
    const normal = n.map(x=>x/len) as Vec;
    const speed = dot(normal,delta), gap = dot(normal,sub(from,a));
    if (gap+Math.min(0,speed)>radius+1e-9) return;
    if (speed>=0 || gap<0) continue;
    const t = Math.max(0,(radius-gap)/speed);
    if (t>1 || (first && t>=first.fraction)) continue;
    const point = at(t).map((x,k)=>x-normal[k]*Math.min(gap,radius)) as Vec;
    if (loop.every((v,i)=>dot(cross(sub(loop[(i+1)%loop.length],v),sub(point,v)),normal)>=-1e-9))
      accept(t,point,normal);
  }
  for (const v of shape.vertices) round(v);
  for (const {loop} of shape.faces) for (let i=0;i<loop.length;i++) {
    const a=loop[i], b=loop[(i+1)%loop.length];
    if (shape.vertices.indexOf(a)<shape.vertices.indexOf(b)) round(a,sub(b,a));
  }
  return first;
}

/** The eight vertices keep their cube ordering for contact beams. A gable
 * narrows toward the ridge and a deck shears to its pitch before any cuts. */
export function memberSolid(p: Member, size = p.size) {
  const corners = Array.from({length:8}, (_,i) => {
    const v = size.map((d,k) => (i & (1<<k) ? .5 : -.5) * d) as Vec;
    if (p.footprint) [v[0],v[2]] = p.footprint[(i&1)+((i&4)>>1)];
    if (p.widths) v[0] = (i&1 ? .5 : -.5)*p.widths[i&4 ? 1 : 0];
    if (p.rises) v[1] += (i&1 ? .5 : -.5)*p.rises[i&2 ? 1 : 0];
    if (p.taper && (i & 2)) v[p.taper[1]] *= p.taper[0]/p.size[p.taper[1]];
    if (p.pitch) v[1] += v[0]*p.pitch[0]+v[2]*p.pitch[1];
    if (p.basePitch && !(i & 2)) v[1] += v[2]*p.basePitch;
    return v;
  });
  const shape = solid([[0,4,6,2],[1,3,7,5],[0,1,5,4],[2,6,7,3],[0,2,3,1],[4,5,7,6]]
    .map(ids => ({loop:ids.map(i => corners[i]), interior:false})));
  shape.vertices = corners;
  return shape;
}

function cut(part: Shard, normal: Vec, offset: number) {
  const halves: Face[][] = [[],[]];
  const intersections = new Map<number,Vec>();
  const next = new Map<Vec,Vec>();
  const ids = new Map(part.vertices.map((v,i) => [v,i]));
  const dist = part.vertices.map(v => dot(v, normal) - offset);
  // Never slice exactly through an existing vertex.
  if (dist.some(d => Math.abs(d) < 1e-8)) return;
  for (const {loop, interior, joint} of part.faces) {
    const sides: Vec[][] = [[],[]];
    const ends: Vec[] = [];
    for (let k = 0; k < loop.length; k++) {
      const a = loop[k], b = loop[(k+1)%loop.length];
      const i = ids.get(a)!, j = ids.get(b)!;
      const side = dist[i] < 0 ? 0 : 1;
      sides[side].push(a);
      if ((dist[i] < 0) === (dist[j] < 0)) continue;
      const edge = Math.min(i,j)*part.vertices.length + Math.max(i,j);
      let v = intersections.get(edge);
      if (!v) {
        v = mix(a,b,dist[i]/(dist[i]-dist[j]));
        intersections.set(edge,v);
      }
      ends[side] = v;
      sides[0].push(v);
      sides[1].push(v);
    }
    if (ends.length) next.set(ends[1],ends[0]);
    for (const [i, polygon] of sides.entries()) {
      if (polygon.length >= 3) halves[i].push({loop:polygon, interior, joint});
    }
  }
  if (next.size < 3) return;
  const cap: Vec[] = [];
  let v = next.keys().next().value!;
  for (let i = 0; i < next.size; i++) {
    cap.push(v);
    v = next.get(v)!;
  }
  const joint = {};
  halves[0].push({loop:cap, interior:true, joint});
  halves[1].push({loop:cap.slice().reverse(), interior:true, joint});
  return halves.map(solid);
}

export const solidSize = (p: Member) => p.solid ? p.size : p.size.map(v => v - .028) as Vec;

/** Seeded by member and contact. Bias timber cuts along the grain, then
 * break the resulting strips diagonally. Stop before creating tiny slivers. */
export function splitSolid(p: Member, seed: number, count: number, hit: Vec): Shard[] {
  const size = solidSize(p);
  const grain = size.indexOf(Math.max(...size));
  const random = () => ((seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 4294967296);
  const chunks = [p.solid ?? memberSolid(p,size)];
  const min = chunks[0].volume / (count * 6);
  for (let attempt = 0; chunks.length < count && attempt < count*2; attempt++) {
    const parent = chunks.reduce((a,b) => a.volume >= b.volume ? a : b);
    const n: Vec = [random()-.5, random()-.5, random()-.5];
    const span = size.map((_,k) => {
      const values = parent.vertices.map(v => v[k]);
      return Math.max(...values) - Math.min(...values);
    });
    if (p.material === 'wood') {
      const lengthwise = chunks.length <= Math.floor(count / 3);
      n[grain] = lengthwise ? (random()-.5)*.35* Math.min(...size)/size[grain] : .35;
      n[(grain+1)%3] += n[(grain+1)%3] < 0 ? -.45 : .45;
    } else {
      const axis = span.indexOf(Math.max(...span));
      n[axis] += n[axis] < 0 ? -.36 : .36;
    }
    const reach = Math.max(...parent.vertices.map(v => Math.abs(dot(sub(v,parent.center), n))));
    const bias = Math.max(-.25,Math.min(.25,dot(sub(hit,parent.center),n)/reach * .4));
    const offset = dot(parent.center,n) + (bias + (random()-.5)*.26) * reach;
    const pair = cut(parent,n,offset);
    if (pair?.every(c => c.volume > min)) chunks.splice(chunks.indexOf(parent),1,...pair);
  }
  return chunks;
}
