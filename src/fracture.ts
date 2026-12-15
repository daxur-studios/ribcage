/** On-demand fracture. Each disturbed site gets a local world.
 * Intact sites have neither nodes nor per-step work. */
import { CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE } from './commands.ts';
import { Core, EVENT_FREEZE, EVENT_JOINT_BROKEN } from './core.ts';
import { World } from './world.ts';
import { PlotIndex, changeFrame, intactHulls, type Hull, type Neighbour } from './city-contacts.ts';
import { containsPoint, splitSolid, solidSize, type Shard } from './split-solid.ts';
import { bearing, coaxial, connect, socket } from './bearings.ts';
import { firstContact, impactDamage, materials, releaseVelocity, unseatTicks, type Contact } from './rubble.ts';
import type { Member, Site, Structure, Vec } from './structures.ts';

const stride = 8;
const firePeriod = 18; // fixed 60 Hz ticks, accelerated for the experiment
export const ROCK_RADIUS = .46;
export interface Rock { radius: number; mass: number; speed: number }
export const defaultRock: Rock = {radius:ROCK_RADIUS, mass:340, speed:18};
export type Action = 'fire' | 'rock';
export type Aim = [number,number] | {point: Vec; outward: Vec};
const kgPerPoint = 16;
export const memberMass = (p: Member) => p.weight * kgPerPoint;
function fragile(p: Member) {
  const [thin,span] = [...p.size].sort((a,b)=>a-b);
  return p.solid!.volume>=3 || span>=6*thin;
}
const adjacent = (p: Member, q: Member) => p.center.every((x, k) =>
  Math.abs(x - q.center[k]) <= (p.size[k] + q.size[k]) / 2 + .015);

export interface Fragment {
  parent: number;
  shape: Shard;
  scale: number;
  first: number;
  anchored: boolean;
  charred: boolean;
}
export const PROXY_SCALE = .86;

// Render slots never move, even across sleep. Solver slots only exist for
// debris released since the last wake. Standing faces are static colliders.
interface Release { first: number; count: number; nodeMass: number; velocity?: Vec }
interface Pivot {
  member: number;
  base: number;
  top: number;
  torn: boolean;
  assembly: number[];
}
const faceLoops = new WeakMap<Shard,Uint32Array>();
function loopsOf(shape: Shard) {
  let loops = faceLoops.get(shape);
  if (!loops) {
    const words: number[] = [];
    for (const {loop} of shape.faces) {
      words.push(loop.length);
      for (const v of loop) words.push(shape.vertices.indexOf(v));
    }
    loops = Uint32Array.from(words);
    faceLoops.set(shape,loops);
  }
  return loops;
}

function standingPose(parts: Member[]) {
  const pose = new Float64Array(parts.length*24);
  let j = 0;
  for (const p of parts) for (const v of p.solid!.vertices) {
    for (let k=0;k<3;k++) pose[j++] = p.center[k]+v[k];
  }
  return pose;
}

function launch(batch: CommandBatch, node:number, target:Vec, direction:Vec = [0,0,1], rock = defaultRock) {
  const [x,y,z] = direction;
  const time = 5/rock.speed;
  batch.addNode(target[0]+5*x, target[1]+4.905*time*(time+1/60)+5*y, target[2]+5*z, 1/rock.mass, rock.radius);
  const force = -rock.mass*60*rock.speed;
  batch.addForce(node, x*force, y*force, z*force);
}

function intact(model: Structure) {
  return new Map(model.parts.map((part,i)=>[i,[part.solid!]]));
}

// The sight and the actual throw run the same fixed steps. Only the caller
// of a live throw can apply damage. The sight never advances a site's world.
function flight(core: Core, parts: Member[], standing: Map<number,Shard[]>, target:number, aim?: Aim, rock = defaultRock) {
  const p = parts[target];
  if (!p?.solid) throw new RangeError('Expected a solid target');
  const face = aim && !Array.isArray(aim) ? aim : undefined;
  const outward: Vec = face?.outward ?? [0,0,1];
  const point: Vec = face?.point ?? [Array.isArray(aim) ? aim[0] : p.center[0],
    Array.isArray(aim) ? aim[1] : p.center[1],p.center[2]+p.size[2]/2];
  const length = Math.hypot(...outward);
  if (![length,rock.radius,rock.mass,rock.speed].every(x=>Number.isFinite(x) && x>0) ||
      !point.every(Number.isFinite)) throw new RangeError('Invalid rock trajectory');
  const batch = new CommandBatch();
  launch(batch,0,point,outward.map(x=>x/length) as Vec,rock);
  const world = new World(core);
  if (world.apply(batch).rejected) {
    world.free();
    throw new Error('Rejected rock launch');
  }
  let steps = 0;
  const {mass,radius} = rock;
  return {
    position:world.positions(), done:false,
    step() {
      const prev = this.position;
      world.step();
      this.position = world.positions();
      const start: Vec = [prev[0],prev[1],prev[2]];
      const delta = start.map((x,k)=>this.position[k]-x) as Vec;
      const hit = firstContact(parts,standing,start,delta,radius,mass,1/60);
      const ground = delta[1]<0 ? (radius-start[1])/delta[1] : Infinity;
      steps++;
      this.done = !!hit || ground<=1 || steps>=90;
      if (this.done) {
        const t = Math.max(0,Math.min(1,ground,hit?.fraction ?? 1));
        for (let k=0;k<3;k++) this.position[k] = start[k]+delta[k]*t;
      }
      return hit && hit.fraction<=ground ? hit : undefined;
    },
    free() { world.free(); },
  };
}

