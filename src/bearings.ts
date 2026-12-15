/** Contact patches of the original solids, before the small render inset.
 * Only evaluated when damage changes the standing geometry. */
import { containsPoint, type Shard } from './split-solid.ts';
import type { Member, Vec } from './structures.ts';

const eps = 1e-8;
const zero: Vec = [0,0,0];
const sub = (a: Vec,b: Vec): Vec => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const dot = (a: Vec,b: Vec) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross = (a: Vec,b: Vec): Vec =>
  [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

interface Plane { normal: Vec; offset: number }
const planes = new WeakMap<Vec[],Plane>();
function plane(loop: Vec[]) {
  let p = planes.get(loop);
  if (!p) {
    const [a,b,c] = loop;
    const n = cross(sub(b,a),sub(c,a));
    const length = Math.hypot(...n);
    const normal = n.map(x=>x/length) as Vec;
    p = {normal,offset:dot(a,normal)};
    planes.set(loop,p);
  }
  return p;
}

// Clip a convex polygon (or a line seat) by the half spaces of a solid.
// Once we have the original bearing, only new cuts can reduce its area.
function clip(polygon: Vec[], solid: Shard, translation = zero, cutsOnly = true) {
  for (const face of solid.faces) {
    if (cutsOnly && !face.interior) continue;
    const {normal,offset} = plane(face.loop);
    const d = offset+dot(normal,translation);
    let a = polygon[polygon.length-1], da = dot(a,normal)-d;
    const next: Vec[] = [];
    for (const b of polygon) {
      const db = dot(b,normal)-d;
      if ((da > eps) !== (db > eps)) {
        const t = Math.max(0,Math.min(1,da/(da-db)));
        next.push(a.map((x,k)=>x+t*(b[k]-x)) as Vec);
      }
      if (db<=eps) next.push(b);
      a = b;
      da = db;
    }
    if (next.length<2) return [];
    polygon = next;
  }
  return polygon;
}

function area(loop: Vec[]) {
  let sum = 0;
  for (let i=2;i<loop.length;i++)
    sum += Math.hypot(...cross(sub(loop[i-1],loop[0]),sub(loop[i],loop[0])));
  return sum/2;
}

function length(loop: Vec[]) {
  let span = 0;
  for (let i=0;i<loop.length;i++) for (let j=0;j<i;j++)
    span = Math.max(span,Math.hypot(...sub(loop[i],loop[j])));
  return span;
}

// A plate under a sloping deck can touch along a line. A vault can bear
// sideways. Keep authored connections with no measurable seat (e.g. ties).
function seat(p: Member, base: Member | undefined, delta: Vec) {
  if (!base) return p.solid!.faces.find(f=>f.loop.every(v=>Math.abs(v[1]+p.center[1])<eps))?.loop;
  let edge: Vec[] | undefined;
  for (const {loop} of p.solid!.faces) {
    const {normal,offset} = plane(loop);
    const gap = Math.min(...base.solid!.vertices.map(v=>dot(normal,v)))+dot(normal,delta)-offset;
    if (Math.abs(gap)>eps) continue;
    const patch = clip(loop,base.solid!,delta,false);
    if (area(patch)>eps) return patch;
    if (length(patch)>eps) edge = patch;
  }
  return edge;
}

/** A timber end socket needs a real vertical contact face. A plank
 * resting on top of a ledge can already tip by contact alone. The two
 * lower corners form the pivot, the third measures withdrawal at the top. */
export function socket(p: Member, base: Member, below: Shard[]) {
  const delta = sub(base.center,p.center);
  const patch = seat(p,base,delta);
  if (!patch || area(patch)<=eps) return;
  const solid = p.solid!;
  for (const {loop} of solid.faces) {
    const {normal,offset} = plane(loop);
    if (Math.abs(normal[1])>eps || patch.some(v=>Math.abs(dot(normal,v)-offset)>eps)) continue;
    const [a,b,c] = [...loop].sort((u,v)=>u[1]-v[1]);
    if (Math.abs(a[1]-b[1])>eps || c[1]-a[1]<=eps) continue;
    // A thin remnant away from the pivot cannot hold either pin.
    const supported = (v:Vec) => below.some(s=>containsPoint(s,sub(v,delta)));
    if (!supported(a) || !supported(b)) return;
    return [a,b,c].map(v=>solid.vertices.indexOf(v)) as [number,number,number];
  }
}

/** Two sockets can swing as a unit only if their pin axes coincide. */
export function coaxial(a: Member, pinsA: number[], b: Member, pinsB: number[]) {
  const [origin,end] = pinsA.map(i=>a.solid!.vertices[i]);
  const axis = sub(end,origin), delta = sub(a.center,b.center);
  return pinsB.slice(0,2).every(i=>{
    const d = sub(sub(b.solid!.vertices[i],delta),origin);
    return Math.hypot(...cross(d,axis))<=eps*Math.hypot(...axis);
  });
}

/** Fraction of an authored bearing still in contact. Mark the pieces
 * actually resting on it, for the connectivity walk below. */
export function bearing(p: Member, pieces: Shard[], roots: Set<Shard>, base?: Member, below?: Shard[]) {
  const delta = base ? sub(base.center,p.center) : zero;
  const patch = seat(p,base,delta);
  if (!patch) {
    for (const piece of pieces) roots.add(piece);
    return 1;
  }
  const measure = area(patch)>eps ? area : length;
  let remaining = 0;
  for (const piece of pieces) {
    const part = clip(patch,piece);
    if (!part.length) continue;
    let contact = 0;
    if (!below) contact = measure(part);
    else for (const q of below) contact += measure(clip(part,q,delta));
    if (contact>eps) roots.add(piece);
    remaining += contact;
  }
  return Math.min(1,remaining/measure(patch));
}

/** Flood through matching cut faces. Further cuts can split a cap on
 * either side, so a common cut ID or a shared edge alone isn't a bond. */
export function connect(pieces: Shard[], roots: Set<Shard>) {
  for (const a of roots) {
    if (roots.size===pieces.length) break;
    for (const f of a.faces) {
      if (!f.joint) continue;
      const n = plane(f.loop).normal;
      for (const b of pieces) {
        if (roots.has(b)) continue;
        const opposite = b.faces.find(g=>g.joint===f.joint);
        if (opposite && dot(n,plane(opposite.loop).normal)<0 && area(clip(f.loop,b))>eps)
          roots.add(b);
      }
    }
  }
}
