// Plan 034. The hopper, an unpowered wheeled rover and a three-bay shed.
// A fixed number of horizontal rays divide the same redirected exhaust.
// The nearest face spends each ray once, even during a support failure.
import { CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE } from './commands.ts';
import { type Core, EVENT_FREEZE } from './core.ts';
import { ROVER_PARAMS } from './ground-scenes.ts';
import { HopperBurn, type PadJet } from './landing-wash.ts';
import { ExhaustSite, type SiteSurface } from './exhaust-site.ts';
import type { Guard } from './plume-strike.ts';
import { compileRover, rover } from './parts/rover.ts';
import { corners, density, faces, type Vector } from './wash.ts';
import { World } from './world.ts';

export type YardMode='Exposed'|'Reinforced'|'Barriers';
const radius=.04, width=1.35;
const tyreRadius=ROVER_PARAMS.wheel.radius+ROVER_PARAMS.wheel.nodeRadius!;
const roverOrder=[2,3,1,0,6,7,5,4]; // Convert chassis corners to X,Z,Y bits.
const bodyOrder=[0,1,2,3,4,5,6,7];
const dot=(a:Vector,b:Vector)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];

// Box faces follow the live corner nodes. The flexible chassis uses its
// three edges at the rear corner as a locally rectangular pressure proxy.
class Receiver {
  readonly kind:'rover'|'wheel'|'wall'|'roof'|'barrier';
  readonly size:Vector;
  readonly rest:Vector;
  readonly center:Vector;
  readonly axes:Vector[]=[[1,0,0],[0,1,0],[0,0,1]];
  readonly force=new Float64Array(24);
  readonly shares=new Float64Array(8);
  readonly order:number[];
  first=-1;
  moment=0;
  load=0;
  velocity:Vector=[0,0,0];

  constructor(kind:Receiver['kind'],center:Vector,size:Vector) {
    this.kind=kind;
    this.size=size;
    this.rest=center;
    this.center=[...center];
    this.order=kind==='rover'?roverOrder:bodyOrder;
  }

  pose(p:Float64Array) {
    const at=(i:number,k:number)=>p[3*(this.first+this.order[i])+k];
    for (let k=0;k<3;k++) {
      let c=0;
      for (let i=0;i<8;i++) c+=at(i,k)/8;
      this.velocity[k]=60*(c-this.center[k]);
      this.center[k]=c;
    }
    for (let j=0;j<3;j++) {
      const axis=this.axes[j];
      for (let k=0;k<3;k++) axis[k]=at([1,4,2][j],k)-at(0,k);
      const len=Math.hypot(...axis);
      for (let k=0;k<3;k++) axis[k]/=len;
    }
  }

  // Clip the ray against the three pairs of planes in local coordinates.
  hit(o:Vector,d:Vector,limit:number) {
    let enter=0,leave=limit;
    for (let j=0;j<3;j++) {
      const a=this.axes[j], t=dot(a,this.center)-dot(a,o), v=dot(a,d), h=this.size[j]/2;
      if (Math.abs(v)<1e-9) {
        if (Math.abs(t)>h) return limit;
        continue;
      }
      const lo=(t-h)/v,hi=(t+h)/v;
      enter=Math.max(enter,Math.min(lo,hi));
      leave=Math.min(leave,Math.max(lo,hi));
      if (enter>=leave) return limit;
    }
    return enter;
  }

  // Trilinear weights put the force at the intercept and preserve its
  // resultant. The footing sees overturning moment about ground level.
  push(point:Vector,d:Vector,n:number) {
    this.load+=n;
    this.moment+=point[1]*d[0]*n;
    const [u,v,w]=this.axes.map((a,j)=>Math.min(1,Math.max(0,.5+(dot(a,point)-dot(a,this.center))/this.size[j])));
    for (let i=0;i<8;i++) {
      const share=n*(i&1?u:1-u)*(i&4?v:1-v)*(i&2?w:1-w);
      this.shares[i]+=share;
      this.force[i*3]+=share*d[0];
      this.force[i*3+2]+=share*d[2];
    }
  }

  send(b:CommandBatch) {
    if (this.first<0 || !this.load) return;
    for (let i=0;i<8;i++) {
      const x=this.force[3*i], z=this.force[3*i+2];
      if (x || z) b.addForce(this.first+this.order[i],x,0,z);
    }
  }
}

