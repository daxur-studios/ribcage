/** City-scale destruction playground. Everything here advances in 60 Hz ticks.
 * Presets, including resolution, are inputs chosen before an event. */
import { CommandBatch } from './commands.ts';
import { Core, EVENT_EXPLOSION } from './core.ts';
import { World } from './world.ts';
import { FractureCity } from './fracture.ts';
import { CityWave, sweepCity } from './city-waves.ts';
import { memberSolid } from './split-solid.ts';
import type { Member, Site, Structure, Vec } from './structures.ts';

export type District = 'villas'|'skyline'|'city';
export type Source = 'meteor'|'volcano'|'burst';
export type Scale = 'small'|'medium'|'large';
export type Detail = 'coarse'|'adaptive'|'fine';
export interface Setup { district:District; source:Source; scale:Scale; detail:Detail }
export const presets = {
  small:  {radius:14, level:5, size:1.1, rocks:9},
  medium: {radius:28, level:6.6, size:1.8, rocks:22},
  large:  {radius:54, level:10.6, size:2.7, rocks:46},
};
export const spans = {villas:2,skyline:3,city:7};
export const pitch = 10;

// Two parallel load paths per storey group. A villa has four quarters.
// The renderer hangs the façade, windows and roof off these same solids.
export function building(tiers:number, maxPieces:number):Structure {
  const parts:Member[] = [];
  const villa = !tiers;
  for (let i=0;i<(villa ? 4 : tiers*2);i++) {
    const side = i%2 ? 1 : -1, level = i>>1;
    const supports = !villa && level ? [i-2] : [];
    const p:Member = {
      role:villa ? 'wall' : 'tower',material:'stone',
      center:villa ? [side*1.6,2,level ? 1.5 : -1.5] : [side*1.55,2.5+5*level,0],
      size:villa ? [3.2,4,3] : [3.1,5,6.2],
      weight:villa ? 36 : 68,capacity:villa ? 110 : 120+68*(tiers-level),
      supports,required:supports.length,
    };
    p.solid = memberSolid(p);
    parts.push(p);
  }
  const rows = new Uint32Array(parts.length*8);
  parts.forEach((p,i)=>rows.set([p.weight,p.capacity,p.required,(p.supports[0] ?? -1)+1],8*i));
  return {kind:villa ? 'villa' : 'tower',target:0,parts,rows,maxPieces};
}

export function district(setup:Setup, target:Vec):Site[] {
  const sites:Site[] = [], n = spans[setup.district];
  const models = new Map<number,Structure>();
  for (let z=-n;z<=n;z++) for (let x=-n;x<=n;x++) {
    if (!x && !z) continue;
    const hash = ((x+9)*71+(z+9)*53+(x+9)*(z+9)*17);
    const high = setup.district!=='villas' && (z<0 ? hash%5!==1 : hash%4===1 && Math.abs(x)>1);
    const tiers = high ? 2+hash%5 : 0;
    if (!models.has(tiers)) models.set(tiers,building(tiers,setup.detail==='fine' ? 4 : 1));
    sites.push({x:x*pitch,z:z*pitch,turn:false,model:models.get(tiers)!});
  }
  if (setup.detail==='adaptive') {
    const d = (s:Site)=>(s.x-target[0])**2+(s.z-target[2])**2;
    // Stable tie breaks, independent of camera, rendering rate and machine.
    const close = sites.map((s,id)=>({s,id})).sort((a,b)=>d(a.s)-d(b.s)||a.id-b.id);
    for (const {s} of close.slice(0,3)) s.model = {...s.model,maxPieces:4};
  }
  return sites;
}

