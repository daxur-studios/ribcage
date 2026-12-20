// Plan 034. Local test stand, forces in N. A prescribed source owns one
// momentum budget. Probes are free to repeat and never spend that budget.
import { CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE } from './commands.ts';
import { type Core, EVENT_FREEZE } from './core.ts';
import { World } from './world.ts';

export type WashMode = 'Propeller' | 'Rotor' | 'Rocket';
export type Vector = [number,number,number];
export const panels = [-1.1,1.1,5.6];
export const panelSize:Vector = [.9,.94,.36];
export const barrier:Vector = [-1,1,0];
export const shieldSize:Vector = [2,2,.12];
export const faces = [4,0,1,3,2, 4,4,6,7,5, 4,0,4,5,1, 4,2,3,7,6, 4,0,2,6,4, 4,1,5,7,3];
export const density = 1.225;

export interface Stream {
  readonly thrust:number;
  sample(x:number,y:number,z:number):Vector;
}

export class WashSource {
  mode: WashMode = 'Propeller';
  power = 1;
  aim = 0; // Horizontal steering in degrees, or lateral rotor travel.
  shield = true;
  vacuum = false;

  get thrust() {
    return this.vacuum && this.mode!=='Rocket' ? 0 : 4800*Math.max(0,Math.min(1,this.power));
  }
  get origin():Vector {
    return this.mode==='Rotor' ? [this.aim/12,3.6,-1.4] : [0,.95,-2.8];
  }

  // Sample a finite jet. The ground turns rotor downwash into an
  // outward stream. A direct rocket plume carries its own gas in vacuum.
  sample(x:number,y:number,z:number):Vector {
    const thrust=this.thrust;
    if (!thrust || y<0) return [0,0,0];
    const [ox,oy,oz]=this.origin, dx=x-ox, dz=z-oz;
    const rotor=this.mode==='Rotor', rocket=this.mode==='Rocket';
    if (this.shield && z>=barrier[2]) {
      const t=(barrier[2]-oz)/dz;
      const height=rotor?y:oy+(y-oy)*t;
      if (height<=shieldSize[1] && Math.abs(ox+dx*t-barrier[0])<=shieldSize[0]/2) return [0,0,0];
    }
    if (rotor) {
      const r=Math.hypot(dx,dz);
      if (r>=5 || y>oy) return [0,0,0];
      const speed=Math.sqrt(2*thrust/(density*Math.PI*1.55**2));
      const down=speed*Math.max(0,1-(r/1.85)**4)*Math.min(1,y);
      const out=speed*Math.max(0,1-y/1.55)*Math.min(1,(5-r)/2)/Math.max(1,r);
      return [dx*out,-down,dz*out];
    }
    const a=this.aim*Math.PI/180, sx=Math.sin(a), sz=Math.cos(a);
    const d=dx*sx+dz*sz;
    if (d<=0 || d>=9) return [0,0,0];
    const radius=rocket ? .42+.31*d : 1.6+.12*d;
    const r2=((dx*sz-dz*sx)**2+(y-oy)**2)/radius**2;
    if (r2>=1) return [0,0,0];
    // Equivalent speed for the local momentum flux, not nozzle speed.
    const speed=Math.sqrt(2*thrust/(density*Math.PI*radius**2))*(1-r2*r2)*Math.min(1,9-d);
    return [sx*speed,0,sz*speed];
  }

  // Only entrained air belongs in the ambient wind read. A direct
  // rocket hit uses sample() in the load pass and nowhere else.
  windAt(x:number,y:number,z:number):Vector {
    return this.mode==='Rocket' ? [0,0,0] : this.sample(x,y,z);
  }
}

export function corners(centre:Vector,size:Vector,r:number) {
  const out=new Float64Array(24);
  for (let i=0;i<8;i++) for (let j=0;j<3;j++)
    out[3*i+j]=centre[j]+(i & [1,4,2][j]?1:-1)*(size[j]/2-r);
  return out;
}