export class Ruin {
  private current: Structure;
  get model() { return this.current; }
  readonly rows: Uint32Array;
  readonly burning = new Set<number>();
  readonly loose = new Set<number>();
  readonly consumed = new Set<number>();
  readonly split = new Set<number>();
  readonly fragments: Fragment[] = [];
  private readonly standing: Map<number,Shard[]>;
  // Failed bearings stop transmitting load immediately. Their dependants
  // remain solid and hittable until the joint pulls clear.
  private readonly releaseAt = new Map<number,number>();
  get pendingCollapse() { return this.releaseAt.size; }
  // Only a moving span can need a hinge. Solver joint IDs and their
  // three fixed reference nodes last until this local world retires.
  private readonly pivots = new Map<number,Pivot>();
  private joints = 0;
  get hanging() { return this.pivots.size; }
  private readonly bearingLimits = new Map<number,number>();
  strength(i: number) {
    const k = i*stride;
    return this.rows[k+7] ? 0 : Math.min(this.rows[k+1]-this.rows[k+5],this.bearingLimits.get(i) ?? Infinity);
  }
  contact?: Contact;
  missed = false;
  rockRadius = ROCK_RADIUS;
  // Retired rubble only needs a static hull in a shared collision space.
  private readonly settled = new Set<number>();
  settledHulls() {
    const hulls:Hull[] = [];
    if (!this.settled.size) return hulls;
    const add = (member:number, first:number, shape:Shard) => {
      if (this.settled.has(first)) hulls.push({member,shape,
        xyz:this.positions!.subarray(first*3,(first+shape.vertices.length)*3)});
    };
    for (const i of this.loose) add(i,i*8,this.model.parts[i].solid!);
    for (const f of this.fragments) add(f.parent,f.first,f.shape);
    return hulls;
  }
  private readonly riders = new Map<number,{node: number; count: number}>();
  // Rebuilt in exactly the order of the local convex contact scene.
  private readonly fixedShapes: {member:number;shape:Shard; neighbour?:Neighbour}[] = [];
  private boundary?: Hull[];
  get obstacles() { return this.boundary ?? intactHulls(this.model); }
  private neighbours: Neighbour[] = [];
  private plot?: Site;
  readonly outgoing: {id:number;hit:Contact}[] = [];
  private readonly movingShapes = new Map<number,{member:number;shape:Shard}>();
  readonly secondaryBreaks: {tick:number; source:number; target:number}[] = [];
  private segments = 0;
  private solidContacts = false;
  get movingPieces() { return this.segments; }
  /** Subset still in the shared contact pass, eligible to wake on impact. */
  get sleepingPieces() { return this.world && this.solidContacts ? this.core.ruinSleeping(this.world.host) : 0; }
  get debrisHost() { return this.solidContacts && this.riders.size ? this.world?.host : undefined; }
  readonly core: Core;
  world?: World;
  positions?: Float64Array;
  age = 0;
  quiet = 0;
  lastChange = 0;
  rock = -1;
  impact = 0;
  finished = false;
  private flight?: ReturnType<typeof flight>;
  get projectile() { return this.flight?.position; }
  get ready() { return !this.flight && !this.burning.size; }

  static preview(core: Core, model: Structure, previous?: Ruin, target = model.target, aim?: Aim, rock = defaultRock) {
    const site = previous?.model===model ? previous : undefined;
    const remaining = site ? site.pendingCollapse ? new Map(site.standing) : site.standing : intact(model);
    const shot = flight(core,model.parts,remaining,target,aim,rock);
    try {
      const path = [shot.position];
      let contact: Contact | undefined;
      while (!shot.done) {
        // The live step releases due pieces before sweeping this tick.
        if (site?.pendingCollapse) for (const [i,tick] of site.releaseAt) {
          if (tick===site.age+path.length) remaining.delete(i);
        }
        contact = shot.step();
        path.push(shot.position);
      }
      return {path, contact};
    } finally { shot.free(); }
  }

  constructor(core: Core, model: Structure, action?: Action, target = model.target, aim?: Aim, rock = defaultRock) {
    this.current = model;
    this.rows = model.rows.slice();
    this.core = core;
    const p = model.parts[target];
    if (!p) throw new RangeError('Unknown member');
    this.standing = p.solid ? intact(model) : new Map();
    if (!action) {
      this.finished = true;
    } else if (p.solid) {
      this.finished = !this.attack(action,target,aim,rock);
    } else if (action === 'fire') {
      if (p.material === 'wood') this.burning.add(target);
      else this.finished = true;
    } else this.activate(aim ? Array.isArray(aim) ? [aim[0],aim[1],p.center[2]] : aim.point : p.center);
  }

  // Switch poses of an intact assembly between throws. Variants share the
  // same support table and all stationary members. A split member owns its
  // cut faces in the original frame and cannot be moved by this operation.
  repose(next: Structure) {
    if (!this.ready || next.rows!==this.model.rows || next.parts.length!==this.model.parts.length) return false;
    const moved = next.parts.flatMap((p,i)=>p===this.model.parts[i] ? [] : [i]);
    if (moved.some(i=>!next.parts[i].solid || this.split.has(i) || this.rows[i*stride+7])) return false;
    this.current = next;
    this.boundary = undefined;
    for (const i of moved) {
      const p = next.parts[i];
      this.standing.set(i,[p.solid!]);
      this.positions?.set(standingPose([p]),i*24);
    }
    if (this.world && this.solidContacts) this.core.ruinGeometry(this.world.host,this.geometry());
    return true;
  }

  // A point only sets up the trajectory. The rock can miss, hit a different
  // member or pass through a hole, even when the original target has fallen.
  attack(action: Action, target: number, aim?: Aim, rock = defaultRock) {
    const p = this.model.parts[target];
    if (!this.ready || !p?.solid) return false;
    if (action==='fire') {
      if (p.material!=='wood' || this.rows[target*stride+7] || p.fixed) return false;
      this.burning.add(target);
    } else {
      this.flight = flight(this.core,this.model.parts,this.standing,target,aim,rock);
      this.rockRadius = rock.radius;
    }
    this.finished = false;
    this.contact = undefined;
    this.missed = false;
    this.impact = 0;
    return true;
  }

  private apply(batch: CommandBatch) {
    if (this.world!.apply(batch).rejected) {
      this.dispose();
      throw new Error('Rejected local fracture commands');
    }
  }

