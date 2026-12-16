/** ER 033. A single open river reach on the same virtual pipes as the valley.
 * The ends stand in for upstream supply and a free-draining downstream reach. */
import {HZ, N, Valley} from './valley-sim.ts';

const slope=5/64, depth=2, width=10;
// At steady flow the pressure term replaces the pipe's 1.5% loss per step.
const supply=9.81*slope*depth/(HZ*.015);
const row=(z:number)=>(z+N/2)*N;
const floor=(x:number)=>12-x*slope;
const fields=(v:Valley)=>[v.depth,v.x,v.z];
const profile=(i:number)=>Math.max(0,Math.abs(Math.floor(i/N)-N/2+.5)-width/2);
const initialFlow=Math.fround(supply);

/** Local streaming experiment. A pristine reach needs no per-cell data.
 * Keep face flows even at a dry cell, which can own a neighbour's edge. */
export interface RiverSnapshot {
  carved:boolean;
  cells:Uint16Array;
  values:Float32Array;
}

export class River {
  readonly run:Valley;
  private readonly reference:Float32Array[];
  private quiet=0;
  private pulse=0;
  private balance=0;
  private window=0;
  steps=0;
  asleep=true;
  carved=false;
  incoming=0;
  outgoing=0;

  constructor(module:WebAssembly.Module, saved?:RiverSnapshot) {
    const v=this.run=new Valley(module,1,new Float32Array(N*N));
    v.reset({width:N,offset:0});
    v.depth.fill(0);
    for(let i=0;i<N*N;i++) {
      const x=i%N, bank=profile(i);
      v.bed[i]=floor(x)+(bank ? 4+Math.min(10,bank*.12) : 0);
      if(!bank) {
        v.depth[i]=depth;
        if(x<N-1) v.x[i]=supply;
      }
    }
    if(saved) {
      if(saved.carved) this.excavate();
      saved.cells.forEach((i,k)=>{
        v.depth[i]=saved.values[3*k];
        v.x[i]=saved.values[3*k+1];
        v.z[i]=saved.values[3*k+2];
      });
    }
    this.reference=fields(v).map(a=>a.slice());
  }

  snapshot():RiverSnapshot {
    if(!this.asleep) throw Error('A moving flood must stay active');
    const {depth:h,x,z}=this.run, cells=[], values=[];
    for(let i=0;i<h.length;i++) {
      const dry=profile(i)>0;
      if(h[i]===(dry?0:depth) && x[i]===(dry||i%N===N-1?0:initialFlow) && z[i]===0) continue;
      cells.push(i);
      values.push(h[i],x[i],z[i]);
    }
    return {carved:this.carved,cells:Uint16Array.from(cells),values:Float32Array.from(values)};
  }

  get flooding() { return this.pulse>0; }
  get inflow() { return width*(supply+(this.flooding?8:0)); }
  get branchFlow() {
    let q=0;
    for(let z=width/2;z<=20;z++) q+=this.run.x[row(z)+N/2];
    return q;
  }

  private wake() {
    this.asleep=false;
    this.quiet=this.balance=this.window=0;
    fields(this.run).forEach((a,i)=>this.reference[i].set(a));
  }

  // Excavate a parallel channel with two sloped junctions. Lower the bed
  // under dry cells only. Filling it must take water from the original river.
  cut() {
    if(this.carved) return;
    this.excavate();
    this.wake();
  }

  private excavate() {
    this.carved=true;
    for(let x=24;x<=104;x++) {
      const centre=Math.min(15,x-22,106-x);
      for(let z=Math.max(width/2,centre-3);z<=centre+3;z++)
        this.run.bed[row(z)+x]=floor(x)+.5;
    }
  }

  surge() {
    this.pulse+=6*HZ;
    this.wake();
  }

  // Test the whole field against the start of each two-second window.
  // A small per-tick change can still mean a lake is slowly draining.
  private stable() {
    const arrays=fields(this.run);
    for(let k=0;k<arrays.length;k++) {
      const a=arrays[k], ref=this.reference[k], tolerance=k===0 ? .002 : .005;
      for(let i=0;i<a.length;i++) if(Math.abs(a[i]-ref[i])>tolerance) return false;
    }
    return true;
  }

  tick() {
    if(this.asleep) return;
    const v=this.run, h=v.depth, input=this.inflow/HZ;
    v.tick();
    this.steps++;
    let output=0;
    for(let z=-width/2;z<width/2;z++) {
      const first=row(z), last=first+N-1;
      h[first]+=input/width;
      // Let excess stage leave at 6 m/s. Account for the incoming pipe step.
      const excess=h[last]-(depth+supply/HZ);
      const drain=Math.min(h[last],Math.max(0,(supply+6*excess)/HZ));
      h[last]-=drain;
      output+=drain;
    }
    this.incoming+=input;
    this.outgoing+=output;
    if(this.pulse) {
      if(--this.pulse===0) this.wake();
      return;
    }
    this.balance+=Math.abs(input-output);
    this.window++;
    if(this.window%5===0 && !this.stable()) {
      this.wake();
    } else if(this.window===2*HZ) {
      this.quiet=this.balance<.06 ? this.quiet+1 : 0;
      this.asleep=this.quiet===3;
      this.window=this.balance=0;
      fields(v).forEach((a,i)=>this.reference[i].set(a));
    }
  }
}
