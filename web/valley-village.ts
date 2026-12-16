/** ER 033. Keep standing scenery out of the stepped world until it fails or floats.
 * Water advances at 30 Hz. Free pieces take two ordinary 60 Hz Ribcage steps. */
import {CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE} from '../src/commands.ts';
import type {Core} from '../src/core.ts';
import {World} from '../src/world.ts';
import {HZ, N, Valley, valleyBed, type Opening} from './valley-sim.ts';

export type Mode = 'live' | 'dense' | 'compact' | 'town' | 'fixed' | 'empty';
type Kind = 'wall' | 'roof' | 'pine' | 'car';
export interface Piece {
  kind:Kind;
  x:number; y:number; z:number;
  w:number; h:number; d:number;
  kg:number; lift:number; color:number;
  first:number; // first corner in World, -1 while standing
}
interface House {
  parts:Piece[];
  rows:Uint32Array;
  damage:number[];
  resistance:number;
}
const cell = (x:number,z:number)=>x+(z+N/2)*N;
const interval=2*HZ;
const allCorners=[0,1,2,3,4,5,6,7];
// Two interleaved tetrahedra. Each set has the box's centre and the same
// second moments as the full set. Both sets contribute over one water tick.
const halfCorners=[[0,3,5,6],[1,2,4,7]];

function drifting(first:number,a:Float64Array,prev:Float64Array) {
  // A corner moving over 2 m/s (including spin) gets full sampling.
  for(let k=3*first;k<3*first+24;k+=3) {
    const x=a[k]-prev[k], y=a[k+1]-prev[k+1], z=a[k+2]-prev[k+2];
    if(x*x+y*y+z*z>1/900) return false;
  }
  return true;
}
const faces=Uint32Array.of(4,0,2,3,1, 4,4,5,7,6, 4,0,1,5,4, 4,2,6,7,3, 4,0,4,6,2, 4,1,3,7,5);

// Standing geometry is immutable across releases, resets and rewinds.
function corners(p:Piece) {
  const xyz=new Float64Array(24);
  for(let c=0;c<8;c++) {
    xyz[3*c]=p.x+(c&1 ? .5 : -.5)*p.w;
    xyz[3*c+1]=p.y+(c&2 ? .5 : -.5)*p.h;
    xyz[3*c+2]=p.z+(c&4 ? .5 : -.5)*p.d;
  }
  return new Uint32Array(xyz.buffer);
}

function footprint(p:Piece, solid:Uint8Array, closed:boolean) {
  const halfZ=Math.floor(p.d/2);
  for(let z=p.z-halfZ;z<=p.z+halfZ;z++)
    solid.fill(Number(closed),cell(p.x-(p.w-1)/2,z),cell(p.x+(p.w-1)/2,z)+1);
}

// Cross streets from the dam to the lower lake. Each row lists the z
// coordinates of cottages and parked cars. Leave the island clear.
const streets = [
  [[-12,-5,3,11,17],[-1,7]],
  [[-10,-3,5,13,19],[1,9]],
  [[-8,-1,7,15,21],[3,11]],
  [[-7,-1,7,15,21],[3,11]],
  [[-12,-4,4,12,20],[-8,0,8,16]],
  [[-17,-9,10,18],[-13,-5,14]],
  [[-19,-11,11,19],[-15,15]],
  [[-20,-12,10,18],[-16,-8,14]],
  [[-23,-15,-7,1,9,17],[-19,-11,-3,5,13]],
  [[-24,-16,-8,0,8,16],[-20,-12,-4,4,12]],
  [[-23,-15,-7,1,9,17],[-19,-11,-3,5,13]],
  [[-18,-10,-2,6,14],[-14,-6,2,10,18]],
];