  private activate(rockTarget?: Vec) {
    this.world = new World(this.core);
    const batch = new CommandBatch();
    batch.setTerrain(65, 65, -32, -32, 1, .95);
    batch.setContact(.8, 2);
    const nodes: boolean[] = [], beams: boolean[] = [];
    if (this.model.parts[0].solid) {
      this.positions ??= standingPose(this.model.parts);
      this.apply(batch);
      return;
    }
    for (const part of this.model.parts) {
      const start = nodes.length;
      const thin = Math.min(...part.size);
      const r = Math.min(.23, thin*.38, thin*.46-.012);
      const scale = part.size.map(length => 1-2*(r+.012)/length);
      const corners = Array.from({length:8},(_,c) => {
        const v = part.size.map((length,k) => (c & (1<<k) ? 1 : -1)*length/2*scale[k]);
        if (part.pitch) v[1] = (c&2 ? 1 : -1)*part.size[1]*scale[1]/2 +
          v[0]*part.pitch[0]+v[2]*part.pitch[1];
        return v;
      });
      for (let c = 0; c < 8; c++) {
        const xyz = part.center.map((v,k) => v+corners[c][k]) as Vec;
        batch.addNode(...xyz, 0, r);
        nodes.push(true);
        for (let k = 0; k < 3; k++) if (c & (1 << k)) {
          batch.addBeam(start + c, start + (c ^ (1 << k)), {
            rest: Math.hypot(...corners[c].map((v,j) => v-corners[c^(1<<k)][j])),
            compliance: .00001, damping: 20, yieldStrain: 1, breakStrain: 2,
          });
          beams.push(true);
        }
      }
    }
    if (rockTarget) {
      this.rock = nodes.length;
      launch(batch,this.rock,rockTarget);
      nodes.push(true);
    }
    batch.allCollide('nodes', nodes);
    batch.allCollide('beams', beams);
    this.apply(batch);
    this.positions = this.world.positions();
  }

  // Transfer one wave across declared bonds. Topology belongs to the asset.
  private tearSeams(processed: Set<number>) {
    const tears = new Map<number,Vec>();
    for (const [i,p] of this.model.parts.entries()) {
      if (!p.seams || !this.rows[i*stride+7] || processed.has(i) || this.consumed.has(i) || this.loose.has(i)) continue;
      for (const j of p.seams) {
        const q = this.model.parts[j];
        if (q.fixed || this.rows[j*stride+7]) continue;
        const loss = Math.round(q.capacity*materials[q.material].bondLoss);
        this.rows[j*stride+5] += loss;
        tears.set(j,p.center.map((x,k)=>Math.max(-q.size[k]/2,Math.min(q.size[k]/2,x-q.center[k]))) as Vec);
      }
    }
    return tears;
  }

  // Supports precede their loads. A two-ended span loses its first
  // required end, a redundant span waits for its last working end.
  // Repeated damage can bring a release forward, never postpone it.
  private scheduleCollapse(struck?: Map<number,Contact>) {
    for (const [i,p] of this.model.parts.entries()) {
      const k = i*stride;
      if (this.rows[k+7]!==2 || !this.standing.has(i)) continue;
      if (struck?.has(i)) {
        this.releaseAt.delete(i);
        continue;
      }
      const times: number[] = [];
      for (const slot of [k+3,k+4]) {
        const j = this.rows[slot]-1;
        if (j>=0 && this.rows[j*stride+7]) times.push(this.releaseAt.get(j) ?? this.age);
      }
      // A cut can remove the bearing patch of a still-standing support.
      const lost = times.length ? p.required===2 ? Math.min(...times) : Math.max(...times) : this.age;
      const tick = this.fastened(i) ? lost : lost+unseatTicks(p);
      if (tick<(this.releaseAt.get(i) ?? Infinity)) this.releaseAt.set(i,tick);
    }
  }

  private endSocket(member:number) {
    const p = this.model.parts[member];
    if (p.material!=='wood' || p.required!==2 || this.rows[member*stride+7]!==2 ||
        this.split.has(member) || fragile(p)) return;
    const seats = p.supports.filter(i=>!this.rows[i*stride+7] &&
      bearing(p,[p.solid!],new Set(),this.model.parts[i],this.standing.get(i))>1e-8);
    if (seats.length!==1) return;
    const base = seats[0];
    const pins = socket(p,this.model.parts[base],this.standing.get(base)!);
    if (pins) return {base,pins};
  }

  // Both supports must move at once, about the same horizontal edge.
  // Cut panels and independently failing supports still fall separately.
  private fastened(i:number) {
    const p = this.model.parts[i];
    if (!p.fastened || this.split.has(i) || this.burning.has(i) || p.supports.length!==2) return false;
    const [a,b] = p.supports;
    if (!this.releaseAt.has(a) || this.releaseAt.get(a)!==this.releaseAt.get(b)) return false;
    const left = this.endSocket(a), right = this.endSocket(b);
    if (!left || !right || left.base!==right.base) return false;
    return coaxial(this.model.parts[a],left.pins,this.model.parts[b],right.pins);
  }

  private fractureSolids(releases: Release[], hits?: Map<number,Contact>) {
    // Each pass either finishes or consumes another failed member. Only
    // the first pass gets the impact. Fire has already been charged once.
    const processed = new Set(this.releaseAt.keys());
    const struck = hits;
    for (;;) {
      const tears = this.tearSeams(processed);
      for (let i=0;i<this.model.parts.length;i++) {
        if (this.rows[i*stride+7]) processed.add(i);
      }
      if (tears.size) this.core.resolveSupports(this.rows);
      this.scheduleCollapse(struck);
      this.cutSolids(releases,tears,hits);
      hits = undefined;
      this.checkBearings(releases);
      if (!this.model.parts.some((_,i)=>this.rows[i*stride+7] && !processed.has(i))) break;
    }
  }

