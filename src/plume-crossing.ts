// Plan 034. Two independently throttled engines on a static stand.
// The driven rover is in a separate world, on the same 60 Hz clock.
import { CommandBatch } from './commands.ts';
import { type Core, type EngineBurn, EVENT_FREEZE } from './core.ts';
import { DirectPlume, type PlumePart, type Trace, type Triangle } from './direct-plume.ts';
import { heatEvery } from './exhaust-heat.ts';
import { ROVER_CAP, ROVER_PARAMS } from './ground-scenes.ts';
import { compileHeat, heatMaterials } from './parts/heat.ts';
import { compileRover, driveRover, rover, type Rover } from './parts/rover.ts';
import { World } from './world.ts';

export const engines=[-1.25,1.25];
export const nozzle={radius:.12,spread:.08,reach:5.8};
export const standY=.59,standZ=-2.65;

// Six chassis panels, plus a pair of hub fans on each spinning wheel.
// These are pressure skins. Contact still uses the physical wheel.
function skins(r:Rover) {
  const box:Triangle[]=[];
  for (const [a,b,c,d] of [[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]])
    box.push([a,b,c],[a,c,d]);
  const parts:PlumePart[]=[{name:'Chassis',triangles:box}];
  for (const [i,w] of r.wheels.entries()) {
    const triangles:Triangle[]=[],rim=w.nodes.slice(0,-2);
    for (const hub of w.nodes.slice(-2)) for (const [k,node] of rim.entries())
      triangles.push([node,rim[(k+1)%rim.length],hub]);
    parts.push({name:['Front right','Rear right','Rear left','Front left'][i],triangles});
  }
  return parts;
}

export class PlumeCrossing {
  readonly stand:World;
  readonly vehicle:World;
  readonly chassis=rover({...ROVER_PARAMS,x:-4.5});
  readonly plume=new DirectPlume(this.chassis.craft.nodes.length,skins(this.chassis));
  readonly traces:Trace[][]=[[],[]];
  readonly intercepted=[0,0];
  readonly loads=new Float64Array(this.plume.parts.length);
  readonly impulses=new Float64Array(this.loads.length);
  readonly batch=new CommandBatch();
  tick=0;
  p:Float64Array;
  burns:EngineBurn[]=[];
  temperatures:Float64Array;
  peak=288;
  get x() {return (this.p[0]+this.p[6])/2}
  get z() {return (this.p[2]+this.p[8])/2}

  constructor(core:Core) {
    const b=this.batch;
    this.stand=new World(core);
    this.vehicle=new World(core);
    for (const [i,x] of engines.entries()) {
      b.addNode(x,standY,standZ,0,.03);
      b.addNode(x,standY,standZ-.6,0,.03);
      b.addThruster(2*i,2*i+1,4000);
      b.addTank(10,10);
      b.addFeed(i,1.6,[i]);
    }
    if (this.stand.apply(b).rejected) throw Error('Rejected stand');
    this.stand.trackEngines(true);
    b.clear();
    b.setTerrain(3,3,-100,-100,100,.48);
    compileRover(b,this.chassis);
    for (const {hinge} of this.chassis.wheels)
      b.addWheel(hinge[3],hinge[4],ROVER_PARAMS.wheel.radius+ROVER_PARAMS.wheel.nodeRadius!,.12,.012);
    driveRover(b,this.chassis,6,ROVER_CAP);
    b.setHeat({});
    heatMaterials(b);
    compileHeat(b,this.chassis.craft);
    if (this.vehicle.apply(b).rejected) throw Error('Rejected rover');
    this.p=this.vehicle.positions();
    this.temperatures=this.vehicle.temperatures();
  }

  step(left=1,right=1,trace=false) {
    const b=this.batch;
    b.clear();
    b.setThrottle(0,left);
    b.setThrottle(1,right);
    if (this.stand.apply(b).rejected) throw Error('Invalid throttle');
    this.stand.step();
    this.burns=this.stand.engineBurns();
    b.clear();
    this.tick++;
    for (const [i,burn] of this.burns.entries()) {
      this.traces[i].length=0;
      this.intercepted[i]=this.plume.cast(this.p,burn,nozzle,trace?this.traces[i]:undefined);
    }
    this.loads.set(this.plume.loads);
    this.loads.forEach((n,i)=>this.impulses[i]+=n/60);
    this.plume.send(b,this.tick);
    if (b.count && this.vehicle.apply(b).rejected) throw Error('Rejected crossing load');
    this.vehicle.step();
    if (this.vehicle.events().some(e=>e.kind===EVENT_FREEZE)) throw Error('Frozen crossing');
    this.p=this.vehicle.positions();
    if (this.tick%heatEvery===0) {
      this.temperatures=this.vehicle.temperatures();
      this.peak=Math.max(this.peak,...this.temperatures);
    }
  }

  free() { this.stand.free(); this.vehicle.free(); }
}