// One metre lanes between two-cell cottages, with parking on the cross streets.
// Prefer low, gentle sites along each reach. Keep the ranger station clear.
function townSites(run:Valley) {
  const sites=[];
  for(let x=43.5;x<=115.5;x+=3) {
    const floor=run.bed[cell(x-.5,0)];
    for(let z=-28;z<=28;z+=4) {
      if(Math.abs(x-80)<6 && Math.abs(z-1)<7) continue;
      const heights=[];
      for(const dx of [-.5,.5]) for(const dz of [-1,0,1])
        heights.push(run.bed[cell(x+dx,z+dz)]);
      const high=Math.max(...heights), low=Math.min(...heights);
      sites.push({x,z,score:high-floor+(high-low)});
    }
  }
  return sites.sort((a,b)=>a.score-b.score).slice(0,300).sort((a,b)=>a.x-b.x||a.z-b.z);
}

function layout(run:Valley,mode:Mode,scale:number) {
  const pieces:Piece[]=[], houses:House[]=[];
  function part(kind:Kind,x:number,y:number,z:number,w:number,h:number,d:number,
                kg:number,lift:number,color:number) {
    const p:Piece={kind,x,y,z,w:w*scale,h:h*scale,d:d*scale,kg:kg*scale**3,lift,color,first:-1};
    pieces.push(p);
    return p;
  }
  // Each side occupies 2 × 5 cells at full scale or 1 × 3 at half scale. The roof
  // needs both supports. A stone cottage on the far bank resists a larger head.
  const cottages=[
    [60.5,4,0xf3be71,8],[68.5,-7,0xc76a45,15],[73.5,12,0xf0dbc2,13],
    [81.5,-14,0x9eacb7,90],[92.5,10,0xf4af63,11],[99.5,-6,0xe0d6b7,22],
  ];
  const trees=[[53,1,5],[56,9,6],[61,-5,5],[65,11,5],[71,-14,6],
    [77,-9,5],[81,11,6],[86,14,5],[89,-10,6],[95,-2,5],[99,14,6],[106,5,5]];
  const cars=[[57,-4,0xffb51d],[66,5,0xe4382e],[78,16,0x3189ed],[92,-7,0xfff1cc]];
  // Repeat the same mix of strengths, tree heights and car models.
  const many=mode==='dense'||scale<1;
  const lots=many?[]:cottages, pines=many?[]:trees, parking=many?[]:cars;
  if(scale<1) {
    townSites(run).forEach(({x,z},i)=>{
      // The matched 10× control occupies every fifth lot, with the same
      // strength and parking on each retained lot as in the 50× town.
      if(mode==='compact' && i%5!==0) return;
      const [,,color,strength]=cottages[i%cottages.length];
      lots.push([x,z,color,strength]);
      for(const j of [0,1]) pines.push([x-1.5,z+2*j-1,trees[(2*i+j)%trees.length][2]]);
      if(i%3!==2) parking.push([x-.5,z+2,cars[Math.round(i*2/3)%cars.length][2]]);
    });
  } else if(mode==='dense') {
    streets.forEach(([homes,spaces],i)=>{
      const x=44.5+i*6;
      for(const z of homes) {
        const [, ,color,strength]=cottages[lots.length%cottages.length];
        lots.push([x,z,color,strength]);
        for(const dz of [-1,2]) pines.push([x-3.5,z+dz,trees[pines.length%trees.length][2]]);
      }
      for(const z of spaces) parking.push([x-.5,z,cars[parking.length%cars.length][2]]);
    });
  }
  for(const [x,z,color,resistance] of lots) {
    const y=run.bed[cell(x-2*scale+.5,z)]+.06*scale;
    const parts=[-1,1].map(s=>part('wall',x+s*scale,y+1.5*scale,z,2,3,5,2400,1.38,color));
    parts.push(part('roof',x,y+3.68*scale,z,4.3,1.36,5.5,1050,2.65,0xa13e32));
    for(const p of parts.slice(0,2)) footprint(p,run.solid,true);
    const rows=new Uint32Array([20,100,0,0,0,0,0,0, 20,100,0,0,0,0,0,0,
      12,50,2,1,2,0,0,0]);
    houses.push({parts,rows,damage:[0,0],resistance});
  }
  for(const [x,z,h] of pines) {
    part('pine',x,run.bed[cell(x,z)]+h*scale/2,z,.65,h,.65,440,2.7,0x267052);
  }
  for(const [x,z,color] of parking) {
    part('car',x,run.bed[cell(x,z)]+.91*scale,z,3.9,1.55,1.95,1210,2.55,color);
  }
  return {pieces,houses};
}