  private checkBearings(releases: Release[]) {
    const {parts} = this.model;
    this.bearingLimits.clear();
    // Supports precede their loads. Remove disconnected pieces before
    // measuring the next member so a floating shard cannot support it.
    for (const [i,p] of parts.entries()) {
      const k = i*stride;
      if (p.fixed || this.rows[k+7] || !(this.split.has(i) || p.supports.some(j=>this.split.has(j)))) continue;
      const pieces = this.standing.get(i)!;
      const roots = new Set<Shard>();
      const seats: number[] = [];
      const live: number[] = [];
      if (!p.supports.length) seats.push(bearing(p,pieces,roots));
      for (const j of p.supports) {
        if (this.rows[j*stride+7]) continue;
        const fraction = bearing(p,pieces,roots,parts[j],this.standing.get(j));
        if (fraction>1e-8) {
          live.push(j);
          seats.push(fraction);
        }
      }
      if (live.length<p.required || !roots.size) {
        this.rows[k+7] = 2;
        continue;
      }
      if (live.length!==p.supports.length) {
        // A redundant bearing may disappear while its parent still stands.
        // Let the normal solver redirect the load to the remaining support.
        this.rows[k+3] = live[0]+1;
        this.rows[k+4] = 0;
      }
      if (roots.size<pieces.length) {
        connect(pieces,roots);
        if (roots.size<pieces.length) {
          const lost = this.fragments.filter(f=>f.parent===i && f.anchored && !roots.has(f.shape));
          this.standing.set(i,pieces.filter(s=>roots.has(s)));
          this.releasePieces(releases,p,lost);
        }
      }
      // The weakest required seat bounds the load. Don't add this loss
      // to impact damage or use it to eject more material on a later hit.
      const fraction = p.required===2 ? Math.min(...seats) : Math.max(...seats);
      if (fraction<1-1e-8) this.bearingLimits.set(i,Math.max(1,Math.floor(p.capacity*fraction)));
    }
    const scratch = this.rows.slice();
    for (const [i,limit] of this.bearingLimits) {
      const k = i*stride;
      scratch[k+5] = Math.max(scratch[k+5],parts[i].capacity-limit);
    }
    this.core.resolveSupports(scratch);
    for (let k=7;k<scratch.length;k+=stride) this.rows[k] = scratch[k];
  }

  private releasePieces(releases: Release[], p: Member, release: Fragment[], hit?: Contact) {
    const total = p.solid!.volume;
    const releasedMass = release.reduce((s,f)=>s+memberMass(p)*f.shape.volume/total,0);
    for (const f of release) {
      f.anchored = false;
      const {vertices,volume,center} = f.shape;
      const nodeMass = memberMass(p)*volume/total/vertices.length;
      const velocity = hit && releaseVelocity(hit,center.map((v,k)=>v+p.center[k]) as Vec,releasedMass);
      releases.push({first:f.first,count:vertices.length,nodeMass,velocity});
    }
    if (release.length) this.lastChange = this.age;
  }

  // Subdivide a solid once. Later hits only remove remaining material.
  private cutSolids(releases: Release[], tears: Map<number,Vec>, hits?: Map<number,Contact>, attached?: Set<number>) {
    if (this.model.maxPieces===1) return;
    const extra: number[] = [];
    let node = this.positions!.length/3;
    for (const [i,p] of this.model.parts.entries()) {
      if (p.fixed || attached?.has(i) || this.releaseAt.has(i) || !this.standing.get(i)?.length) continue;
      const cause = this.rows[i*stride+7];
      const hit = hits?.get(i);
      const seam = tears.get(i);
      if (!cause && !hit && !seam) continue;
      const burning = this.burning.has(i);
      const total = p.solid!.volume;
      const damaged = this.rows[i*stride+5]/p.capacity;
      const fraction = damaged*materials[p.material].spall;
      // Small unsupported elements fall whole. Thin sheets and large volumes
      // break under their own weight when their bearings disappear.
      const collapse = cause===2 || cause===3;
      if (!this.split.has(i) && !seam && !hit && !(collapse && fragile(p)) &&
          !(burning && !this.lastChange)) continue;
      const local: Vec = hit ? hit.point.map((x,k)=>x-p.center[k]) as Vec : seam ?? [0,0,0];
      const pieces = this.fragments.filter(f=>f.parent===i);
      if (!pieces.length) {
        const seed = (i+1)*7919 + Math.round(local[0]*991 + local[1]*313 + local[2]*631);
        const count = Math.min(this.model.maxPieces ?? Infinity, hit ? Math.min(20,8+Math.ceil(total/2)) : seam ? 10 :
          collapse ? Math.min(9,2+Math.ceil(total/3)) : 4);
        if (!cause && fraction<.5/count) continue;
        for (const shape of splitSolid(p,seed,count,local)) {
          const f = {parent:i,shape,scale:.985,first:node,anchored:true,charred:burning};
          pieces.push(f);
          this.fragments.push(f);
          const mean = shape.center.map((_,k)=>shape.vertices.reduce((s,v)=>s+v[k],0)/shape.vertices.length);
          for (const v of shape.vertices) {
            for (let k=0;k<3;k++) extra.push(p.center[k]+mean[k]+(v[k]-mean[k])*f.scale);
            node++;
          }
        }
        this.split.add(i);
      }
      // On the first cut, the contacted shape is the parent. A nearby
      // centroid alone could remove a chip behind the actual contact.
      const touched = hit?.shape===p.solid ? pieces.find(f=>containsPoint(f.shape,local))?.shape : hit?.shape;
      const distance = (f:Fragment) => f.shape===touched ? -1 :
        Math.hypot(...f.shape.center.map((x,k)=>x-local[k]));
      const bonded = pieces.filter(f=>f.anchored).sort((a,b)=>distance(a)-distance(b));
      let remaining = bonded.reduce((s,f)=>s+f.shape.volume,0);
      const release: Fragment[] = [];
      for (const f of bonded) {
        if (!cause && remaining<=total*(1-fraction)) break;
        remaining -= f.shape.volume;
        release.push(f);
      }
      this.standing.set(i,bonded.slice(release.length).map(f=>f.shape));
      this.releasePieces(releases,p,release,hit);
    }
    if (extra.length) {
      const pose = new Float64Array(node*3);
      pose.set(this.positions!);
      pose.set(extra,this.positions!.length);
      this.positions = pose;
    }
  }

