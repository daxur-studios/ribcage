// Plan 034. Eight separate fixed shields and a spring-mounted target.
// The target and duct share one receiving world, separate from the stand.
import { CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE } from './commands.ts';
import { type Core, EVENT_FREEZE } from './core.ts';
import { DirectPlume, type PlumePart, type Trace } from './direct-plume.ts';
import { heatEvery } from './exhaust-heat.ts';
import { unitCosSin } from './parts/shared.ts';
import { fixedEngine, HardPad } from './plume-deflector.ts';
import { World } from './world.ts';

export type DuctMode='single'|'full'|'gap';
export const shields=8, missing=2, retention=.96, plateY=3.6, exitY=4.6;
const length=.93, corner=[[-.6,-.6],[.6,-.6],[.6,.6],[-.6,.6]], kg=80;
export const joints=[[-2.34,2.5]];
for (let i=1;i<=shields;i++) {
  const [c,s]=unitCosSin(i*3),[x,y]=joints[i-1];
  const span=i===shields?.6:length;
  joints.push([x+s*span,y-c*span]);
}
export const exitX=(joints[0][0]+joints[1][0])/2, plateX=joints[shields][0];
const first=2*joints.length;

export class PlumeDuct {
  readonly stand:World;
  readonly rig:World;
  readonly plume:DirectPlume;
  readonly pad=new HardPad();
  readonly traces:Trace[]=[];
  readonly batch=new CommandBatch();
  readonly mode:DuctMode;
  p:Float64Array;
  private previous:Float64Array;
  temperatures:Float64Array;
  tick=0;
  lift=0;
  down=0;
  rise=0;
  loaded=0;

  constructor(core:Core,mode:DuctMode) {
    this.mode=mode;
    const b=this.batch;
    this.stand=fixedEngine(core,exitX,exitY);
    this.rig=new World(core);
    b.clear();
    b.setHeat({});
    const parts:PlumePart[]=[];
    for (const [i,[x,y]] of joints.entries()) {
      const a=2*i;
      for (const z of [-.6,.6]) b.addNode(x,y,z,0,.02);
      b.setNodeHeat(a,30000,.55);
      b.setNodeHeat(a+1,30000,.55);
      if (i<shields) parts.push({name:'Shield '+(i+1),deflect:retention,
        triangles:mode==='gap' && i===missing?[]:[[a,a+1,a+2],[a+2,a+1,a+3]]});
    }
    b.addSegment(NO_SEGMENT,SEG_NEVER_LIVE,0,0);
    for (const [i,[x,z]] of corner.entries()) {
      b.addNode(plateX+x,plateY,z,1/kg,.03);
      b.setNodeSegment(first+i,0);
      b.setNodeHeat(first+i,kg*500,.36);
    }
    b.makeRigid(0);
    parts.push({name:'Target',triangles:[[first,first+1,first+2],[first+2,first+3,first]]});
    if (this.rig.apply(b).rejected) throw Error('Rejected duct');
    this.p=this.previous=this.rig.positions();
    this.temperatures=this.rig.temperatures();
    this.plume=new DirectPlume(first+4,parts);
  }

  step(throttle=1,trace=false) {
    const b=this.batch;
    b.clear();
    b.setThrottle(0,throttle);
    if (this.stand.apply(b).rejected) throw Error('Rejected duct throttle');
    this.stand.step();
    this.tick++;
    this.traces.length=0;
    this.pad.clear();
    this.plume.cast(this.p,this.stand.engineBurns()[0],{
      radius:.14,spread:0,reach:14,maxTurns:this.mode==='single'?1:shields,
    },trace?this.traces:undefined,this.pad);
    this.down=this.lift=this.loaded=0;
    for (let i=0;i<first;i++) this.down-=this.plume.force[3*i+1];
    for (let i=first;i<first+4;i++) this.lift+=this.plume.force[3*i+1];
    for (let i=0;i<shields;i++) if (this.plume.loads[i]) this.loaded++;
    b.clear();
    this.plume.send(b,this.tick);
    // Four preloaded springs balance the target's weight at zero flow.
    for (const [i,[x,z]] of corner.entries()) {
      const spring=(k:number,rest:number)=>{
        const a=(first+i)*3+k;
        return 1500*(rest-this.p[a])-450*60*(this.p[a]-this.previous[a]);
      };
      b.addForce(first+i,spring(0,plateX+x),spring(1,plateY)+kg*9.81,spring(2,z));
    }
    if (this.rig.apply(b).rejected) throw Error('Rejected duct load');
    this.rig.step();
    if (this.rig.events().some(e=>e.kind===EVENT_FREEZE)) throw Error('Unstable duct');
    this.previous=this.p;
    this.p=this.rig.positions();
    this.rise=0;
    for (let i=first;i<first+4;i++) this.rise+=(this.p[3*i+1]-plateY)/4;
    if (this.tick%heatEvery===0) this.temperatures=this.rig.temperatures();
  }

  free() { this.stand.free(); this.rig.free(); }
}
