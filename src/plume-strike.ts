// Plan 034. A clamped guard above a leaking fuel pod. Each strip is one
// thermal beam between fixed supports. The pod is a lumped mass on a
// four-strut mount. Only the pod can move. Both share the rover world.
import type { CommandBatch } from './commands.ts';
import { EVENT_MELTED } from './core.ts';
import type { PadJet } from './landing-wash.ts';
import { HEAT_ROW } from './parts/heat.ts';
import { MATERIALS } from './parts/material.ts';
import { tagTankFire } from './propellants.ts';
import { plumeRadius } from './surface-scene.ts';
import type { World } from './world.ts';

export type Guard='Bare'|'Thin'|'Aluminium'|'Steel';
export const width=.8, span=3*width, deck=.95, radius=.38;
const dry=8, fuel=12;
export class PlumeStrike {
  readonly guard:Guard;
  readonly tank:number;
  readonly strips:{x:number;node:number;beam:number;open:boolean;temperature:number}[]=[];
  readonly centre=[0,.43,0];
  readonly hits:{x:number;y:number;z:number}[]=[];
  get nodes() { return this.tank+5; }
  force=0;
  tankForce=0;
  energy=0;
  temperature=288;
  peak=288;
  burning=false;
  burned=0;

  constructor(guard:Guard,node:number,beam:number) {
    this.guard=guard;
    if (guard!=='Bare') for (const x of [-width,0,width]) {
      this.strips.push({x,node,beam:beam++,open:false,temperature:288});
      node+=2;
    }
    this.tank=node;
  }

  setup(b:CommandBatch) {
    const id=this.guard==='Steel'?'steel':'aluminium',m=MATERIALS[id];
    const area=(this.guard==='Thin'?.004:.005)*width;
    for (const strip of this.strips) {
      for (const z of [-span/2,span/2]) b.addNode(strip.x,deck,z,0,.02);
      const i=strip.node;
      b.addBeam(i,i+1,{rest:span,compliance:span/(m.youngPa*area),damping:100,yieldStrain:.01,breakStrain:.1});
      for (const n of [i,i+1]) b.setNodeHeat(n,m.density*area*span*m.specificHeat/2,width*span);
      b.setBeamHeat(strip.beam,HEAT_ROW[id],area);
    }
    const n=this.tank;
    b.addNode(0,this.centre[1],0,1/(dry+fuel),radius);
    b.setNodeHeat(n,dry*MATERIALS.steel.specificHeat,4*Math.PI*radius**2);
    let anchor=n;
    for (const x of [-.3,.3]) for (const z of [-.3,.3]) {
      b.addNode(x,0,z,0,0);
      b.addBeam(n,++anchor,{rest:Math.hypot(x,this.centre[1],z),compliance:1e-6,damping:2500,yieldStrain:.06,breakStrain:.2});
    }
    b.setAir(1.225,8500,[0,0,0],340);
    b.addTank(fuel,fuel);
    b.addTankNodes(0,[[n,1]]);
    tagTankFire(b,0,'jet',1.5);
    b.leakTank(0,false,n); // No spark. Only a hot wall can light this leak.
  }

  clear() {
    this.force=this.tankForce=this.energy=0;
    this.hits.length=0;
  }

  // Project each disk centre back up the expanding plume. Test the
  // upper strips first, then the pod's circular top projection.
  intercept(b:CommandBatch,jet:PadJet,ox:number,oz:number,n:number,j:number,pending:Float64Array) {
    const [nx,ny,nz]=jet.nozzle,[ax,ay,az]=jet.axis;
    const point=(y:number)=>{
      const h=ny-y,r=plumeRadius(h);
      return {x:nx-ax*h/ay+r*ox,y,z:nz-az*h/ay+r*oz};
    };
    if (ny>deck && this.strips.length) {
      const p=point(deck);
      const strip=this.strips.find(s=>!s.open && p.x>=s.x-width/2 && p.x<s.x+width/2);
      if (strip && Math.abs(p.z)<=span/2) {
        const f=.5+p.z/span;
        // The clamps react the load. Both ends share this strip's heat.
        b.addForce(strip.node,0,-n*(1-f),0);
        b.addForce(strip.node+1,0,-n*f,0);
        pending[strip.node]+=j/2;
        pending[strip.node+1]+=j/2;
        this.hits.push(p);
        this.force+=n;
        this.energy+=j;
        return true;
      }
    }
    const [x,y,z]=this.centre;
    const p=point(y+radius);
    if (ny<=p.y || Math.hypot(p.x-x,p.z-z)>radius) return false;
    b.addForce(this.tank,0,-n,0);
    pending[this.tank]+=j;
    this.hits.push(p);
    this.force+=n;
    this.tankForce+=n;
    this.energy+=j;
    return true;
  }

  read(w:World,temperatures:Float64Array,positions:Float64Array) {
    for (const e of w.events()) if (e.kind===EVENT_MELTED) {
      const strip=this.strips.find(s=>s.beam===e.index);
      if (strip) strip.open=true;
    }
    for (const s of this.strips) s.temperature=temperatures[s.node];
    this.temperature=temperatures[this.tank];
    this.peak=Math.max(this.peak,this.temperature);
    for (let i=0;i<3;i++) this.centre[i]=positions[3*this.tank+i];
    const fire=w.tankFire(0)!;
    this.burning=fire.state==='burning';
    this.burned=fire.burned;
  }
}
