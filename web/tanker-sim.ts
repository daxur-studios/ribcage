/** ER 033. A closed rectangular tank on four Ribcage wheel units. Metres, kg, seconds.
 * +x forwards, +z right. The liquid's resting mass is already on the chassis.
 * Apply the extra gravity moment only. No extra weight, wall impacts or surge impulse. */
import {CommandBatch} from '../src/commands.ts';
import type {Core} from '../src/core.ts';
import {World} from '../src/world.ts';
import {compileTerrain,flatTerrain} from '../src/terrain.ts';
import {sendAction} from '../src/parts/actions.ts';
import {compileCraft} from '../src/parts/assemble.ts';
import {loadCraft,saveCraft} from '../src/parts/craft-file.ts';
import {unitRoverCraftFile} from '../src/parts/unit.ts';

export const length=4, width=2, height=1.25, capacity=1000*length*width*height;
const dry=5000, g=9.81, hz=60;
const nx=16, nz=8, cells=nx*nz;
export type Layout='open'|'cross'|'grid';
const depth=(h:number)=>Math.max(0,Math.min(height,h));
const limit=(a:number)=>Math.max(-1,Math.min(1,a));

class Mode {
  slope=0;
  rate=0;
  readonly omega:number;
  constructor(span:number,fill:number) {
    // First standing mode of each axis. Damping tuned for a short visible rebound.
    const k=Math.PI/span;
    this.omega=Math.sqrt(g*k*Math.tanh(k*height*fill));
  }
  step(target:number) {
    const w=this.omega;
    this.rate+=(w*w*(limit(target)-this.slope)-.48*w*this.rate)/hz;
    this.slope+=this.rate/hz;
  }
}

export class Tank {
  readonly along:Mode;
  readonly across:Mode;
  private remaining:number;
  get fill() { return this.remaining/capacity; }
  get litres() { return this.remaining; }
  readonly kgPerL:number;
  get mass() { return this.remaining*this.kgPerL; }
  readonly cols:number;
  readonly rows:number;
  readonly levels:Float64Array;
  readonly depths:Float64Array;
  private readonly delta:Float64Array;
  private readonly xs:Float64Array;
  private readonly zs:Float64Array;
  get level() { return this.levels[0]; }
  x=0;
  z=0;
  private readonly offsets:Float64Array;

  constructor(fill:number,layout:Layout='open',kgPerL=1) {
    if(!(kgPerL>0 && Number.isFinite(kgPerL))) throw new RangeError('Invalid density');
    this.kgPerL=kgPerL;
    if(!(fill>=0 && fill<=1)) throw new RangeError('Fill must be between zero and one');
    this.remaining=capacity*fill;
    this.cols=layout==='open'?1:4;
    this.rows=layout==='grid'?2:1;
    const count=this.cols*this.rows, n=cells/count, stride=nx/this.cols;
    this.depths=new Float64Array(count).fill(height*fill);
    this.levels=this.depths.slice();
    this.delta=new Float64Array(count);
    this.offsets=new Float64Array(n);
    // Keep the original 25 cm sampling. All bays use the same local coordinates.
    this.xs=Float64Array.from({length:n},(_,i)=>(i%stride+.5-stride/2)*length/nx);
    this.zs=Float64Array.from({length:n},(_,i)=>(Math.floor(i/stride)+.5-n/stride/2)*width/nz);
    this.along=new Mode(length/this.cols,fill);
    this.across=new Mode(width/this.rows,fill);
  }

  // Drain one bay before step() rebuilds the free surfaces and load moments.
  drain(bay:number,litres:number) {
    if(!(litres>=0) || this.depths[bay]===undefined) throw new RangeError('Invalid withdrawal');
    const area=1000*length*width/this.depths.length;
    const taken=Math.min(litres,this.depths[bay]*area);
    this.depths[bay]=Math.max(0,this.depths[bay]-taken/area);
    this.remaining=Math.max(0,this.remaining-taken);
    if(!this.remaining) {
      this.levels.fill(0);
      this.x=this.z=0;
    }
    return taken;
  }

  // Restricted openings. Use the difference in effective head across each plate
  // once, then apply all transfers together. Equal footprints make depth additive.
  private exchange(a:number,b:number,head:number) {
    const h=this.depths;
    const flow=(h[a]-h[b]+head)*.12/hz;
    // Reserve at most a quarter of the donor and receiver capacity for each edge.
    const moved=Math.max(-Math.min(h[b],height-h[a])/4,Math.min(flow,Math.min(h[a],height-h[b])/4));
    this.delta[a]-=moved;
    this.delta[b]+=moved;
  }

