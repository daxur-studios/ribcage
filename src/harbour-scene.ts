// Plan 034. Local experiments on the released command set. The host supplies
// air loads for the street and airship. The boat uses core foil forces.
import { CommandBatch } from './commands.ts';
import { type Core, EVENT_BREAK, EVENT_FREEZE } from './core.ts';
import { AERO_STRIP } from './parts/aero.ts';
import { FractureStreet, type StreetOptions, vortexRadius } from './harbour-fracture.ts';
import { World } from './world.ts';

export type Trial = 'Tornado' | 'Sailboat' | 'Storm' | 'Airship' | 'Hurricane';
export type Point = [number, number, number];
export type Body = {
  kind: 'wall' | 'roof' | 'car' | 'boat' | 'ship';
  kg: number;
  start: number;
  origin: Point;
  reinforced: boolean;
  ties: number[];
};

export class Harbour {
  world: World;
  street?: FractureStreet;
  bodies: Body[] = [];
  mode: Trial;
  strength: number;
  tick = 0;
  peak = 0;
  travel = 0;
  wet = new Set<Body>();
  // Amplitudes in metres. Opposing trains overlap through the eye.
  onshore = 0;
  offshore = 0;
  broken = new Set<number>();
  private forces = new CommandBatch();
  p: Float64Array;
  previous: Float64Array;
  private readonly track = { base: [-43, 0, 0] as const, radius: vortexRadius, east: 10 };
  get centre() { return this.track.base[0] + this.tick / 60 * this.track.east; }
  get town() { return this.mode === 'Tornado' || this.mode === 'Storm' || this.mode === 'Hurricane'; }
  get lost() { return this.street?.roofsLost ?? this.bodies.filter(body => body.kind === 'roof' && this.detached(body)).length; }

  detached(body: Body) {
    if (this.street) return body.start >= 0;
    return body.ties.length > 0 && body.ties.every(i => this.broken.has(i));
  }

