/** City-scale destruction playground. Everything here advances in 60 Hz ticks.
 * Presets, including resolution, are inputs chosen before an event. */
import { CommandBatch } from './commands.ts';
import { Core, EVENT_EXPLOSION } from './core.ts';
import { World } from './world.ts';
import { FractureCity } from './fracture.ts';
import { CityWave, sweepCity } from './city-waves.ts';
import {
  applyGroundWavesToCity,
  MAX_GROUND_WAVES,
  WAVE_IMPACT,
  WAVE_QUAKE,
  waveExpired,
  type GroundWaveSpec,
} from './ground-wave.ts';
import {
  resolveImpactSpec,
  type CraterSpec,
  type EjectaSpec,
  type MeteorParams,
  type MeteorTrail,
  type ResolvedImpactSpec,
} from './meteor-spec.ts';
export type { MeteorParams, CraterSpec, MeteorTrail, ResolvedImpactSpec } from './meteor-spec.ts';
import { memberSolid } from './split-solid.ts';
import type { Member, Site, Structure, Vec } from './structures.ts';

export type District = 'villas'|'skyline'|'city';
export type Source = 'meteor'|'airburst'|'quake'|'volcano'|'burst';
export type Scale = 'small'|'medium'|'large';
export type Detail = 'coarse'|'adaptive'|'fine';
export interface Setup {
  district:District;
  source:Source;
  scale:Scale;
  detail:Detail;
  /** Opt into the shared Ground Wave foundation-shear path on meteor hits (always on for 'quake'). */
  groundWaves?:boolean;
  /** Global cap on simultaneous physical ejecta boulders (prevents shower blow-ups). */
  maxBoulders?:number;
  /** Optional independent meteor parameters overriding preset defaults. */
  meteor?:MeteorParams;
}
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

export interface Stone {
  pos:Vec;
  velocity:Vec;
  radius:number;
  meteor:boolean;
  startPos?:Vec;
  startTick?:number;
  angleDeg?:number;
}
export interface Flash {tick:number; at:Vec; size:number; primary:boolean}
export class ImpactScene {
  readonly city:FractureCity;
  readonly world:World;
  readonly setup:Setup;
  readonly target:Vec;
  readonly stones:Stone[] = [];
  readonly waves:CityWave[] = [];
  readonly groundWaves:GroundWaveSpec[] = [];
  readonly flashes:Flash[] = [];
  readonly trails:MeteorTrail[] = [];
  readonly craters:CraterSpec[] = [];
  lastSpec?:ResolvedImpactSpec;
  private pendingEjecta?:EjectaSpec;
  private pendingAirburst = false;
  tick = 0;
  explosions = 0;
  ejectaHits = 0;
  groundWaveHits = 0;
  private seed = 71;
  private random() { return (this.seed=(Math.imul(this.seed,1664525)+1013904223)>>>0)/4294967296; }
  get preset() { return presets[this.setup.scale]; }
  get done() {
    return this.tick>90 && !this.stones.length && !this.waves.length && !this.groundWaves.length && !this.city.active.size && !this.flashes.length;
  }
  constructor(core:Core, setup:Setup, target:Vec=[0,0,0]) {
    this.setup = {...setup};
    this.target = setup.source==='volcano' ? [0,6,0] : [...target];
    this.city = new FractureCity(core,district(setup,this.target),{sharedSpace:true});
    this.world = new World(core);
    if (setup.source==='meteor' || setup.source==='airburst') {
      const m = setup.source==='airburst'
        ? { angleDeg: 38, burstAltitude: 13, ...setup.meteor }
        : setup.meteor;
      this.spawnMeteor(this.target, m);
    }
  }

  /** Spawns an incoming meteor aimed at `at` with optional independent parameters. */
  spawnMeteor(at:Vec, params?:MeteorParams) {
    const [x,y,z] = at;
    const size = params?.size ?? this.preset.size;
    if (params?.angleDeg !== undefined) {
      const angleDeg = Math.max(10, Math.min(89, params.angleDeg));
      const rad = angleDeg * (Math.PI / 180);
      const speed = 40;
      const vx = Math.cos(rad) * speed;
      const vy = -Math.sin(rad) * speed;
      const flight = 1.1;
      const startPos:Vec = [x - vx * flight, y - vy * flight, z];
      this.stones.push({pos:[...startPos], velocity:[vx, vy, 0], radius:size, meteor:true, startPos, startTick:this.tick, angleDeg});
    } else {
      const startPos:Vec = [x-13,y+42,z+5];
      this.stones.push({pos:[...startPos],velocity:[13,-37,-5],radius:size,meteor:true,startPos,startTick:this.tick});
    }
  }