  // Older beam-proxy examples still use a single destructive contact.
  private fractureProxies(batch: CommandBatch, hit?: Vec, struck?: number) {
    const parts = this.model.parts;
    const candidates: {p: Member; i: number; distance: number}[] = [];
    let node = this.positions!.length / 3;
    for (const [i,p] of parts.entries()) {
      const cause = this.rows[i*stride+7];
      if (!cause || cause===2 || p.role==='roof') continue;
      const distance = hit && i!==struck ? Math.hypot(...p.center.map((v,k)=>v-hit[k])) : -1;
      if (hit ? distance<1.55 : this.burning.has(i)) candidates.push({p,i,distance});
    }
    const direct = candidates.sort((a,b)=>a.distance-b.distance).slice(0,hit ? 7 : 1);
    for (const [rank,{p,i}] of direct.entries()) {
      const local = p.center.map((v,k) => hit ? hit[k]-v : 0) as Vec;
      const count = !hit ? 4 : rank === 0 ? 9 : p.material === 'wood' ? 4 : 3;
      const seed = (i+1)*7919 + Math.round(local[0]*991 + local[1]*313);
      const shards = splitSolid(p,seed,count,local);
      if (shards.length < 2) continue;
      this.split.add(i);
      const size = solidSize(p);
      const total = size[0]*size[1]*size[2];
      for (const shape of shards) {
        const [x,y,z] = shape.center;
        const dx = x-local[0], dy = y-local[1];
        // Leave broken ends bonded to the footing or to an intact neighbour.
        // Stubs no longer carry the load of an entire member.
        const reach = Math.hypot(dx,dy,z-local[2]);
        const anchored = p.material === 'wood'
          ? (p.role === 'post' || p.role === 'picket') && y < -size[1]*.26
            && shape.vertices.some(v => v[1] === -size[1]/2)
          : rank > 0 &&
            reach > 1.08 && parts.some((other,j) => {
            if (this.rows[j*stride+7] || !adjacent(p,other)) return false;
            return shape.vertices.some(v => v.every((u,k) =>
              Math.abs(p.center[k]+u-other.center[k]) <= other.size[k]/2+.016));
          });
        // A small inset keeps neighbouring chips from starting in contact.
        const scale = PROXY_SCALE;
        this.fragments.push({parent:i,shape,scale,first:node,anchored,charred:!hit && this.burning.has(i)});
        const vs = shape.vertices;
        const mean = p.center.map((_,k) => vs.reduce((s,v) => s+v[k],0)/vs.length);
        const r = Math.min(.054, Math.cbrt(shape.volume)*.083);
        const nodeMass = memberMass(p) * shape.volume / total / vs.length;
        const segment = this.segments;
        if (!anchored) batch.addSegment(NO_SEGMENT, SEG_NEVER_LIVE, 0, 0);
        for (const v of vs) {
          const pos = v.map((u,k) => p.center[k]+mean[k]+(u-mean[k])*scale) as Vec;
          batch.addNode(...pos, anchored ? 0 : 1/nodeMass, r);
          if (!anchored) batch.setNodeSegment(node,segment);
          node++;
        }
        batch.setCollide('nodes',node-vs.length,vs.map(() => true));
        if (anchored) continue;
        batch.makeRigid(this.segments++);
        // Eject front chips towards the viewer, deeper pieces into the breach.
        const speed = hit ? Math.min(1,this.impact/5000) : .22;
        for (let j = 0; j < vs.length; j++) {
          const s = nodeMass * 60 * speed;
          batch.addForce(node-vs.length+j, s*(2.1*dx+2*x), s*(1.35+dy+1.8*y),
            s*((z > 0 ? 2.2 : -3) + z*5 + vs[j][1]*1.8));
        }
      }
    }
  }

  private resolve(hits?: Map<number,Contact>, struck?: number, hit?: Vec) {
    const contact = struck === undefined ? undefined : this.model.parts[struck].center;
    this.core.resolveSupports(this.rows);
    const batch = new CommandBatch();
    const releases: Release[] = [];
    if (!this.world && (hits || this.model.parts.some((_,i) => this.rows[i*stride+7]))) this.activate();
    if (!this.world) return; // fire can weaken a member before anything moves
    const solids = !!this.model.parts[0].solid;
    if (solids) this.fractureSolids(releases,hits);
    else if (!this.lastChange) this.fractureProxies(batch,hit,struck);
    this.detach(batch,releases,contact,undefined,hits);
    // Another hit or fire can take the last socket away mid-swing.
    for (const [joint,pivot] of this.pivots) {
      const {member,base} = pivot;
      const {parts} = this.model;
      if (this.rows[base*stride+7] || !socket(parts[member],parts[base],this.standing.get(base)!))
        this.pullFree(joint);
    }
  }

  private releaseDue() {
    const due: number[] = [];
    for (const [i,tick] of this.releaseAt) if (tick<=this.age) due.push(i);
    if (!due.length) return;
    const attached = new Set(due.filter(i=>this.fastened(i) &&
      this.releaseAt.get(this.model.parts[i].supports[0])!<=this.age));
    for (const i of due) this.releaseAt.delete(i);
    // The support and seam damage was already resolved at failure. Only
    // cut and activate this wave, without charging any damage again.
    const releases: Release[] = [];
    this.cutSolids(releases,new Map(),undefined,attached);
    this.detach(new CommandBatch(),releases,undefined,attached);
  }

  private detach(batch: CommandBatch, releases: Release[], contact?: Vec, attached?: Set<number>, hits?: Map<number,Contact>) {
    const solids = !!this.model.parts[0].solid;
    const failed = this.consumed.size + this.loose.size;
    for (const [i, p] of this.model.parts.entries()) {
      if (!this.rows[i * stride + 7] || this.releaseAt.has(i) || this.loose.has(i) || this.consumed.has(i)) continue;
      this.lastChange = this.age;
      this.standing.delete(i);
      const burned = this.burning.delete(i);
      if (this.split.has(i) || (burned && (solids || p.role !== 'picket') && this.rows[i * stride + 7] !== 2)) {
        // Remove the original contact proxy so it cannot block the fragments.
        if (!p.solid) {
          for (let b = 0; b < 12; b++) batch.deleteBeam(i * 12 + b);
          for (let n = 0; n < 8; n++) batch.deleteNode(i * 8 + n);
        }
        this.consumed.add(i);
        continue;
      }
      this.loose.add(i);
      if (solids) {
        const hit = hits?.get(i);
        releases.push({first:i*8,count:8,nodeMass:memberMass(p)/8,velocity:hit && releaseVelocity(hit,p.center,memberMass(p))});
        continue;
      }
      const segment = this.segments++;
      batch.addSegment(NO_SEGMENT, SEG_NEVER_LIVE, 0, 0);
      for (let c = 0; c < 8; c++) {
        const n = i * 8 + c;
        batch.setInvMass(n, 8 / memberMass(p));
        batch.setNodeSegment(n, segment);
      }
      batch.makeRigid(segment);
      const [x, y] = p.center;
      const dx = x - (contact?.[0] ?? 0);
      const kick = contact ? Math.max(0, 1 - Math.hypot(dx, y - contact[1]) / 2.4) : 0;
      const scale = memberMass(p) * 60;
      if (contact && kick > 0) {
        for (let c = 0; c < 8; c++) {
          batch.addForce(i * 8 + c, scale * dx * kick / 12, scale * kick * .06,
            -scale * kick * (c & 2 ? .87 : .78));
        }
      } else batch.addForce(i * 8 + 7, scale * .32 * Math.sign(x), 0, scale * .85);
    }
    const rebuild = solids && (!this.solidContacts || failed !== this.consumed.size + this.loose.size || releases.length>0);
    if (releases.length) this.addDebris(batch,releases,attached);
    if (batch.count) this.apply(batch);
    if (rebuild) {
      this.core.ruinGeometry(this.world!.host,this.geometry());
      this.solidContacts=true;
    }
  }

