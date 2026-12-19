/** ER 033. The lab has one metre per cell and a single gate on the east face of column 39. */
export const N = 128, WALL = 39, LEVEL = 15, HZ = 30;
export const models = ['Fast spread', 'Virtual pipes', 'Shallow water'];
export const liquids = ['Water', 'Runny lava', 'Thick lava'];
// Gameplay presets in kg/m³, Pa·s and Pa. Water keeps the original pipe rule.
export type Lava = { density:number; viscosity:number; strength:number };
export const runny: Lava = {density:2700, viscosity:9000, strength:1100};
export const thick: Lava = {density:2700, viscosity:45000, strength:3200};
const pours = [undefined, runny, thick];

export type Opening = { offset: number; width: number };

function hill(x: number, z: number) {
  const r = Math.max(0, 1 - x*x - z*z);
  return r*r;
}

/** Same bed for rendering, the interactive page and the headless comparison.
 * A high bowl, a saddle, an island splitting the slope and a closed lower lake. */
export function valleyBed() {
  const bed = new Float32Array(N*N);
  for (let i=0; i<bed.length; i++) {
    const x = i%N, z = Math.floor(i/N)-N/2;
    const bend = 7*hill((x-58)/19, 0) - 5*hill((x-98)/18, 0);
    const slope = Math.min(1, Math.max(0, (x-39)/62));
    const floor = 8.5 - 8*slope + 0.022*Math.max(0, x-104)**2;
    const width = 12 + 10*hill((x-21)/28,0) + 8*hill((x-82)/25,0) + 8*hill((x-107)/21,0);
    const edge = Math.max(0, Math.abs(z-bend)-width, 13-x, x-112);
    const bank = Math.min(21, 0.048*edge*edge + 0.11*edge);
    const peaks = 9*hill((x-25)/24,(z+48)/21) + 12*hill((x-85)/25,(z+51)/19)
      + 6*hill((x-57)/22,(z-44)/18);
    const island = 7*hill((x-80)/14,(z-1)/10);
    bed[i] = floor + bank + peaks + island + 1.6*hill((x-54)/10,(z+4)/9)
      + 0.8*hill((x-104)/9,(z-11)/8);
  }
  return bed;
}

type Solver = {
  memory: WebAssembly.Memory;
  buffer(index: number): number;
  obstacles(): number;
  advance_lava(wall:number, start:number, end:number, dt:number, density:number, viscosity:number, strength:number):void;
  advance(model: number, wall: number, start: number, end: number): void;
};

export class Valley {
  readonly lava?: Lava;
  readonly model: number;
  private readonly wasm: Solver;
  readonly bed: Float32Array;
  readonly depth: Float32Array;
  readonly x: Float32Array;
  readonly z: Float32Array;
  readonly solid: Uint8Array;
  start = 0;
  end = 0;

  constructor(module: WebAssembly.Module, model: number, bed: Float32Array, lava?: Lava) {
    if (lava && model!==1) throw Error('Lava requires virtual pipes');
    this.lava = lava;
    this.model = model;
    this.wasm = new WebAssembly.Instance(module).exports as unknown as Solver;
    const pointers = [0,1,2,3].map(i => this.wasm.buffer(i));
    this.solid = new Uint8Array(this.wasm.memory.buffer,this.wasm.obstacles(),N*N);
    [this.bed,this.depth,this.x,this.z] = pointers.map(offset =>
      new Float32Array(this.wasm.memory.buffer,offset,N*N));
    this.bed.set(bed);
    this.reset({offset:0,width:10});
  }

  reset({offset,width}: Opening) {
    this.start = N/2+offset-width/2;
    this.end = this.start+width;
    this.x.fill(0);
    this.solid.fill(0);
    this.z.fill(0);
    for (let i=0; i<N*N; i++)
      this.depth[i] = i%N<=WALL ? Math.max(0,LEVEL-this.bed[i]) : 0;
  }

  tick() {
    if (this.lava) this.lavaStep(1/HZ);
    else this.wasm.advance(this.model,WALL,this.start,this.end);
  }

  /** Also used for fixed-rate convergence trials. */
  lavaStep(dt:number) {
    const {density,viscosity,strength}=this.lava!;
    this.wasm.advance_lava(WALL,this.start,this.end,dt,density,viscosity,strength);
  }

  /** A and B store face discharges. C stores horizontal cell velocities. */
  current(i: number) {
    if (this.depth[i]<0.02) return [0,0];
    if (this.model===2) return [this.x[i],this.z[i]];
    const k = 0.5/this.depth[i];
    return [(this.x[i]+(i%N ? this.x[i-1] : 0))*k,(this.z[i]+(i>=N ? this.z[i-N] : 0))*k];
  }

  volume(after = -1) {
    let sum = 0;
    for (let i=0;i<N*N;i++) if (i%N>after) sum+=this.depth[i];
    return sum;
  }
}

/** Farthest 2 cm front past the wall, deepest downstream cell and
 * volume-weighted mean speed downstream. Sample outside solver timings. */
export function flowStats(run:Valley) {
  let reach=0, depth=0, moving=0, volume=0;
  for(let i=0;i<N*N;i++) {
    const h=run.depth[i], distance=i%N-WALL;
    if(distance<=0 || h===0) continue;
    volume+=h;
    depth=Math.max(depth,h);
    if(h<.02) continue;
    reach=Math.max(reach,distance);
    const [x,z]=run.current(i);
    moving+=h*Math.sqrt(x*x+z*z);
  }
  return {reach,depth,speed:volume?moving/volume:0,remaining:run.volume()-volume};
}

export function stats(times: number[]) {
  const sorted = times.slice().sort((a,b)=>a-b);
  return {
    mean: times.reduce((a,b)=>a+b,0)/times.length,
    p95: sorted[Math.ceil(times.length*0.95)-1],
  };
}

/** Rewind by restoring exact state every two seconds. Only scratch arrays are omitted. */
export class Comparison {
  readonly runs: Valley[];
  private snapshots: Float32Array[][] = [];
  readonly costs = models.map(()=>[] as number[]);
  frame = 0;
  constructor(module: WebAssembly.Module, compareLiquids=false) {
    const bed = valleyBed();
    this.runs = compareLiquids ? pours.map(lava=>new Valley(module,1,bed,lava)) : models.map((_,i)=>new Valley(module,i,bed));
    this.reset({offset:0,width:10});
  }

  private arrays() { return this.runs.flatMap(v=>[v.depth,v.x,v.z]); }

  reset(opening: Opening) {
    for (const v of this.runs) v.reset(opening);
    this.snapshots = [this.arrays().map(a=>a.slice())];
    for (const t of this.costs) t.length = 0;
    this.frame = 0;
  }

  tick() {
    // Rotate the timing order so no model always runs immediately after drawing.
    for (let j=0; j<3; j++) {
      const i = (j+this.frame)%3, run = this.runs[i];
      const t = performance.now();
      run.tick();
      this.costs[i][this.frame] = performance.now()-t;
    }
    this.frame++;
    if (this.frame%(2*HZ)===0) this.snapshots[this.frame/(2*HZ)] = this.arrays().map(a=>a.slice());
  }

  seekBack(frame: number) {
    const index = Math.floor(frame/(2*HZ));
    this.arrays().forEach((a,i)=>a.set(this.snapshots[index][i]));
    this.frame = index*2*HZ;
    for (const t of this.costs) t.length = this.frame;
  }
}