  step(forward:number,right:number) {
    if(this.fill===0 || this.fill===1) return;
    const dx=length/this.cols,dz=width/this.rows, bays=this.depths.length;
    if(bays>1) {
      this.delta.fill(0);
      for(let j=0;j<bays;j++) {
        if(j%this.cols<this.cols-1) this.exchange(j,j+1,dx*limit(forward));
        if(j+this.cols<bays) this.exchange(j,j+this.cols,dz*limit(right));
      }
      for(let j=0;j<bays;j++) this.depths[j]+=this.delta[j];
    }
    // Shared short-wave modes at nominal fill, independent volume in each bay.
    this.along.step(forward);
    this.across.step(right);
    const sx=this.along.slope, sz=this.across.slope, d=this.offsets;
    const rise=(dx*Math.abs(sx)+dz*Math.abs(sz))/2;
    for(let i=0;i<d.length;i++) d[i]=sx*this.xs[i]+sz*this.zs[i];
    let x=0,z=0;
    for(let j=0;j<bays;j++) {
      const rest=this.depths[j], target=rest*d.length;
      let h=rest;
      if(rest!==height/2 && rise>Math.min(rest,height-rest)) {
        let lo=-rise, hi=height+rise;
        for(let k=0;k<24;k++) {
          h=(lo+hi)/2;
          let sum=0;
          for(let i=0;i<d.length;i++) sum+=depth(h+d[i]);
          if(sum<target) lo=h; else hi=h;
        }
      }
      this.levels[j]=h;
      x+=target*((j%this.cols+.5)*dx-length/2);
      z+=target*((Math.floor(j/this.cols)+.5)*dz-width/2);
      for(let i=0;i<d.length;i++) {
        const v=depth(h+d[i]);
        x+=v*this.xs[i]; z+=v*this.zs[i];
      }
    }
    this.x=x/(this.fill*height*cells);
    this.z=z/(this.fill*height*cells);
  }

  // Downward on the heavy side, upward on the opposite side.
  load(i:number) {
    const front=i===0 || i===3;
    return this.mass*g*((front?1:-1)*this.x/length+(i<2?1:-1)*this.z/width)/2;
  }
}

export type Drive='brake'|'turn'|'swerve';
export const trigger=30, duration=360;

function truck(fill:number,kgPerL:number) {
  const mass=dry+fill*capacity*kgPerL;
  const file=unitRoverCraftFile({
    rover:{length,width,height,x:0,z:0,axleHeight:.55,chassisMass:mass,stub:.35,
      wheel:{rimNodes:12,radius:.5,material:'steel',memberArea:.001,mass:150,nodeRadius:.05}},
    sag:.14*mass/(dry+capacity),shock:.42,stroke:.38,dampingRatio:.43,
    designRadius:27,throttleCap:7500,brakeCap:12000,steerCap:30000,steerRate:1.3,
  });
  const craft=loadCraft(saveCraft(file)).craft;
  const corners=craft.tree.find(t=>t.id==='chassis')!.nodeOf;
  craft.segments[craft.nodes[corners[0]].segment].neverLive=true;
  // Put the dry mass on the original frame. Split liquid between the top and
  // bottom corners so its static centre rises to half the filled depth.
  for(const i of corners) craft.nodes[i].mass*=dry/mass;
  const empty=Array.from(corners,i=>craft.nodes[i].mass);
  const cornerMass=(i:number,f:number)=>empty[i]+capacity*kgPerL*f*(i<4?1-f/2:f/2)/4;
  for(let i=0;i<8;i++) craft.nodes[corners[i]].mass=cornerMass(i,fill);
  return {craft,corners,cornerMass};
}