  private addDebris(batch: CommandBatch, releases: Release[], attached?: Set<number>) {
    const pose = this.positions!;
    let node = this.world!.nodeCount;
    const hinges = new Map<number,Pivot>();
    // Preserve the source vertex order within a wave. Contact pairs are
    // visited in node order even when damage released the closest chip first.
    releases.sort((a,b)=>a.first-b.first);
    for (const {first,count,nodeMass,velocity} of releases) {
      const segment = this.segments++;
      this.riders.set(first,{node,count});
      batch.addSegment(NO_SEGMENT,SEG_NEVER_LIVE,0,0);
      const radius = first<this.model.parts.length*8 ? .009 : .011;
      for (let j=0;j<count;j++) {
        const k = (first+j)*3;
        batch.addNode(pose[k],pose[k+1],pose[k+2],1/nodeMass,radius);
        batch.setNodeSegment(node++,segment);
      }
      batch.makeRigid(segment);
      if (velocity) {
        const force = velocity.map(x=>x*nodeMass*60) as Vec;
        for (let j=node-count;j<node;j++) batch.addForce(j,...force);
      }
      if (first>=this.model.parts.length*8) continue;
      const member = first/8, p = this.model.parts[member];
      if (attached?.has(member)) {
        const [a,b] = p.supports.map(j=>hinges.get(j)!);
        if (a.assembly!==b.assembly) {
          batch.makeRigid(a.assembly[0],b.assembly[0]);
          const previous = b.assembly;
          a.assembly.push(...previous);
          for (const h of hinges.values()) if (h.assembly===previous) h.assembly = a.assembly;
        }
        batch.makeRigid(segment,a.assembly[0]);
        a.assembly.push(segment);
        continue;
      }
      const seat = this.endSocket(member);
      if (!seat) continue;
      const {base,pins} = seat;
      const anchor = node, rider = node-count;
      for (const i of pins) {
        const k = (first+i)*3;
        batch.addNode(pose[k],pose[k+1],pose[k+2],0,0);
        node++;
      }
      batch.addJoint(anchor,anchor+1,anchor+2,rider+pins[0],rider+pins[1],rider+pins[2]);
      const joint = this.joints++;
      const capacity = Math.max(1,p.capacity-this.rows[member*stride+5]);
      batch.setJointPinBreak(joint,capacity*kgPerPoint*9.81);
      const pivot = {member,base,top:pins[2],torn:false,assembly:[segment]};
      this.pivots.set(joint,pivot);
      hinges.set(member,pivot);
    }
    // A later release rewrites the full record. Keep reference nodes out
    // of collision even after the joint has torn.
    const flags = Array<boolean>(node).fill(false);
    for (const {node:start,count} of this.riders.values()) flags.fill(true,start,start+count);
    batch.allCollide('nodes',flags);
  }

  private breakSocket(joint:number) {
    const pivot = this.pivots.get(joint);
    if (!pivot) return;
    this.pivots.delete(joint);
    const group = pivot.assembly;
    if (group.length<2) return;
    // Every segment inherits the assembly's current motion. The body
    // frames change, so refresh the contact axes before the next step.
    const batch = new CommandBatch();
    while (group.length>1) {
      const segment = group.pop()!;
      batch.releaseRigid(segment);
      batch.makeRigid(segment);
    }
    this.apply(batch);
    this.core.ruinGeometry(this.world!.host,this.geometry());
  }

  private pullFree(joint: number) {
    const pivot = this.pivots.get(joint)!;
    if (pivot.torn) return;
    // The socket has no grip left. Let the next nonzero pin load tear
    // the joint in the solver, preserving the body's velocity and spin.
    const batch = new CommandBatch();
    batch.setJointPinBreak(joint,1e-6);
    this.apply(batch);
    pivot.torn = true;
  }

  nearby(index:PlotIndex, id:number, site:Site) {
    const found = new Set<number>();
    if (this.solidContacts) for (const [first,{count}] of this.riders)
      index.query(id,site,this.positions!,first,count,found);
    return index.ordered(found);
  }

  surround(site:Site, next:Neighbour[]) {
    if (this.neighbours.length===next.length && next.every(({id,hulls},i)=>
      this.neighbours[i].id===id && this.neighbours[i].hulls===hulls)) return;
    this.neighbours = next;
    this.plot = site;
    if (this.world && this.solidContacts) this.core.ruinGeometry(this.world.host,this.geometry());
  }