interface Checkpoint {
  reduced:number;
  water:Float32Array[];
  world:Uint8Array;
  previous:Float64Array;
  first:number[];
  supports:{rows:Uint32Array; damage:number[]}[];
}

export class Village {
  readonly run:Valley;
  readonly world:World;
  readonly pieces:Piece[];
  readonly houses:House[];
  readonly mode:Mode;
  readonly counts:{houses:number; trees:number; cars:number};
  readonly scale:number;
  readonly adaptive:boolean;
  reduced=0;
  get live() {return this.mode!=='empty' && this.mode!=='fixed';}
  readonly costs:number[][]=[[],[],[]];
  positions:Float64Array=new Float64Array(0);
  private previous:Float64Array=new Float64Array(0);
  private snapshots:Checkpoint[]=[];
  private batch=new CommandBatch();
  private readonly standing:Uint32Array[];
  private readonly geometry:Uint32Array;
  // Many neighbours sample the same wet cell across both rigid steps.
  private readonly sampled=new Uint8Array(N*N);
  private readonly flowX=new Float64Array(N*N);
  private readonly flowZ=new Float64Array(N*N);
  frame=0;

  constructor(module:WebAssembly.Module,core:Core,mode:Mode='live',adaptive=false) {
    const run=this.run=new Valley(module,1,valleyBed());
    this.mode=mode;
    this.adaptive=adaptive;
    this.scale=(mode==='town'||mode==='compact') ? .5 : 1;
    this.world=new World(core);
    this.batch.setTerrain(N,N,0,-N/2,1,.48);
    this.batch.allTerrainHeights(run.bed);
    this.batch.setContact(.55,2);
    this.apply();
    const site=mode==='empty'?{pieces:[],houses:[]}:layout(run,mode,this.scale);
    this.pieces=site.pieces;
    this.standing=this.live?this.pieces.map(corners):[];
    this.geometry=new Uint32Array(this.standing.length*(3+48+faces.length));
    this.houses=site.houses;
    this.counts={houses:this.houses.length,trees:this.pieces.filter(p=>p.kind==='pine').length,
      cars:this.pieces.filter(p=>p.kind==='car').length};
    this.snapshots.push(this.capture());
  }

  private apply() {
    if(this.batch.count && this.world.apply(this.batch).rejected)
      throw Error('Village physics rejected a command');
    this.batch.clear();
  }

  private capture():Checkpoint {
    const v=this.run;
    return {reduced:this.reduced,water:[v.depth.slice(),v.x.slice(),v.z.slice()],world:this.world.save(),
      previous:this.previous.slice(),first:this.pieces.map(p=>p.first),
      supports:this.houses.map(h=>({rows:h.rows.slice(),damage:h.damage.slice()}))};
  }

  seekBack(frame:number) {
    const index=Math.floor(frame/interval), s=this.snapshots[index], v=this.run;
    [v.depth,v.x,v.z].forEach((a,i)=>a.set(s.water[i]));
    this.world.load(s.world);
    this.positions=this.world.positions();
    this.previous=s.previous.slice();
    this.pieces.forEach((p,i)=>{
      p.first=s.first[i];
      if(p.kind==='wall') footprint(p,v.solid,p.first<0);
    });
    if(this.positions.length) this.contacts();
    this.houses.forEach((h,i)=>{
      h.rows.set(s.supports[i].rows);
      h.damage=s.supports[i].damage.slice();
    });
    this.frame=index*interval;
    this.reduced=s.reduced;
    this.costs.forEach(t=>t.length=this.frame);
  }

