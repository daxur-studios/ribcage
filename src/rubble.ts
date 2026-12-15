import { sweepSphere, type Shard, type SweepHit } from './split-solid.ts';
import type { Member, Vec } from './structures.ts';

/** Approximate fracture properties in game load points. Toughness is the
 * normal impact energy per point for a cubic metre. Bond loss is the share
 * of a neighbour's capacity lost when a declared connection tears.
 * Transfer is the estimated fraction of a fall that reaches the target
 * as a sharp blow. Loose wood absorbs more in crushing and bending.
 * Slip is an approximate joint travel in metres before a load follows
 * its failed support, tuned for game scale. */
export const materials = {
  stone: { toughness: 315, bondLoss: .14, spall: .68, slip: .025, transfer: 1 },
  wood:  { toughness: 210, bondLoss: .08, spall: .48, slip: .055, transfer: .16 },
};

/** Fixed 60 Hz ticks to fall clear of a joint. Thin stock has less travel. */
export function unseatTicks(p: Member) {
  const drop = Math.min(materials[p.material].slip,Math.min(...p.size)/5);
  return Math.max(1,Math.round(60*Math.sqrt(2*drop/9.81)));
}

export interface Contact extends SweepHit {
  /** Outward motion from distributed pressure. */
  wave?: Vec;
  member: number;
  shape: Shard;
  speed: number;
  impulse: number;
  radius: number;
}

/** Sweep one free-flight step. Only standing material participates.
 * The selected member and camera are deliberately absent from this query. */
export function firstContact(parts: Member[], standing: ReadonlyMap<number,Shard[]>, from: Vec, delta: Vec,
  radius: number, mass: number, dt: number): Contact | undefined {
  let closest: Contact | undefined;
  for (const [member,shapes] of standing) {
    const p = parts[member];
    const start = from.map((x,k)=>x-p.center[k]) as Vec;
    // X/Z bounds are unchanged by elevation and pitch. The exact face
    // tests handle Y, including decks, tapered ends and sloping seats.
    if ([0,2].some(k=>Math.min(start[k],start[k]+delta[k])>p.size[k]/2+radius ||
        Math.max(start[k],start[k]+delta[k])< -p.size[k]/2-radius)) continue;
    for (const shape of shapes) {
      const hit = sweepSphere(shape,start,delta,radius);
      if (!hit || (closest && hit.fraction>=closest.fraction)) continue;
      const speed = -hit.normal.reduce((s,x,k)=>s+x*delta[k],0)/dt;
      closest = {...hit,member,shape,speed,impulse:mass*speed,radius,
        point:hit.point.map((x,k)=>x+p.center[k]) as Vec};
    }
  }
  return closest;
}

export function impactDamage(p: Member, hit: Contact) {
  const resistance = materials[p.material].toughness*Math.sqrt(p.solid!.volume);
  return Math.min(p.capacity,Math.round(.5*hit.impulse*hit.speed/resistance));
}

/** Share a bounded impulse among newly released fragments. Shallow chips
 * can spall off the free surface. Deeper pieces follow the inward normal.
 * Pieces losing support elsewhere start at rest and drop under gravity. */
export function releaseVelocity(hit: Contact, center: Vec, releasedMass: number): Vec {
  if (hit.wave) return hit.wave;
  const offset = center.map((x,k)=>x-hit.point[k]);
  const depth = -offset.reduce((v,x,k)=>v+x*hit.normal[k],0);
  const distance = Math.hypot(...offset);
  const share = Math.min(.4*hit.speed, .32*hit.impulse/releasedMass);
  const speed = share/(1+(distance/(hit.radius*4))**2);
  // Spall layer is roughly one projectile diameter. Clamp on both sides
  // because a previous cut may have exposed a deeply recessed facet.
  const rebound = Math.max(-1,Math.min(1,2-depth/hit.radius));
  return hit.normal.map((n,k)=>speed*(.68*rebound*n+.32*offset[k]/Math.max(distance,hit.radius))) as Vec;
}