// A rectangular tyre silhouette for the wash only. Ground contact uses
// the core's circular wheel. Pass the net push through the hub.
class Tyre extends Receiver {
  readonly axle:[number,number];
  constructor(a:number,b:number,p:Float64Array) {
    const r=tyreRadius;
    super('wheel',[p[3*a],p[3*a+1],(p[3*a+2]+p[3*b+2])/2],[2*r,2*r,ROVER_PARAMS.stub]);
    this.axle=[a,b];
  }
  override pose(p:Float64Array) {
    const [a,b]=this.axle;
    for (let j=0;j<3;j++) {
      const c=(p[3*a+j]+p[3*b+j])/2;
      this.velocity[j]=60*(c-this.center[j]);
      this.center[j]=c;
    }
  }
  override send(b:CommandBatch) {
    if (!this.load) return;
    let x=0,z=0;
    for (let i=0;i<24;i+=3) { x+=this.force[i]; z+=this.force[i+2]; }
    for (const hub of this.axle) b.addForce(hub,x/2,0,z/2);
  }
}

const bands=6, sectors=128;
// Split a quadrant into equal arcs with normalized midpoints. Opposite
// rays are exact mirrors and the physics never calls platform trig.
function split(a:Vector,b:Vector,count:number):Vector[] {
  const x=a[0]+b[0],z=a[2]+b[2],len=Math.sqrt(x*x+z*z);
  const mid:Vector=[x/len,0,z/len];
  return count===1 ? [mid] : [...split(a,mid,count/2),...split(mid,b,count/2)];
}
const quadrant=split([1,0,0],[0,0,1],sectors/4);
const directions=quadrant.flatMap(([x,,z]):Vector[]=>[[x,0,z],[-x,0,z],[-x,0,-z],[x,0,-z]]);

function distribute(jet:PadJet,targets:Receiver[],enabled:boolean) {
  for (const t of targets) {
    t.load=t.moment=0;
    t.force.fill(0);
    t.shares.fill(0);
  }
  if (!enabled || !jet.thrust) return 0;
  const cap=jet.thrust/(bands*sectors),dy=jet.depth/bands;
  let used=0;
  for (let i=0;i<bands;i++) {
    const y=(i+.5)*dy, origin:Vector=[jet.x,y,jet.z];
    for (const d of directions) {
      let nearest:Receiver|undefined, r=jet.reach;
      for (const t of targets) {
        const dist=t.hit(origin,d,r);
        if (dist<r) {nearest=t; r=dist}
      }
      if (!nearest) continue;
      const p:Vector=[jet.x+r*d[0],y,jet.z+r*d[2]];
      const speed=Math.hypot(...jet.sample(...p));
      if (!speed) continue;
      const relative=Math.max(0,speed-dot(d,nearest.velocity));
      const area=2*Math.PI*r*dy/sectors;
      const n=Math.min(cap,.5*density*relative**2*area);
      nearest.push(p,d,n);
      used+=n;
    }
  }
  return used;
}

export class PadYard extends HopperBurn {
  readonly vehicle:World;
  readonly rubble:World;
  readonly car=new Receiver('rover',[-4.3,.702,0],[2,.5,1.2]);
  readonly chassis=rover({...ROVER_PARAMS,x:this.car.rest[0]});
  readonly tyres:Tyre[];
  readonly shed:Receiver[]=[];
  readonly barriers:Receiver[]=[];
  readonly rows=new Uint32Array(9*8);
  private readonly targets:Receiver[];
  private readonly commands=new CommandBatch();
  readonly mode:YardMode;
  readonly site?:ExhaustSite;
  tick=0;
  delivered=0;
  wheelPose:Float64Array;
  get travel() { return Math.abs(this.car.center[0]-this.car.rest[0]); }
  get vehicleLoad() { return this.tyres.reduce((n,t)=>n+t.load,this.car.load); }
  get lost() { return this.shed.filter(t=>t.first>=0).length; }

  // Clip the viewer's arrows at the same obstacles as the momentum pass.
  reach(dx:number,dz:number,y:number) {
    const origin:Vector=[this.jet.x,y,this.jet.z],d:Vector=[dx,0,dz];
    let r=this.jet.reach;
    for (const t of this.targets) r=t.hit(origin,d,r);
    return r;
  }