  reset(opening:Opening) {
    this.seekBack(0);
    this.run.reset(opening);
    for(const p of this.pieces) if(p.kind==='wall') footprint(p,this.run.solid,true);
    this.snapshots.length=1;
  }

  // Eight equal mass corner nodes, also used as water samples. Each detached
  // chunk becomes one rigid segment, shared with all other debris on this bed.
  private release(p:Piece) {
    const b=this.batch, first=p.first=this.world.nodeCount, segment=first/8;
    const r=Math.min(.29*this.scale,p.w*.27);
    b.addSegment(NO_SEGMENT,SEG_NEVER_LIVE,0,0);
    for(let c=0;c<8;c++) {
      b.addNode(p.x+(c&1?1:-1)*(p.w/2-r),p.y+(c&2?1:-1)*(p.h/2-r),
        p.z+(c&4?1:-1)*(p.d/2-r),8/p.kg,r);
      b.setNodeSegment(first+c,segment);
    }
    b.makeRigid(segment);
    this.apply();
    if(p.kind==='wall') footprint(p,this.run.solid,false);
  }

  // The fracture solver takes convex faces, with fixed vertices embedded
  // and moving corners addressed by their first riding node. Rebuild only
  // on release or restore. Corner bits 0, 1, 2 select positive x, y, z.
  private contacts() {
    const records=this.geometry;
    let n=0;
    for(let i=0;i<this.pieces.length;i++) {
      const first=this.pieces[i].first;
      records[n++]=first;
      records[n++]=8;
      records[n++]=6;
      if(first<0) {
        records.set(this.standing[i],n);
        n+=this.standing[i].length;
      }
      records.set(faces,n);
      n+=faces.length;
    }
    this.world.core.ruinGeometry(this.world.host,records.subarray(0,n));
  }

  private damage() {
    const v=this.run;
    for(const house of this.houses) {
      const {parts,rows,damage,resistance}=house;
      let changed=false;
      for(let j=0;j<2;j++) {
        const p=parts[j];
        if(p.first>=0) continue;
        // Mean hydrostatic and incident dynamic load per metre on each
        // exposed side, in kN/m. An adjacent sealed cell contributes zero.
        const halfZ=Math.floor(p.d/2), halfX=(p.w-1)/2;
        let load=0;
        for(const sign of [-1,1]) {
          let face=0;
          for(let z=p.z-halfZ;z<=p.z+halfZ;z++) {
            const i=cell(p.x+sign*(halfX+1),z), h=v.depth[i];
            if(h<.02) continue;
            const u=Math.max(0,-sign*v.current(i)[0]);
            face+=.5*h*(9.81*h+u*u);
          }
          load=Math.max(load,face/(2*halfZ+1));
          let side=0;
          for(let x=p.x-halfX;x<=p.x+halfX;x++) {
            const i=cell(x,p.z+(halfZ+1)*sign), h=v.depth[i];
            if(h<.02) continue;
            const u=Math.max(0,-sign*v.current(i)[1]);
            side+=.5*h*(9.81*h+u*u);
          }
          load=Math.max(load,side/p.w);
        }
        // Only overload accumulates. Keep fractions across ticks so weak
        // sustained loads and short, strong surges can both break a wall.
        damage[j]+=Math.max(0,load/resistance-1)*55/HZ;
        const n=Math.min(100,Math.floor(damage[j]));
        if(n>rows[8*j+5]) { rows[8*j+5]=n; changed=true; }
      }
      if(changed) {
        this.world.core.resolveSupports(rows);
        parts.forEach((p,j)=>{if(p.first<0 && rows[8*j+7]) this.release(p);});
      }
    }
    for(const p of this.pieces) {
      if(p.first>=0 || (p.kind!=='car' && p.kind!=='pine')) continue;
      const i=cell(p.x,p.z), h=v.depth[i];
      if(h<.08) continue;
      const [u,w]=v.current(i);
      // Root bending depends on wetted height squared. Parked vehicles
      // wake as water reaches the tyres, even in slowly rising water.
      if(p.kind==='car' ? h>.22 : h*h*(u*u+w*w)>32) this.release(p);
    }
  }