  constructor(core: Core, mode: Trial, strength = 1, fracture: boolean | StreetOptions = false) {
    this.world = new World(core);
    this.mode = mode;
    this.strength = strength;
    const b = new CommandBatch(), points: Point[] = [];
    let beam = 0;
    function node(pt: Point, kg: number, radius = .08) {
      b.addNode(...pt, kg ? 1 / kg : 0, radius);
      return points.push(pt) - 1;
    }
    function join(i: number, j: number, limit = 2) {
      const rest = Math.hypot(...points[i].map((v,k) => v - points[j][k]));
      b.addBeam(i, j, {rest, compliance: limit < 1 ? 1e-5 : 2e-7, damping: 500,
        yieldStrain: 2, breakStrain: limit});
      return beam++;
    }
    function brace(start: number) {
      for (let i = start; i < points.length; i++) for (let j = start; j < i; j++) join(i,j);
    }
    // First four nodes in increasing X then Z, next four on the upper face.
    const box = (kind: Body['kind'], origin: Point, size: Point, kg: number, reinforced = false) => {
      const start = points.length;
      const body: Body = {kind, origin, start, reinforced, kg, ties: []};
      this.bodies.push(body);
      const [x,y,z] = origin, [w,h,d] = size;
      for (const dy of h ? [-h/2,h/2] : [0]) for (const dz of [-d/2,d/2]) for (const dx of [-w/2,w/2]) {
        node([x+dx,y+dy,z+dz],kg/(h ? 8 : 4), kind === 'car' ? .31 : .1);
      }
      return body;
    };
    b.setAir(1.225, 0, [0,0,0], 340);
    if (mode === 'Tornado' && strength) b.setVortex({...this.track, speed: 78 * strength});
    if (this.town) {
      if (mode === 'Hurricane') this.hurricane();
      if (fracture) {
        // The quay ends at z = -14. Drop to the bed beyond it so debris
        // can fall into the bay instead of skating across invisible land.
        b.setTerrain(65,65,-160,-164,5,.55);
        b.allTerrainHeights(new Float64Array(65*65).fill(-7,0,30*65));
        if (mode === 'Tornado') b.setWater(-1.4);
      } else b.setTerrain(3,3,-500,-500,500,.55);
      if (mode === 'Storm') {
        b.setWeather({east: 26*strength, north: -34*strength, gust: .48, seed: 27});
        b.setWater(-1.4);
        b.addWave(.5,1,19,.68*strength,.6);
        b.addWave(-1,1,11,.26*strength,.4);
      }
      if (fracture) {
        this.apply(b);
        this.street = new FractureStreet(this.world, fracture===true ? {} : fracture);
        this.bodies = this.street.pieces;
        this.previous = this.p = this.world.positions();
        this.measure();
        return;
      }
      for (const z of [-7,7]) for (let x = -20; x <= 20; x += 10) {
        const roof = box('roof',[x,3.4,z],[7,0,5],510,x === 0);
        node([x,4.55,z],60);
        brace(roof.start);
        // Rounded wall proxies stop passing cars. Leave space above for the roof.
        for (const dx of [-2.25,0,2.25]) for (const dz of [-1.2,1.2]) {
          node([x+dx,1.28,z+dz],0,1.28);
        }
        // One vertical tie and two diagonal braces per corner.
        for (let i = roof.start; i < roof.start + 4; i++) {
          const [a,,c] = points[i];
          for (const offset of [0,1.6]) {
            const pin = node([a-Math.sign(a-x)*offset,2,c],0);
            roof.ties.push(join(i,pin,roof.reinforced ? .32 : .035));
          }
          const side = node([a,2,c-Math.sign(c-z)*1.6],0);
          roof.ties.push(join(i,side,roof.reinforced ? .32 : .035));
        }
      }
      for (const x of [-15,0,15]) {
        const car = box('car',[x,.84,0],[3.5,1,1.5],1000);
        brace(car.start);
      }
      b.allCollide('nodes', points.map(() => true));
    } else if (mode === 'Airship') {
      b.setWeather({east: 9*strength, north: 1.5*strength, shear: .4, gust: .22, seed: 17});
      box('ship',[0,24,0],[14,4,4],1200);
      brace(0);
    } else {
      b.setWater(0);
      b.setWeather({east: 0, north: -8*strength});
      // Sealed 4 m dinghy. Low ballast, an angled sail and a vertical keel.
      box('boat',[0,.16,0],[4,.5,1.6],320);
      for (const y of [1,4]) {
        node([-.57,y,.82],10);
        node([.57,y,-.82],10);
      }
      for (const y of [-1.15,-.35]) for (const x of [-.45,.45]) node([x,y,0],55);
      brace(0);
      b.addCompartment(3.2);
      for (const [a,c,d,e] of [[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]]) {
        b.addHullTri(a,c,d,0);
        b.addHullTri(a,d,e,0);
      }
      for (const k of [0,1]) {
        const n = 8 + 4*k;
        b.addAeroElement(AERO_STRIP, k ? [.6,3,.012] : [7,4,.02]);
        for (let j = n; j < n+4; j++) b.addAeroNode(k,j,.25);
        b.setAeroFrame(k,[n,n+1,n,n+2]);
      }
    }
    this.apply(b);
    this.previous = this.p = this.world.positions();
    this.measure();
  }

  private apply(b: CommandBatch) {
    if (this.world.apply(b).rejected) throw Error('Rejected harbour commands');
  }

  // A straight crossing over a patch small relative to the hurricane.
  // Signed distance in eyewall radii. Only the weather clock is compressed.
  // Apply before sampling the sea so the water, street and arrows all see
  // the same gust. Fixed directions and world tick preserve wave phases.
  private hurricane() {
    const r = (360-this.tick)/120;
    const speed = 54*this.strength*r/Math.max(1,r*r);
    const b = this.forces;
    b.clear();
    b.setWeather({east:-.32*speed,north:-speed,gust:.22,shear:.25,seed:27});
    this.apply(b);
    const [, ,w] = this.world.windAt(0,1,-30);
    const grow = (height:number,wind:number) => {
      const target = Math.min(.95,Math.max(0,wind)/60);
      return height+(target-height)/(target>height ? 36 : 150);
    };
    this.onshore = grow(this.onshore,w);
    this.offshore = grow(this.offshore,-w);
    b.clear();
    b.setWater(-1.4);
    b.addWave(-.32,1,19,this.onshore,.6);
    b.addWave(.32,-1,14,this.offshore,.5);
    this.apply(b);
  }

  wind(x: number, y: number, z: number): Point {
    const flow = this.world.windAt(x,y,z);
    return this.street?.sheltered(x,y,z,flow) ?? flow;
  }

