// Plan 034. A removable 3 m pad over loose sand in the rover world.
// The hopper's feet and shed stay on hard ground outside the insert.
import type { CommandBatch } from './commands.ts';
import type { ErosionRow } from './core.ts';
import type { PadJet } from './landing-wash.ts';
import { compileHeat, heatMaterials } from './parts/heat.ts';
import { type Guard, PlumeStrike } from './plume-strike.ts';
import type { Rover } from './parts/rover.ts';
import { EROSION_PRESETS, SAND, setErosionRow } from './surface.ts';
import { appendLoad, plumeRadius } from './surface-scene.ts';
import { compileTerrain, flatTerrain, heightAt } from './terrain.ts';
import type { World } from './world.ts';

export type SiteSurface='Sand'|'Slab';
const heatEvery=6; // core/src/heat.rs, HEAT_EVERY
const availablePerKg=1.5e6; // Trial heat available to receivers per kg of spent fuel, J/kg.

export class ExhaustSite {
  readonly surface:SiteSurface;
  readonly rover:Rover;
  readonly strike?:PlumeStrike;
  readonly patch=flatTerrain(128,128,-16,-16,.25);
  readonly pending:Float64Array;
  temperatures:Float64Array;
  rows:ErosionRow[]=[];
  mass=0;
  depth=0;
  press=0; // N down
  radial=0; // N available sideways
  available=0; // J this step
  absorbed=0; // J into the rover this step
  private joulesPerNewton=0;
  private powered:number[]=[];

  constructor(surface:SiteSurface,rover:Rover,guard?:Guard) {
    this.surface=surface;
    this.rover=rover;
    const count=rover.craft.nodes.length;
    if (guard) this.strike=new PlumeStrike(guard,count,rover.craft.beams.length);
    this.pending=new Float64Array(this.strike?.nodes??count);
    this.temperatures=new Float64Array(this.pending.length).fill(288);
  }

  ground(b:CommandBatch) {
    const field=flatTerrain(65,65,-16,-16,.5,.48);
    compileTerrain(b,field);
    b.setSurface(1,SAND.kp,SAND.cp,SAND.friction,SAND.bearing,SAND.maxDepth);
    const cells=new Uint8Array(64*64);
    if (this.surface==='Sand') for (let j=29;j<35;j++) cells.fill(1,64*j+29,64*j+35);
    b.allSurfaceCells(cells);
    b.setDeformGrid(field.x0,field.z0);
    setErosionRow(b,1,EROSION_PRESETS.sand);
  }

  materials(b:CommandBatch) {
    b.setHeat({});
    heatMaterials(b);
    compileHeat(b,this.rover.craft);
    this.strike?.setup(b);
  }

  impact(b:CommandBatch,jet:PadJet,enabled:boolean,burned:number) {
    this.strike?.clear();
    this.press=this.radial=this.available=this.joulesPerNewton=0;
    if (!enabled || !jet.engine || jet.axis[1]>=0 || jet.nozzle[1]<=0) return;
    // One height sample on the original intercept. A deeper hole widens
    // the footprint and leaves less wash at rim level on the next tick.
    const floor=heightAt(this.patch,jet.x,jet.z);
    jet.update(jet.nozzle,jet.axis,jet.engine,floor);
    this.available=burned*availablePerKg;
    this.joulesPerNewton=this.available/jet.engine;
    const normal=-jet.axis[1]*jet.engine;
    this.radial=jet.thrust;
    // Reserve 1% of the balance for the small outward shear in the
    // twelve ground disks (each resultant is < 1.004 times its press).
    this.press=.99*(-jet.axis[1]*jet.engine-this.radial);
    // The inner four disks of the scripted footprint miss the axis.
    // Put a fifth of the load in a central disk spanning that gap.
    const h=jet.nozzle[1]-floor;
    // Each stopped disk surrenders its whole share, including the
    // momentum it would otherwise have supplied to the radial flow.
    const strike=this.strike;
    const blocked=strike ? (x:number,z:number,share=.8/12)=>
      strike.intercept(b,jet,x,z,normal*share,normal*share*this.joulesPerNewton,this.pending) : undefined;
    appendLoad(b,jet.x,jet.z,h,.8*this.press,blocked);
    if (!blocked?.(0,0,.2))
      b.surfaceLoad({x:jet.x,y:floor,z:jet.z},{x:0,y:-.2*this.press,z:0},.4*plumeRadius(h));
    if (strike) {
      const free=Math.max(0,1-strike.force/normal);
      this.press*=free;
      jet.thrust*=free;
      this.radial=jet.thrust;
    }
  }

  // Heat shares the pressure pass's first intercept. Only the rover
  // stores radial heat here. Energy in the ground, walls and escaping gas is
  // discarded. Spread a spinning wheel's dose by mass across the wheel.
  heating(b:CommandBatch,step:number,body:{shares:Float64Array;order:number[]},tyres:{load:number}[]) {
    this.absorbed=0;
    const deposit=(id:number,n:number)=>{
      const j=n*this.joulesPerNewton;
      this.pending[id]+=j;
      this.absorbed+=j;
    };
    if (this.joulesPerNewton) {
      body.shares.forEach((n,i)=>deposit(body.order[i],n));
      const nodes=this.rover.craft.nodes;
      this.rover.wheels.forEach((wheel,i)=>{
        const kg=wheel.nodes.reduce((m,k)=>m+nodes[k].mass,0);
        for (const k of wheel.nodes) deposit(k,tyres[i].load*nodes[k].mass/kg);
      });
    }
    // setHeatPower persists. Average even a one-step pulse over the
    // exact interval the solver integrates, then explicitly clear it.
    if (step%heatEvery===0 && this.pending.some(j=>j>0)) {
      this.pending.forEach((j,i)=>{
        if (!j) return;
        b.setHeatPower(i,j*60/heatEvery);
        this.powered.push(i);
      });
      this.pending.fill(0);
    } else if (this.powered.length) {
      for (const i of this.powered) b.setHeatPower(i,0);
      this.powered.length=0;
    }
  }

  read(w:World,step:number) {
    if (step%heatEvery===0) this.temperatures=w.temperatures();
    this.rows=w.erosion();
    for (const row of this.rows) this.mass+=row.mass;
    const rect=w.groundChanged();
    if (rect) {
      this.patch.heights=w.deformGrid()!.heights;
      for (let j=rect.j0;j<=rect.j1;j++) for (let i=rect.i0;i<=rect.i1;i++)
        this.depth=Math.max(this.depth,-this.patch.heights[j*this.patch.nx+i]);
    }
  }
}