  private scatter(at:Vec, ejecta?:EjectaSpec) {
    const volcano = this.setup.source==='volcano';
    const count = Math.ceil(this.preset.rocks*(volcano ? .78 : this.setup.source==='burst' ? .36 : 1));
    const cap = this.setup.maxBoulders;
    const existingBoulders = cap !== undefined ? this.stones.filter(s=>!s.meteor).length : 0;
    const room = cap !== undefined ? Math.max(0, cap - existingBoulders) : count;
    const spawnCount = Math.min(count, room);
    const bias = ejecta?.angleBias ?? 0;
    const [dxBias, dzBias] = ejecta?.downrangeDir ?? [1, 0];
    for (let i=0;i<spawnCount;i++) {
      const x = this.random()-.5, z = this.random()-.5;
      const speedH = 2+this.random()*(4+this.preset.size*2);
      const len = Math.sqrt(x*x+z*z) || 1;
      let ux = x / len, uz = z / len;
      if (bias > 0) {
        ux += dxBias * bias * 1.4;
        uz += dzBias * bias * 1.4;
        const blen = Math.hypot(ux, uz) || 1;
        ux /= blen;
        uz /= blen;
      }
      const radius = (.2+.56*this.random())*(.65+.24*this.preset.size);
      const velocity:Vec = [ux*speedH,(volcano ? 15 : 8)+this.random()*10,uz*speedH];
      this.stones.push({pos:[at[0],at[1]+radius+.15,at[2]],velocity,radius,meteor:false});
    }
  }