  centreOf({start,kind,origin}: Body): Point {
    if (start < 0) return origin;
    const n = kind === 'roof' && !this.street ? 4 : 8;
    const out: Point = [0,0,0];
    for (let i = start; i < start+n; i++) for (let j = 0; j < 3; j++) out[j] += this.p[3*i+j]/n;
    return out;
  }

  private measure() {
    if (!this.town) return;
    // Sample at fixed ticks, including during half-speed playback.
    for (let i=-23;i<=23;i+=2) this.peak=Math.max(this.peak,Math.hypot(...this.wind(i,2,0)));
    for (const car of this.street?.moving ?? this.bodies) if (car.kind==='car') {
      const [cx,,cz]=this.centreOf(car);
      this.travel=Math.max(this.travel,Math.hypot(cx-car.origin[0],cz-car.origin[2]));
    }
  }

  // Optional host timing includes support failures, new rigid bodies,
  // wet-corner loads, command submission and street probes. Contact
  // geometry rebuilds and the rigid solve count towards the whole step.
  step(timing?: {loadsMs:number; rebuildMs?:number}) {
    const begin=timing ? performance.now() : 0;
    const b = this.forces;
    b.clear();
    if (this.street?.load((x,y,z)=>this.wind(x,y,z),this.mode==='Tornado'?this.centre:undefined,this.strength)) {
      this.p = this.world.positions();
      const extended = this.p.slice();
      extended.set(this.previous);
      this.previous = extended;
    }
    for (const body of this.street?.moving ?? this.bodies) {
      if (body.start < 0 || body.kind === 'boat') continue;
      const roof = body.kind === 'roof', ship = body.kind === 'ship';
      const n = roof && !this.street ? 4 : 8;
      const tied = roof && !this.detached(body);
      for (let i = body.start; i < body.start+n; i++) {
        const k = i*3, y = this.p[k+1];
        const flow = this.wind(this.p[k], y, this.p[k+2]);
        for (let j = 0; j < 3; j++) flow[j] -= 60*(this.p[k+j]-this.previous[k+j]);
        const [u,v,w] = flow;
        const q = .5*1.225/n;
        // Effective drag areas in m². Attached roof suction disappears on
        // release. Loose panels continue to exchange momentum with the air.
        const drag = q*Math.hypot(u,v,w)*(ship ? 36 : roof ? 13 : body.kind === 'wall' ? 9 : 5);
        const lift = tied ? q*.75*35*(u*u+w*w) : 0;
        // Fixed displacement, including lifting gas in the total mass.
        const buoyancy = ship ? 1010*1.225*Math.exp(-y/8500)*9.81/n : 0;
        let dry=1;
        if (this.street && this.p[k+2]<-14 && y<0) {
          const water=this.world.waterSample(this.p[k],this.p[k+2]);
          const wet=Math.min(1,(water.height-y+.15)/.3);
          if (wet>0) {
            // Approximate timber flotation and damp relative to the wave.
            // A flooded car sinks. Only the dry fraction still feels wind.
            this.wet.add(body);
            const mass=body.kg/n*wet;
            const force=(j:number)=>mass*5*(water.velocity[j]-60*(this.p[k+j]-this.previous[k+j]));
            b.addForce(i,force(0),force(1)+mass*9.81*(body.kind==='car'?.3:2),force(2));
            dry=1-wet;
          }
        }
        if (dry) b.addForce(i,dry*drag*u,dry*drag*v*(body.kind === 'car' ? 1.6 : 1)+lift+buoyancy,dry*drag*w);
      }
    }
    if (this.town || this.mode === 'Airship') this.apply(b);
    const loaded=timing ? performance.now() : 0;
    if (timing) timing.rebuildMs=0;
    if (this.street) this.street.step(timing);
    else this.world.step();
    for (const e of this.world.events()) {
      if (e.kind === EVENT_FREEZE) throw Error('Harbour instability');
      if (e.kind === EVENT_BREAK) this.broken.add(e.index);
    }
    this.tick++;
    this.previous = this.p;
    this.p = this.world.positions();
    const solved=timing ? performance.now() : 0;
    if (this.mode==='Hurricane') this.hurricane();
    this.measure();
    if (timing) timing.loadsMs=(loaded-begin)+(performance.now()-solved);
  }
}
