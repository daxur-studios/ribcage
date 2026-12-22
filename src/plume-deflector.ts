// Plan 034. A compliant carriage under a fixed engine. The plate can
// translate and pitch under load. Two loose panels sit on the hard pad.
import { CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE } from './commands.ts';
import { type Core, EVENT_FREEZE, EVENT_MELTED } from './core.ts';
import { DirectPlume, type PlumeFloor, type Trace } from './direct-plume.ts';
import { heatEvery } from './exhaust-heat.ts';
import { PadJet, padFraction } from './landing-wash.ts';
import { HEAT_ROW, heatMaterials } from './parts/heat.ts';
import { MATERIALS } from './parts/material.ts';
import { groundHit, PlumeGround } from './plume-ground.ts';
import { density, PanelDeck, type Stream, type Vector } from './wash.ts';
import { World } from './world.ts';

// An oblique strike also carries gas along the pad. Keep a fifth
// of the horizontal momentum in a widening fan. The pad takes the rest.
class Patch extends PadJet {
  level=0;
  forward=0;
  dx=0;
  dz=0;

  flux(x:number,y:number,z:number,flux:Vector) {
    y-=this.level;
    const [u,,v]=this.sample(x,y,z);
    const s=Math.sqrt(u*u+v*v);
    flux[0]+=s*u;
    flux[2]+=s*v;
    if (!this.forward || y<0 || y>=this.depth) return;
    const rx=x-this.x,rz=z-this.z;
    const along=rx*this.dx+rz*this.dz;
    if (along<=0 || along>=this.reach) return;
    const width=1+.35*along;
    const side=Math.abs(rx*this.dz-rz*this.dx)/width;
    if (side>=1) return;
    const q=this.forward/(width*this.depth*density)*(1-side*side)*
      (1-(y/this.depth)**2)*Math.min(1,this.reach-along);
    flux[0]+=q*this.dx;
    flux[2]+=q*this.dz;
  }
}

// Each patch feeds one radial stream. Accumulate signed momentum
// flux before converting back to equivalent speed for the panel solve.
// A rigid floor takes the residual load and sinks the remaining heat.
export class HardPad implements PlumeFloor,Stream {
  readonly y=0;
  readonly patches:Patch[]=[];
  count=0;
  thrust=0;
  joules=0;
  direct=0;
  turned=0;
  readonly incoming:Vector=[0,0,0];

  clear() {
    this.count=this.thrust=this.joules=this.direct=this.turned=0;
    this.incoming.fill(0);
  }

  receive([x,y,z]:Vector,f:Vector,j:number,distance:number,turned:boolean) {
    const down=Math.max(0,-f[1]);
    const patch=this.patches[this.count++]??=new Patch();
    patch.x=x;
    patch.level=y;
    patch.z=z;
    patch.thrust=padFraction(distance)*down;
    const side=Math.sqrt(f[0]*f[0]+f[2]*f[2]);
    patch.forward=.2*side;
    patch.dx=side?f[0]/side:0;
    patch.dz=side?f[2]/side:0;
    this.thrust+=patch.thrust+patch.forward;
    this.joules+=j;
    for (let k=0;k<3;k++) this.incoming[k]+=f[k];
    if (turned) this.turned+=down;
    else this.direct+=down;
  }

  sample(x:number,y:number,z:number):Vector {
    const flux:Vector=[0,0,0];
    for (let i=0;i<this.count;i++) this.patches[i].flux(x,y,z,flux);
    const [fx,,fz]=flux;
    const speed=Math.sqrt(Math.sqrt(fx*fx+fz*fz));
    return speed?[fx/speed,0,fz/speed]:[0,0,0];
  }
}

class SandPad extends HardPad {
  readonly bed=new PlumeGround();
  private readonly batch:CommandBatch;
  constructor(batch:CommandBatch) {
    super();
    this.batch=batch;
    this.bed.setup(batch,6);
  }

  intersect(o:Vector,d:Vector,limit:number) {
    return groundHit(this.bed.patch,this.bed.depth,o,d,limit);
  }

  override receive(at:Vector,f:Vector,j:number,distance:number,turned:boolean) {
    super.receive(at,f,j,distance,turned);
    const p=this.patches[this.count-1];
    const [x,y,z]=at;
    // The solver splits this residual into local pressure and shear.
    // Spread over one grid spacing to avoid carving single-vertex holes.
    this.batch.surfaceLoad({x,y,z},{
      x:f[0]-p.forward*p.dx, y:f[1]+p.thrust, z:f[2]-p.forward*p.dz,
    },this.bed.patch.cell);
  }
}