  step() {
    const {source} = this.setup;
    this.tick++;
    let origin:Vec | undefined;
    let entryVel:Vec | undefined;
    let entryAngle:number | undefined;
    let airbursted = false;
    if (source==='burst' && this.tick===14) origin = this.target;
    if (source==='volcano' && [14,49,84].includes(this.tick)) origin = this.target;
    if (source==='quake' && this.tick===10 && this.groundWaves.length < MAX_GROUND_WAVES) {
      const spec = resolveImpactSpec('quake', this.setup.scale, [...this.target] as Vec, this.tick, undefined, this.setup.meteor);
      this.lastSpec = spec;
      const gw = spec.groundWave!;
      const wave:GroundWaveSpec = {
        kind: WAVE_QUAKE,
        seed: gw.seed,
        origin: [...this.target] as Vec,
        peakSpeed: gw.peakSpeed,
        radius: gw.radius,
        duration: gw.duration,
        startTick: this.tick,
      };
      this.groundWaves.push(wave);
      const batch = new CommandBatch();
      batch.addGroundWave(WAVE_QUAKE, ...wave.origin, wave.peakSpeed, wave.radius, wave.duration, wave.seed);
      if (this.world.apply(batch).rejected) throw Error('Rejected quake ground wave');
    }
    const recordTrail = (stone:Stone, endPos:Vec) => {
      if (!stone.startPos) return;
      const dx = endPos[0] - stone.startPos[0];
      const dy = endPos[1] - stone.startPos[1];
      const dz = endPos[2] - stone.startPos[2];
      const length = Math.hypot(dx, dy, dz) || 1;
      const speed = Math.hypot(stone.velocity[0], stone.velocity[1], stone.velocity[2]) || 40;
      const horiz = Math.hypot(dx, dz);
      const angleDeg = stone.angleDeg ?? (Math.atan2(Math.abs(dy), horiz) * 180 / Math.PI);
      this.trails.push({
        startPos: [...stone.startPos] as Vec,
        endPos: [...endPos] as Vec,
        dir: [dx / length, dy / length, dz / length],
        length,
        speed,
        angleDeg,
        startTick: stone.startTick ?? 0,
        impactTick: this.tick,
      });
    };
    for (let i=this.stones.length-1;i>=0;i--) {
      const stone = this.stones[i], {pos,velocity,radius,meteor} = stone;
      velocity[1] -= 9.81/60;
      const delta = velocity.map(v=>v/60) as Vec;
      const burstAlt = meteor
        ? (this.setup.meteor?.burstAltitude ?? (source === 'airburst' ? 13 : undefined))
        : undefined;
      if (burstAlt !== undefined && pos[1] <= burstAlt) {
        origin = [...pos] as Vec;
        entryVel = [...velocity] as Vec;
        entryAngle = stone.angleDeg;
        airbursted = true;
        recordTrail(stone, origin);
        this.stones.splice(i,1);
        continue;
      }
      const contact = sweepCity(this.city,pos,delta,radius,1800*radius**3);
      const floor = delta[1]<0 ? (radius-pos[1])/delta[1] : Infinity;
      const t = Math.min(floor,contact?.hit.fraction ?? Infinity);
      for (let k=0;k<3;k++) pos[k]+=delta[k]*Math.min(1,t);
      if (t>1) continue;
      if (contact && contact.hit.fraction<=floor) {
        this.city.receive(contact.id,[contact.hit]);
        if (!meteor) this.ejectaHits++;
      }
      if (meteor) {
        origin = pos;
        entryVel = [...velocity] as Vec;
        entryAngle = stone.angleDeg;
        recordTrail(stone, origin);
      } else this.flashes.push({tick:this.tick,at:pos,size:radius,primary:false});
      this.stones.splice(i,1);
    }
    if (origin) {
      const batch = new CommandBatch();
      const {level,radius} = this.preset;
      const spec = resolveImpactSpec(
        source,
        this.setup.scale,
        origin,
        this.tick,
        entryVel,
        entryAngle !== undefined ? { ...this.setup.meteor, angleDeg: entryAngle } : this.setup.meteor,
        airbursted,
      );
      this.lastSpec = spec;
      this.pendingEjecta = spec.ejecta;
      this.pendingAirburst = airbursted || source === 'airburst';
      if (spec.crater) this.craters.push(spec.crater);
      batch.blast(...origin,level**3,radius);
      if (this.setup.groundWaves && spec.groundWave && this.groundWaves.length < MAX_GROUND_WAVES) {
        const gw = spec.groundWave;
        const wave:GroundWaveSpec = {
          kind: WAVE_IMPACT,
          seed: gw.seed,
          origin: [origin[0], 0, origin[2]],
          peakSpeed: gw.peakSpeed,
          radius: gw.radius,
          duration: gw.duration,
          startTick: this.tick,
        };
        this.groundWaves.push(wave);
        batch.addGroundWave(WAVE_IMPACT, ...wave.origin, wave.peakSpeed, wave.radius, wave.duration, wave.seed);
      }
      if (this.setup.groundWaves && spec.blastWind) {
        const bw = spec.blastWind;
        batch.addBlastWind(
          bw.origin[0], bw.origin[1], bw.origin[2],
          bw.radius, bw.outwardSpeed, bw.outwardDuration,
          bw.riseSpeed, bw.recoveryDuration,
        );
      }
      if (this.world.apply(batch).rejected) throw Error('Rejected city event');
    }
    this.world.step();
    for (const e of this.world.events()) if (e.kind===EVENT_EXPLOSION) {
      const event = this.world.core.blasts(this.world.host)[e.index];
      this.waves.push(new CityWave(this.city,event));
      const at:Vec = [event.x,event.y,event.z];
      this.flashes.push({tick:this.tick,at,size:this.preset.size,primary:true});
      if (!this.pendingAirburst) {
        this.scatter(at, this.pendingEjecta);
      }
      this.pendingEjecta = undefined;
      this.pendingAirburst = false;
      this.explosions++;
    }
    if (this.groundWaves.length) {
      for (let i = this.groundWaves.length - 1; i >= 0; i--) {
        if (waveExpired(this.groundWaves[i], this.tick)) this.groundWaves.splice(i, 1);
      }
      if (this.groundWaves.length) {
        this.groundWaveHits += applyGroundWavesToCity(this.city, this.groundWaves, this.tick);
      }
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
