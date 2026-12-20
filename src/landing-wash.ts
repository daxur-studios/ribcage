// Plan 034. The hopper flies independently. The exhaust that reaches a
// hard pad can spend part of its momentum pushing loose panels outwards.
import { CommandBatch } from './commands.ts';
import { type Core, DEBUG, DEBUG_RECORD_F32, EVENT_FREEZE } from './core.ts';
import { clearance, GRAVITY, PAD, partNodes, prepareDrop } from './landing.ts';
import { density, PanelDeck, type Stream, type Vector } from './wash.ts';
import { World } from './world.ts';

export const sites:[number,number][]=[[-3.6,2],[3.6,2],[-3.6,-2],[3.6,-2],[7.4,0]];
const flow=32; // kg/s at full throttle

// Only the turned part of the jet reaches these targets. No entrained wind
// or second direct hit. Density converts momentum flux to the equivalent
// speed used by PanelDeck, including on an airless pad.
export class PadJet implements Stream {
  readonly reach=6.5;
  readonly depth=1.4;
  nozzle:Vector=[0,0,0];
  axis:Vector=[0,-1,0];
  engine=0;
  thrust=0;
  x=0;
  z=0;

  update(nozzle:Vector,axis:Vector,newtons:number,groundY=0) {
    this.nozzle=nozzle;
    this.axis=axis;
    this.engine=newtons;
    this.thrust=0;
    if (!newtons || axis[1]>=0 || nozzle[1]<=groundY) return;
    const d=(groundY-nozzle[1])/axis[1];
    this.x=nozzle[0]+axis[0]*d;
    this.z=nozzle[2]+axis[2]*d;
    // Trial coefficients for a flat hard surface. At most 52% turns
    // sideways. The rest is unavailable to the deck's receivers.
    this.thrust=.52*newtons*(-axis[1])*Math.max(0,1-d/5);
  }

  sample(x:number,y:number,z:number):Vector {
    const dx=x-this.x,dz=z-this.z,r=Math.hypot(dx,dz);
    if (!this.thrust || r>=this.reach || r<.001 || y<0 || y>=this.depth) return [0,0,0];
    const flux=this.thrust/(2*Math.PI*Math.max(1,r)*this.depth);
    const speed=Math.sqrt(2*flux/density)*(1-(y/this.depth)**2)*Math.min(1,this.reach-r);
    return [speed*dx/r,0,speed*dz/r];
  }
}

// This fixture has one dedicated thruster. No host force or second engine
// acts on its tail. The applied force channel excludes aero and weight.
// Rust splits the actual post-fuel, post-slew force evenly across the ends.
// Use the kN value for magnitude, since displayed arrow length is capped.
function readBurn(w:World,tail:number,jet:PadJet,origin:Vector) {
  const a=w.core.writeDebugView(w.host,DEBUG.forces,origin);
  for (let i=0;i<a.length;i+=DEBUG_RECORD_F32) {
    if (a[i+10]!==tail || a[i+11]!==0) continue;
    const x=a[i+2]-a[i+5],y=a[i+3]-a[i+6],z=a[i+4]-a[i+7];
    const len=Math.hypot(x,y,z);
    if (len) {
      jet.update(origin,[x/len,y/len,z/len],2000*a[i+9]);
      return;
    }
  }
  jet.update(origin,[0,-1,0],0);
}

export class HopperBurn {
  readonly flight;
  readonly rocket:World;
  readonly jet=new PadJet();
  private readonly batch=new CommandBatch();
  private readonly tail:number;
  private readonly dryMass:number;
  p:Float64Array;
  fuel:number;
  height:number;
  speed=0;
  touchdown:number|null=null;
  enabled=true;

  constructor(core:Core,hopper:string,fuel=100) {
    const flight=this.flight=prepareDrop(hopper,PAD,Math.sqrt(2*GRAVITY*5));
    const craft=flight.loaded.craft,b=flight.setup;
    const {tail,head}=craft.thrusters[0];
    this.tail=tail;
    const ref=partNodes(craft,'engine').find(i=>i!==tail && i!==head)!;
    b.setupGimbal(0,.12,.6,ref);
    const tank=partNodes(craft,'tank');
    b.addTank(100,fuel);
    b.addTankNodes(0,tank.map(i=>[i,1/tank.length]));
    b.addFeed(0,flow,[0]);
    const w=this.rocket=new World(core);
    if (w.apply(b).rejected) { w.free(); throw Error('Invalid hopper setup'); }
    core.writeDebugView(w.host,DEBUG.forces);
    this.fuel=fuel;
    this.p=w.positions();
    this.height=clearance(craft,this.p,flight.field);
    this.dryMass=craft.nodes.reduce((sum,n)=>sum+n.mass,0);
  }

  step(gimbal=0) {
    const w=this.rocket,b=this.batch,k=3*this.tail;
    const origin:Vector=[this.p[k],this.p[k+1],this.p[k+2]];
    // Bleed off descent speed near the pad. Only throttle commands fly
    // the vehicle. The legs take the landing load.
    const target=Math.min(2.6,.7+this.height*.65);
    const desired=(this.dryMass+this.fuel)*(GRAVITY+4*(this.speed-target));
    const throttle=Math.min(1,Math.max(0,desired/this.flight.loaded.craft.thrusters[0].maxThrust));
    b.clear();
    b.setThrottle(0,this.touchdown===null && this.fuel>0 ? throttle : 0);
    b.setGimbal(0,0,gimbal);
    if (w.apply(b).rejected) throw Error('Invalid engine command');
    w.step();
    if (w.events().some(e=>e.kind===EVENT_FREEZE)) throw Error('Unstable hopper');
    readBurn(w,this.tail,this.jet,origin);
    this.p=w.positions();
    this.fuel=w.tankFuel()[0];
    this.height=clearance(this.flight.loaded.craft,this.p,this.flight.field);
    this.speed=60*(origin[1]-this.p[k+1]);
    if (this.touchdown===null && this.height<=.001) this.touchdown=this.speed;
  }

  free() { this.rocket.free(); }
}

export class LandingWash extends HopperBurn {
  readonly deck:PanelDeck;
  get tick() { return this.deck.tick; }
  constructor(core:Core,hopper:string,fuel=100,panelKg=6) {
    super(core,hopper,fuel);
    this.deck=new PanelDeck(core,sites,false,panelKg);
  }

  override step(gimbal=0) {
    super.step(gimbal);
    this.deck.advance(this.enabled ? this.jet : off);
  }

  override free() { super.free(); this.deck.world.free(); }
}
const off:Stream={thrust:0,sample:()=>[0,0,0]};