  private geometry() {
    this.fixedShapes.length = 0;
    this.movingShapes.clear();
    const records: {node?:number; xyz?:Float64Array; shape:Shard; loops:Uint32Array}[] = [];
    const pose = this.positions!;
    const boundary: Hull[] = [];
    let size = 0;
    const add = (member:number,first:number,shape:Shard) => {
      if (this.settled.has(first)) return;
      const node = this.riders.get(first)?.node;
      if (node===undefined) boundary.push({member,shape,xyz:pose.subarray(first*3,(first+shape.vertices.length)*3)});
      else this.movingShapes.set(node,{member,shape});
      if (node===undefined) return;
      const loops = loopsOf(shape);
      size += 3+loops.length;
      records.push({node,shape,loops});
    };
    this.model.parts.forEach((p,i) => {
      if (!this.consumed.has(i) && !this.split.has(i) && !p.fixed) add(i,i*8,p.solid!);
    });
    for (const f of this.fragments) add(f.parent,f.first,f.shape);
    // Retain identity while merely refreshing neighbouring plots. Otherwise
    // two adjacent ruins would invalidate one another's cache every tick.
    if (!this.boundary || this.boundary.length!==boundary.length ||
        boundary.some((h,i)=>this.boundary![i].shape!==h.shape)) this.boundary = boundary;
    const fixed = ({member,shape,xyz}:Hull, neighbour?:Neighbour) => {
      if (neighbour) {
        xyz = xyz.slice();
        const from = neighbour.site, to = this.plot!;
        const dx = from.x-to.x, dz = from.z-to.z;
        for (let j=0;j<xyz.length;j+=3) {
          const x = (from.turn ? xyz[j+2] : xyz[j])+dx;
          const z = (from.turn ? -xyz[j] : xyz[j+2])+dz;
          xyz[j] = to.turn ? -z : x;
          xyz[j+2] = to.turn ? x : z;
        }
      }
      const loops = loopsOf(shape);
      size += 3+loops.length+xyz.length*2;
      this.fixedShapes.push({member,shape,neighbour});
      records.push({xyz,shape,loops});
    };
    for (const hull of boundary) fixed(hull);
    for (const n of this.neighbours) for (const hull of n.hulls) fixed(hull,n);
    // Scene::read accepts either a compact rider range or embedded xyz.
    const data = new Uint32Array(size);
    let k = 0;
    for (const {node,xyz,shape,loops} of records) {
      data[k++] = node ?? 0xffffffff;
      data[k++] = shape.vertices.length;
      data[k++] = shape.faces.length;
      if (xyz) {
        data.set(new Uint32Array(xyz.buffer,xyz.byteOffset,xyz.length*2),k);
        k += xyz.length*2;
      }
      data.set(loops,k);
      k += loops.length;
    }
    return data;
  }

  private heat() {
    const parts = this.model.parts;
    for (const i of [...this.burning]) {
      if (this.releaseAt.has(i)) continue;
      this.rows[i * stride + 6] = 1;
      // A burning joint can ignite touching timber. Never jump a gap or cross stone.
      if (this.rows[i * stride + 5] !== 4) continue;
      parts.forEach((p, j) => {
        if (p.material === 'wood' && !this.rows[j * stride + 7] &&
            (adjacent(parts[i],p) || p.supports.includes(i) || parts[i].supports.includes(j))) this.burning.add(j);
      });
    }
    this.resolve();
  }

  private strike(w:World, rock:number) {
    const hit = w.core.impacts(w.host)
      .filter(h => (h.nodeA === rock && h.nodeB < rock) || (h.nodeB === rock && h.nodeA < rock))
      .sort((a, b) => b.impulse - a.impulse)[0];
    if (!hit || hit.impulse <= 0) return;
    this.impact = hit.impulse;
    const node = Math.min(hit.nodeA, hit.nodeB);
    const struck = Math.floor(node/8);
    const center = this.model.parts[struck].center;
    const point: Vec = [hit.x,hit.y,hit.z];
    this.model.parts.forEach((p, i) => {
      const d = Math.hypot(...p.center.map((v, k) => v - center[k]));
      this.rows[i * stride + 5] = Math.round(Math.min(150, hit.impulse / 32) * Math.max(0, 1 - d / 2.15));
    });
    this.resolve(undefined,struck,point);
  }

  // All corners in a landing have already shared a single solver impulse.
  // Add damage from simultaneous falls, cutting once at the hardest blow
  // per member. The last thrown rock remains available to the sight and UI.
  private landDebris(landings: NonNullable<ReturnType<Core['ruinHits']>>) {
    const hits = new Map<number,Contact & {source:number}>();
    for (const landing of landings) {
      const {member,shape,neighbour} = this.fixedShapes[landing.fixed];
      if (neighbour?.settled) continue;
      const source = this.movingShapes.get(landing.node)!;
      if (!neighbour && (this.rows[member*stride+7] || source.member===member)) continue;
      const transfer = materials[this.model.parts[source.member].material].transfer;
      const hit = {...landing,member,shape,source:source.member,fraction:1,impulse:landing.impulse*transfer,
        radius:Math.cbrt(source.shape.volume*3/(4*Math.PI))};
      if (neighbour) {
        hit.point = changeFrame(this.plot!,neighbour.site,hit.point);
        hit.normal = changeFrame(this.plot!,neighbour.site,hit.normal,true);
        this.outgoing.push({id:neighbour.id,hit});
        continue;
      }
      const damage = impactDamage(this.model.parts[member],hit);
      if (!damage) continue;
      this.rows[member*stride+5] += damage;
      const previous = hits.get(member);
      if (!previous || previous.impulse*previous.speed<hit.impulse*hit.speed) hits.set(member,hit);
    }
    if (!hits.size) return;
    this.resolve(hits);
    for (const [target,{source}] of hits) {
      if (this.rows[target*stride+7]) this.secondaryBreaks.push({tick:this.age,source,target});
    }
  }

  get remaining(): ReadonlyMap<number,Shard[]> { return this.standing; }

  /** External contacts in local coordinates share the ordinary fracture path. */
  receive(contacts: Contact[]) {
    const hits = new Map<number,Contact>();
    for (const hit of contacts) {
      const i = hit.member, p = this.model.parts[i];
      if (p.fixed || !this.standing.get(i)?.includes(hit.shape)) continue;
      const damage = impactDamage(p,hit);
      if (!damage) continue;
      this.rows[i*stride+5] += damage;
      const old = hits.get(i);
      if (!old || old.speed*old.impulse<hit.speed*hit.impulse) hits.set(i,hit);
    }
    if (!hits.size) return false;
    // A dent in a whole section only needs a support check. No moving bodies yet.
    if (this.model.maxPieces===1 && !this.world) {
      this.core.resolveSupports(this.rows);
      if (![...this.standing.keys()].some(i=>this.rows[i*stride+7])) return true;
    }
    this.finished = false;
    this.resolve(hits);
    return true;
  }

  step() {
    this.prepareStep();
    this.solveStep();
  }

  /** Run releases first so every city contact sees this tick's live faces. */
  prepareStep() {
    if (this.finished) return;
    this.age++;
    if (this.releaseAt.size) this.releaseDue();
    if (this.flight) {
      const hit = this.flight.step();
      if (hit) {
        this.contact = hit;
        this.impact = hit.impulse;
        this.receive([hit]);
      }
      if (this.flight.done) {
        this.missed = !this.contact;
        this.flight.free();
        this.flight = undefined;
        if (!this.world) this.dispose();
      }
    }
    if (this.burning.size && this.age % firePeriod === 0) this.heat();
  }