  constructor(core:Core,hopper:string,mode:YardMode,surface?:SiteSurface,guard?:Guard) {
    super(core,hopper);
    this.mode=mode;
    this.vehicle=new World(core);
    this.rubble=new World(core);
    const b=this.commands;
    b.setTerrain(3,3,-100,-100,100,.48);
    if (this.rubble.apply(b).rejected) throw Error('Rejected yard floor');
    if (surface) {
      b.clear();
      this.site=new ExhaustSite(surface,this.chassis,guard);
      this.site.ground(b);
    }
    compileRover(b,this.chassis);
    this.site?.materials(b);
    for (const {hinge} of this.chassis.wheels)
      b.addWheel(hinge[3],hinge[4],tyreRadius,.12,.012);
    if (this.vehicle.apply(b).rejected) throw Error('Rejected rover');
    this.car.first=0;
    this.wheelPose=this.vehicle.positions();
    this.tyres=this.chassis.wheels.map(({hinge})=>new Tyre(hinge[3],hinge[4],this.wheelPose));
    // Three pairs of bearing walls. Each roof needs both walls in its bay.
    for (const x of [3.55,6.15]) for (const z of [-width,0,width]) {
      this.rows.set([4,100,0,0,0],8*this.shed.length);
      this.shed.push(new Receiver('wall',[x,1.2,z],[.18,2.4,width-.01]));
    }
    for (let i=0;i<3;i++) {
      this.rows.set([3,100,2,i+1,i+4],8*this.shed.length);
      this.shed.push(new Receiver('roof',[4.85,2.5,(i-1)*width],[2.78,.2,width-.01]));
    }
    if (mode==='Barriers') for (const x of [-2.9,2.9])
      this.barriers.push(new Receiver('barrier',[x,.75,0],[.18,1.5,4.2]));
    this.targets=[...this.barriers,this.car,...this.tyres,...this.shed];
  }

  private fracture() {
    const b=this.commands,w=this.rubble;
    // Trial anchor capacity in N m per metre of wall.
    const capacity=(this.mode==='Reinforced'?1200:100)*width;
    let failed=false;
    this.shed.forEach((t,i)=>{
      if (t.kind==='wall' && t.first<0 && Math.abs(t.moment)>capacity) {
        this.rows[i*8+5]=this.rows[i*8+1];
        failed=true;
      }
    });
    if (!failed) return;
    w.core.resolveSupports(this.rows);
    b.clear();
    let first=w.nodeCount;
    const geometry:number[]=[];
    this.shed.forEach((t,i)=>{
      if (t.first<0 && this.rows[i*8+7]) {
        t.first=first;
        const a=corners(t.rest,t.size,radius);
        b.addSegment(NO_SEGMENT,SEG_NEVER_LIVE,0,0);
        for (let k=0;k<8;k++) {
          b.addNode(a[k*3],a[k*3+1],a[k*3+2],8/(4*this.rows[8*i]),radius);
          b.setNodeSegment(first+k,first/8);
        }
        b.makeRigid(first/8);
        first+=8;
      }
      geometry.push(t.first,8,6);
      if (t.first<0) geometry.push(...new Uint32Array(corners(t.rest,t.size,0).buffer));
      geometry.push(...faces);
    });
    if (w.apply(b).rejected) throw Error('Rejected shed release');
    w.core.ruinGeometry(w.host,Uint32Array.from(geometry));
  }

  override step(gimbal=0) {
    const fuel=this.site ? this.rocket.tankFuel()[0] : this.fuel;
    super.step(gimbal);
    const b=this.commands,w=this.rubble;
    b.clear();
    this.site?.impact(b,this.jet,this.enabled,fuel-this.fuel);
    this.delivered=distribute(this.jet,this.targets,this.enabled);
    this.site?.heating(b,this.tick+1,this.car,this.tyres);
    this.car.send(b);
    for (const t of this.tyres) t.send(b);
    if (b.count && this.vehicle.apply(b).rejected) throw Error('Rejected chassis force');
    this.vehicle.step();
    this.site?.read(this.vehicle,this.tick+1);
    if (this.vehicle.events().some(e=>e.kind===EVENT_FREEZE)) throw Error('Frozen rover');
    this.wheelPose=this.vehicle.positions();
    if (this.site?.strike) this.site.strike.read(this.vehicle,this.site.temperatures,this.wheelPose);
    this.car.pose(this.wheelPose);
    for (const t of this.tyres) t.pose(this.wheelPose);
    this.fracture();
    if (w.nodeCount) {
      b.clear();
      for (const t of this.shed) t.send(b);
      if (b.count && w.apply(b).rejected) throw Error('Rejected debris force');
      w.core.debrisContacts([{host:w.host,x:0,z:0,turn:false}]);
      w.core.ruinStep(w.host);
      if (w.events().some(e=>e.kind===EVENT_FREEZE)) throw Error('Frozen debris');
      const p=w.positions();
      for (const t of this.shed) if (t.first>=0) t.pose(p);
    }
    this.tick++;
  }

  override free() { super.free(); this.vehicle.free(); this.rubble.free(); }
}