export const nozzleY=3.6, power=16000, duration=240;
export function fixedEngine(core:Core,x:number,y:number) {
  const stand=new World(core),b=new CommandBatch();
  b.addNode(x,y,0,0,.03);
  b.addNode(x,y+.6,0,0,.03);
  b.addThruster(0,1,power);
  b.addTank(30,30);
  b.addFeed(0,6.4,[0]);
  if (stand.apply(b).rejected) throw Error('Rejected engine');
  stand.trackEngines(true);
  return stand;
}
const shape={radius:.16,spread:.11,reach:7};
const kg=60, height=1.65;
const plate=[[-.86,-.85],[.86,-.85],[.86,.85],[-.86,.85]];
export const settings={
  open:{offset:-2.25,tilt:1},
  right:{offset:0,tilt:1},
  left:{offset:0,tilt:-1},
  sweep:{offset:-2.25,tilt:1},
};
export type Setting=keyof typeof settings;
export function sweep(tick:number) {
  return Math.min(2.25,-2.25+tick/48);
}

export class Deflector {
  readonly stand:World;
  readonly shield:World;
  readonly deck:PanelDeck;
  readonly pad:HardPad;
  readonly bed?:PlumeGround;
  meltedAt=0;
  readonly plume=new DirectPlume(4,[{name:'Shield',triangles:[[0,1,2],[2,3,0]],deflect:.86}]);
  readonly traces:Trace[]=[];
  readonly batch=new CommandBatch();
  private previous:Float64Array;
  p:Float64Array;
  tick=0;
  intercepted=0;
  reaction=0;
  peak=288;
  offset:number;
  readonly tilt:number;
  private carriage:number;

  private target(i:number):Vector {
    const [x,z]=plate[i];
    return [x+this.carriage,height-.8*x*this.tilt,z];
  }

  constructor(core:Core,mode:Setting,options:{sand?:boolean;thin?:boolean}={}) {
    const b=this.batch;
    this.carriage=this.offset=settings[mode].offset;
    this.tilt=settings[mode].tilt;
    this.stand=fixedEngine(core,0,nozzleY);
    this.shield=new World(core);
    b.clear();
    if (options.sand) {
      const pad=new SandPad(b);
      this.pad=pad;
      this.bed=pad.bed;
    } else this.pad=new HardPad();
    b.addSegment(NO_SEGMENT,SEG_NEVER_LIVE,0,0);
    b.setHeat({});
    // Same moving mass including the mount. Only the exposed skin
    // stores heat. Its shared diagonal supports both triangles.
    const m=MATERIALS.aluminium;
    const length=Math.hypot(1.72,1.72*.8);
    const area=length*1.7, thickness=.003;
    const capacity=options.thin?area*thickness*m.density*m.specificHeat/4:kg*500;
    for (let i=0;i<4;i++) {
      b.addNode(...this.target(i),1/kg,.03);
      b.setNodeSegment(i,0);
      b.setNodeHeat(i,capacity,options.thin?area/4:.75);
    }
    if (options.thin) {
      heatMaterials(b);
      const rest=Math.hypot(length,1.7),section=area*thickness/rest;
      b.addBeam(0,2,{rest,compliance:rest/(m.youngPa*section),damping:100,yieldStrain:.01,breakStrain:m.breakStrain});
      b.setBeamHeat(0,HEAT_ROW.aluminium,section);
    }
    b.makeRigid(0);
    if (this.shield.apply(b).rejected) throw Error('Rejected deflector');
    this.p=this.previous=this.shield.positions();
    this.deck=new PanelDeck(core,[[-3.65,0],[3.65,0]],false,6);
  }

  step(throttle=1,trace=false) {
    const b=this.batch;
    b.clear();
    b.setThrottle(0,throttle);
    if (this.stand.apply(b).rejected) throw Error('Rejected throttle');
    this.stand.step();
    this.tick++;
    this.traces.length=0;
    this.pad.clear();
    const burn=this.stand.engineBurns()[0];
    b.clear();
    this.intercepted=this.plume.cast(this.p,burn,shape,trace?this.traces:undefined,this.pad);
    this.reaction=this.plume.loads[0];
    this.plume.send(b,this.tick);
    // Limit rail travel to 2.4 m/s even if the user jumps the slider.
    this.carriage+=Math.max(-.04,Math.min(.04,this.offset-this.carriage));
    // Four damped springs to the rail. Never write a solved position.
    for (let i=0;i<4;i++) {
      const f=this.target(i);
      for (let k=0;k<3;k++) {
        const a=i*3+k;
        f[k]=36000*(f[k]-this.p[a])-1900*60*(this.p[a]-this.previous[a]);
      }
      b.addForce(i,...f);
    }
    if (this.shield.apply(b).rejected) throw Error('Rejected shield loads');
    this.shield.step();
    for (const e of this.shield.events()) {
      if (e.kind===EVENT_FREEZE) throw Error('Unstable shield');
      if (e.kind===EVENT_MELTED && e.index===0) {
        this.meltedAt=this.tick;
        this.plume.parts[0].triangles.length=0;
      }
    }
    this.bed?.update(this.shield);
    this.previous=this.p;
    this.p=this.shield.positions();
    if (this.tick%heatEvery===0) this.peak=Math.max(this.peak,...this.shield.temperatures());
    this.deck.advance(this.pad);
  }

  free() { this.stand.free(); this.shield.free(); this.deck.world.free(); }
}