  solveStep() {
    if (!this.world) return;
    if (this.solidContacts) this.core.ruinStep(this.world.host);
    else this.world.step();
    const landings = this.solidContacts && this.core.ruinHits(this.world.host);
    for (const e of this.world.events()) {
      if (e.kind===EVENT_FREEZE) throw new Error('Debris solver froze');
      if (e.kind===EVENT_JOINT_BROKEN) this.breakSocket(e.index);
    }
    if (this.rock >= 0 && !this.impact) this.strike(this.world,this.rock);
    const previous = this.positions!;
    const solved = this.world.positions();
    if (this.solidContacts) {
      this.positions = previous.slice();
      for (const [first,{node,count}] of this.riders) {
        this.positions.set(solved.subarray(node*3,(node+count)*3),first*3);
      }
      for (const [joint,{member,top}] of this.pivots) {
        const p = this.model.parts[member], k = (member*8+top)*3;
        const travel = p.solid!.vertices[top].map((x,j)=>this.positions![k+j]-p.center[j]-x);
        if (Math.hypot(...travel)>=materials[p.material].slip) this.pullFree(joint);
      }
    } else this.positions = solved;
    if (landings) this.landDebris(landings);
    const moved = (first: number, count: number) => {
      for (let j = first*3; j < (first+count)*3; j++) if (Math.abs(previous[j] - this.positions![j]) > .002) return true;
      return false;
    };
    const moving = [...this.loose].some(i => moved(i*8,8)) ||
      this.fragments.some(f => !f.anchored && moved(f.first,f.shape.vertices.length));
    this.quiet = moving ? 0 : this.quiet + 1;
    // Keep a cheap static visual after settling. Cap the lifetime of jittering
    // rubble too. A rolling rock is cosmetic once the collision has occurred.
    const since = this.age - this.lastChange;
    if (this.ready && !this.releaseAt.size && ((since >= 150 && this.quiet >= 40) || since >= 360)) this.dispose();
  }

  dispose() {
    this.releaseAt.clear();
    this.flight?.free();
    this.flight = undefined;
    if (this.model.parts[0].solid) {
      for (const i of this.loose) this.settled.add(i*8);
      for (const f of this.fragments) if (!f.anchored) this.settled.add(f.first);
      this.segments = this.quiet = 0;
      this.pivots.clear();
      this.joints = 0;
      this.riders.clear();
      this.neighbours = [];
      this.fixedShapes.length = 0;
      this.movingShapes.clear();
      this.solidContacts = false;
    }
    this.world?.free();
    this.world = undefined;
    this.finished = true;
  }
}

export class FractureCity {
  readonly sites: Site[];
  readonly core: Core;
  readonly damaged = new Map<number, Ruin>();
  readonly active = new Set<number>();

  private index?: PlotIndex;
  // Some stress fixtures intentionally overlap independent trials. Scenes
  // with physical plot coordinates opt into a common collision space.
  constructor(core: Core, sites: Site[], options: {sharedSpace?:boolean} = {}) {
    this.core = core;
    this.sites = sites;
    if (options.sharedSpace) this.index = new PlotIndex(sites);
  }

  receive(id: number, contacts: Contact[]) {
    const site = this.sites[id];
    if (!site?.model.parts[0].solid) return false;
    const ruin = this.damaged.get(id) ?? new Ruin(this.core,site.model);
    if (!ruin.receive(contacts)) return false;
    this.damaged.set(id,ruin);
    if (!ruin.finished) this.active.add(id);
    return true;
  }

  repose(id: number, next: Structure) {
    const site = this.sites[id], ruin = this.damaged.get(id);
    if (site.model.rows!==next.rows || (ruin && !ruin.repose(next))) return false;
    site.model = next;
    if (this.index) {
      this.index = new PlotIndex(this.sites);
      for (const [i,r] of this.damaged) this.index.settle(i,this.sites[i],r.settledHulls());
    }
    return true;
  }

  start(id: number, action: Action, target?: number, aim?: Aim, rock = defaultRock) {
    const site = this.sites[id];
    if (!site) throw new RangeError('Unknown structure');
    const previous = this.damaged.get(id);
    if (site.model.parts[0].solid && previous?.model===site.model) {
      if (!previous.attack(action,target ?? site.model.target,aim,rock)) return;
      this.active.add(id);
      return previous;
    }
    const ruin = new Ruin(this.core, site.model, action, target, aim, rock);
    if (ruin.finished) return;
    this.reset(id);
    this.damaged.set(id, ruin);
    this.active.add(id);
    return ruin;
  }

  step() {
    // Snapshot the standing geometry before any solver runs. Secondary
    // damage on other plots is applied once, after all local solves.
    const ordered = [...this.active].sort((a,b)=>a-b);
    for (const id of ordered) this.damaged.get(id)!.prepareStep();
    const plots = [];
    if (this.index) for (const id of ordered) {
      const ruin = this.damaged.get(id)!;
      if (ruin.debrisHost===undefined) continue;
      const {x,z,turn} = this.sites[id];
      plots.push({host:ruin.debrisHost,x,z,turn});
      const nearby = ruin.nearby(this.index,id,this.sites[id]);
      ruin.surround(this.sites[id],nearby.map(i=>this.index!.pile(i) ?? {id:i,site:this.sites[i],
        hulls:this.damaged.get(i)?.obstacles ?? intactHulls(this.sites[i].model)}));
    }
    if (plots.length) this.core.debrisContacts(plots);
    const impacts = new Map<number,Contact[]>();
    for (const id of ordered) {
      const ruin = this.damaged.get(id)!;
      ruin.solveStep();
      for (const {id:target,hit} of ruin.outgoing) {
        if (!impacts.has(target)) impacts.set(target,[]);
        impacts.get(target)!.push(hit);
      }
      ruin.outgoing.length = 0;
      if (ruin.finished) {
        this.active.delete(id);
        this.index?.settle(id,this.sites[id],ruin.settledHulls());
      }
    }
    for (const [id,hits] of impacts) this.receive(id,hits);
  }

  reset(id: number) {
    this.index?.forget(id);
    this.damaged.get(id)?.dispose();
    this.damaged.delete(id);
    this.active.delete(id);
  }
}