export class Tanker {
  readonly world:World;
  readonly tank:Tank;
  moving:boolean;
  readonly drive:Drive;
  protected readonly vehicle:ReturnType<typeof truck>;
  protected batch=new CommandBatch();
  protected vx=0;
  private vz=0;
  private ax=0;
  private az=0;
  protected origin=0;
  private startX=0;
  y=0;
  get tipped() { return this.maxRoll>=Math.PI/3; }
  frame=0;
  x=0; z=0; yaw=0; pitch=0; roll=0;
  startSpeed=0; speed=0;
  maxPitch=0; maxRoll=0; reach=0; surge=0; sway=0;
  constructor(core:Core,fill:number,drive:Drive,moving=true,layout:Layout='open',cruise=25,kgPerL=1) {
    this.tank=new Tank(fill,layout,kgPerL);
    this.moving=moving && fill>0 && fill<1;
    this.drive=drive;
    this.vehicle=truck(fill,kgPerL);
    this.world=new World(core);
    const b=this.batch;
    compileTerrain(b,flatTerrain(65,65,-128,-256,8,.85));
    compileCraft(b,this.vehicle.craft,{rigid:true,structDamp:0,breakGroups:false,wheelContact:true});
    sendAction(b,this.vehicle.craft,'steer',0);
    this.apply();
    for(let i=0;i<90;i++) this.world.step();
    sendAction(b,this.vehicle.craft,'cruise',cruise);
    this.apply();
    // Common lead-in. Start the comparison at cruise with a settled surface.
    for(let i=0;i<330;i++) this.world.step();
    this.read();
    this.world.step();
    this.read();
    this.origin=this.x;
    this.x=0;
    this.ax=this.az=0;
  }

  protected apply() {
    if(this.world.apply(this.batch).rejected) throw new Error('Tanker command refused');
    this.batch.clear();
  }

  private read() {
    const p=this.world.positions(), c=this.vehicle.corners;
    const a=3*c[0], b=3*c[1], d=3*c[2], e=3*c[3];
    const x=(p[a]+p[b]+p[d]+p[e])/4-this.origin;
    const z=(p[a+2]+p[b+2]+p[d+2]+p[e+2])/4;
    const vx=(x-this.x)*hz, vz=(z-this.z)*hz;
    this.ax=(vx-this.vx)*hz;
    this.az=(vz-this.vz)*hz;
    this.speed=Math.hypot(vx,vz);
    this.vx=vx; this.vz=vz; this.x=x; this.z=z;
    this.y=(p[a+1]+p[b+1]+p[d+1]+p[e+1])/4;
    this.yaw=Math.atan2(p[a+2]-p[b+2]+p[e+2]-p[d+2],p[a]-p[b]+p[e]-p[d]);
    this.pitch=Math.asin(limit((p[b+1]+p[d+1]-p[a+1]-p[e+1])/(2*length)));
    this.roll=Math.asin(limit((p[d+1]+p[e+1]-p[a+1]-p[b+1])/(2*width)));
  }

  couple() {
    const c=Math.cos(this.yaw),s=Math.sin(this.yaw);
    this.tank.step(Math.sin(this.pitch)-(this.ax*c+this.az*s)/g,
                   Math.sin(this.roll)-(this.az*c-this.ax*s)/g);
    for(let i=0;i<4;i++) this.batch.addForce(this.vehicle.corners[i],0,-this.tank.load(i),0);
    this.apply();
  }

  tick() {
    if(this.tipped) return;
    const n=this.frame-trigger;
    if(n===0) {
      this.startSpeed=this.speed;
      this.startX=this.x;
      if(this.drive==='brake') sendAction(this.batch,this.vehicle.craft,'brake',1);
      else {
        // Release the straight-line drive. Coast through the turn.
        for(let i=0;i<4;i++) this.batch.setUnitSpin(i,0,0);
        sendAction(this.batch,this.vehicle.craft,'steer',1);
      }
      this.apply();
    }
    if(this.drive!=='brake' && (n===60 || n===120)) {
      sendAction(this.batch,this.vehicle.craft,'steer',n===60 && this.drive==='swerve'?-1:0);
      this.apply();
    }
    if(this.moving && n>=0) this.couple();
    this.world.step();
    this.read();
    this.frame++;
    if(n<0) return;
    this.reach=Math.max(this.reach,this.x-this.startX);
    this.maxPitch=Math.max(this.maxPitch,Math.abs(this.pitch));
    this.maxRoll=Math.max(this.maxRoll,Math.abs(this.roll));
    this.surge=Math.max(this.surge,Math.abs(this.tank.x));
    this.sway=Math.max(this.sway,Math.abs(this.tank.z));
  }

  // Screen-space wheel centres in the rear or side elevation, relative to the frame.
  hubs() {
    const p=this.world.positions(), side=this.drive==='brake';
    return this.vehicle.craft.wheels!.map(w=>{
      const x=(p[3*w.a]+p[3*w.b])/2-this.origin-this.x;
      const z=(p[3*w.a+2]+p[3*w.b+2])/2-this.z;
      const y=(p[3*w.a+1]+p[3*w.b+1])/2;
      const c=Math.cos(this.yaw),s=Math.sin(this.yaw);
      return {u:side?x*c+z*s:z*c-x*s,y};
    });
  }

  free() { this.world.free(); }
}