// A flat deck of sleeping targets, shared by the stand and landing trials.
export class PanelDeck {
  readonly world: World;
  readonly forces:Float64Array;
  private batch = new CommandBatch();
  private previous:Float64Array;
  private start:Vector[];
  p:Float64Array;
  tick=0;
  delivered=0;
  constructor(core:Core, sites:readonly [number,number][], shield=false, mass=12) {
    this.forces=new Float64Array(sites.length*24);
    const w=this.world=new World(core), b=this.batch, geometry:number[]=[];
    b.setTerrain(3,3,-100,-100,100,.48);
    const r=.055;
    for (const [id,[x,z]] of sites.entries()) {
      const a=corners([x,panelSize[1]/2,z],panelSize,r);
      b.addSegment(NO_SEGMENT,SEG_NEVER_LIVE,0,0);
      for (let i=0;i<8;i++) {
        b.addNode(a[i*3],a[i*3+1],a[i*3+2],8/mass,r);
        b.setNodeSegment(id*8+i,id);
      }
      b.makeRigid(id);
      geometry.push(id*8,8,6,...faces);
    }
    if (shield) geometry.push(0xffffffff,8,6,...new Uint32Array(corners(barrier,shieldSize,0).buffer),...faces);
    if (w.apply(b).rejected) throw Error('Invalid stand');
    core.ruinGeometry(w.host,Uint32Array.from(geometry));
    // Start with settled bodies. Any subsequent wake is observable.
    for (let i=0;i<60 && this.sleeping<sites.length;i++) this.solve();
    this.previous=this.p=w.positions();
    this.start=sites.map((_,id)=>this.centre(id));
  }
  get sleeping() {return this.world.core.ruinSleeping(this.world.host)}
  private solve() {
    const {core,host}=this.world;
    core.debrisContacts([{host,x:0,z:0,turn:false}]);
    core.ruinStep(host);
    if (this.world.events().some(e=>e.kind===EVENT_FREEZE)) throw Error('Unstable wash stand');
  }
  centre(id:number):Vector {
    const c:Vector=[0,0,0];
    for (let i=id*24;i<id*24+24;i+=3) for (let j=0;j<3;j++) c[j]+=this.p[i+j]/8;
    return c;
  }
  travel(id:number) {
    const [x,,z]=this.centre(id);
    return Math.hypot(x-this.start[id][0],z-this.start[id][2]);
  }
  advance(source:Stream) {
    const b=this.batch, f=this.forces, p=this.p;
    b.clear();
    f.fill(0);
    let demand=0;
    // Each corner takes an eighth of the effective area. Use the
    // approach speed along the stream, with no suction behind it.
    if (source.thrust) for (let i=0;i<p.length;i+=3) {
      const v=source.sample(p[i],p[i+1],p[i+2]);
      const speed=Math.hypot(...v);
      if (!speed) continue;
      let along=0;
      for (let j=0;j<3;j++) along+=60*(p[i+j]-this.previous[i+j])*v[j]/speed;
      const load=.5*density*Math.max(0,speed-along)**2*panelSize[0]*panelSize[1]/8;
      demand+=load;
      for (let j=0;j<3;j++) f[i+j]=v[j]*load/speed;
    }
    const share=demand>source.thrust ? source.thrust/demand : 1;
    this.delivered=demand*share;
    for (let i=0;i<f.length;i+=3) {
      if (f[i] || f[i+1] || f[i+2]) {
        f[i]*=share;
        f[i+1]*=share;
        f[i+2]*=share;
        b.addForce(i/3,f[i],f[i+1],f[i+2]);
      }
    }
    if (b.count && this.world.apply(b).rejected) throw Error('Rejected wash load');
    this.solve();
    this.previous=p;
    this.p=this.world.positions();
    this.tick++;
  }
}

export class WashStand extends PanelDeck {
  readonly source = new WashSource();
  constructor(core:Core, mode:WashMode, shield=true) {
    super(core,panels.map(x=>[x,1.45]),shield);
    this.source.mode=mode;
    this.source.shield=shield;
  }
  step() { this.advance(this.source); }
}