export interface Stone {pos:Vec; velocity:Vec; radius:number; meteor:boolean}
export interface Flash {tick:number; at:Vec; size:number; primary:boolean}
export class ImpactScene {
  readonly city:FractureCity;
  readonly world:World;
  readonly setup:Setup;
  readonly target:Vec;
  readonly stones:Stone[] = [];
  readonly waves:CityWave[] = [];
  readonly flashes:Flash[] = [];
  tick = 0;
  explosions = 0;
  ejectaHits = 0;
  private seed = 71;
  private random() { return (this.seed=(Math.imul(this.seed,1664525)+1013904223)>>>0)/4294967296; }
  get preset() { return presets[this.setup.scale]; }
  get done() {
    return this.tick>90 && !this.stones.length && !this.waves.length && !this.city.active.size && !this.flashes.length;
  }
  constructor(core:Core, setup:Setup, target:Vec=[0,0,0]) {
    this.setup = {...setup};
    this.target = setup.source==='volcano' ? [0,6,0] : [...target];
    this.city = new FractureCity(core,district(setup,this.target),{sharedSpace:true});
    this.world = new World(core);
    if (setup.source==='meteor') {
      const [x,y,z] = this.target;
      this.stones.push({pos:[x-13,y+42,z+5],velocity:[13,-37,-5],radius:this.preset.size,meteor:true});
    }
  }

  private scatter(at:Vec) {
    const volcano = this.setup.source==='volcano';
    const count = Math.ceil(this.preset.rocks*(volcano ? .78 : this.setup.source==='burst' ? .36 : 1));
    for (let i=0;i<count;i++) {
      const x = this.random()-.5, z = this.random()-.5;
      const reach = (2+this.random()*(4+this.preset.size*2))/Math.sqrt(x*x+z*z);
      const radius = (.2+.56*this.random())*(.65+.24*this.preset.size);
      const velocity:Vec = [x*reach,(volcano ? 15 : 8)+this.random()*10,z*reach];
      this.stones.push({pos:[at[0],at[1]+radius+.15,at[2]],velocity,radius,meteor:false});
    }
  }

  step() {
    const {source} = this.setup;
    this.tick++;
    let origin:Vec | undefined;
    if (source==='burst' && this.tick===14) origin = this.target;
    if (source==='volcano' && [14,49,84].includes(this.tick)) origin = this.target;
    for (let i=this.stones.length-1;i>=0;i--) {
      const stone = this.stones[i], {pos,velocity,radius,meteor} = stone;
      velocity[1] -= 9.81/60;
      const delta = velocity.map(v=>v/60) as Vec;
      const contact = sweepCity(this.city,pos,delta,radius,1800*radius**3);
      const floor = delta[1]<0 ? (radius-pos[1])/delta[1] : Infinity;
      const t = Math.min(floor,contact?.hit.fraction ?? Infinity);
      for (let k=0;k<3;k++) pos[k]+=delta[k]*Math.min(1,t);
      if (t>1) continue;
      if (contact && contact.hit.fraction<=floor) {
        this.city.receive(contact.id,[contact.hit]);
        if (!meteor) this.ejectaHits++;
      }
      if (meteor) origin = pos;
      else this.flashes.push({tick:this.tick,at:pos,size:radius,primary:false});
      this.stones.splice(i,1);
    }
    if (origin) {
      const batch = new CommandBatch();
      const {level,radius} = this.preset;
      batch.blast(...origin,level**3,radius);
      if (this.world.apply(batch).rejected) throw Error('Rejected city event');
    }
    this.world.step();
    for (const e of this.world.events()) if (e.kind===EVENT_EXPLOSION) {
      const event = this.world.core.blasts(this.world.host)[e.index];
      this.waves.push(new CityWave(this.city,event));
      const at:Vec = [event.x,event.y,event.z];
      this.flashes.push({tick:this.tick,at,size:this.preset.size,primary:true});
      this.scatter(at);
      this.explosions++;
    }
    for (const wave of this.waves) wave.advance(this.city);
    while (this.waves[0]?.done) this.waves.shift();
    while (this.flashes.length && this.tick-this.flashes[0].tick>90) this.flashes.shift();
    this.city.step();
  }
  dispose() {
    for (const id of this.city.damaged.keys()) this.city.reset(id);
    this.world.free();
  }
}