  private step(phase:number,existing:number) {
    const v=this.run, a=this.positions, prev=this.previous;
    for(const p of this.pieces) if(p.first>=0) {
      const light=this.adaptive && p.first<existing && drifting(p.first,a,prev);
      const samples=light?halfCorners[phase^(p.first/8&1)]:allCorners;
      if(light) this.reduced++;
      for(let j=0;j<samples.length;j++) {
        const c=p.first+samples[j];
        const k=c*3, x=a[k], y=a[k+1], z=a[k+2];
        const ix=Math.floor(x), iz=Math.floor(z);
        if(ix<0 || ix>=N-1 || iz< -N/2 || iz>=N/2-1) continue;
        // Bilinear weights fade each sample to zero on the dry bank.
        let wet=0, u=0, w=0;
        for(let j=0;j<4;j++) {
          const i=cell(ix+(j&1),iz+(j>>1)), h=v.depth[i];
          if(h<.02) continue;
          const immersed=Math.min(1,(v.bed[i]+h-y+.25*this.scale)/(.55*this.scale));
          if(immersed<=0) continue;
          const weight=immersed*(j&1?x-ix:1-x+ix)*(j&2?z-iz:1-z+iz);
          if(!this.sampled[i]) {
            const flow=v.current(i);
            this.flowX[i]=flow[0];
            this.flowZ[i]=flow[1];
            this.sampled[i]=1;
          }
          wet+=weight;
          u+=weight*this.flowX[i];
          w+=weight*this.flowZ[i];
        }
        if(wet<=0) continue;
        const vx=(x-prev[k])*60, vy=(y-prev[k+1])*60, vz=(z-prev[k+2])*60;
        // Bounded relative drag avoids a launch on a thin advancing front.
        const dx=u/wet-vx, dz=w/wet-vz;
        // Below 6 m/s the cap always wins. Keep the original calculation
        // near the threshold so rounding cannot change a trajectory.
        const drag=dx*dx+dz*dz<35 ? 4 : Math.min(4,24/Math.hypot(dx,dz));
        const mass=p.kg*wet/samples.length;
        this.batch.addForce(c,mass*dx*drag,mass*(9.81*p.lift-6*vy),mass*dz*drag);
      }
    }
    this.apply();
    const {core,host}=this.world;
    core.debrisContacts([{host,x:0,z:0,turn:false}]);
    core.ruinStep(host);
    this.previous=a;
    this.positions=this.world.positions();
  }

  tick() {
    const start=performance.now();
    this.run.tick();
    const mid=performance.now();
    this.reduced=0;
    if(this.live) {
      const existing=this.positions.length/3;
      this.damage();
      if(this.world.nodeCount!==this.positions.length/3) {
        this.contacts();
        this.positions=this.world.positions();
        const prev=this.positions.slice();
        prev.set(this.previous);
        this.previous=prev;
      }
      if(this.positions.length) {
        this.sampled.fill(0);
        this.step(0,existing);
        this.step(1,existing);
      }
    }
    const end=performance.now();
    this.costs[0][this.frame]=mid-start;
    this.costs[1][this.frame]=end-mid;
    this.costs[2][this.frame]=end-start;
    this.frame++;
    if(this.frame%interval===0) {
      this.snapshots[this.frame/interval]=this.capture();
      // The ruin contact rest cache lives outside World.save(). Start both
      // playback and rewind from identical cold contacts at each boundary.
      if(this.positions.length) this.seekBack(this.frame);
    }
  }

  get impact() {
    let trees=0, cars=0;
    for(const p of this.pieces) if(p.first>=0) {
      if(p.kind==='pine') trees++;
      if(p.kind==='car') {
        const k=p.first*3, a=this.positions;
        if(Math.hypot((a[k]+a[k+21])/2-p.x,(a[k+2]+a[k+23])/2-p.z)>1) cars++;
      }
    }
    return {houses:this.houses.filter(h=>h.parts[2].first>=0).length, trees, cars};
  }
}
