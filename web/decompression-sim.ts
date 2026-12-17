// ER 034. Pressure stand in free fall. +z points through the aperture.
import { CommandBatch } from '../src/commands.ts';
import { type Core, EVENT_SEATED } from '../src/core.ts';
import { addHuman } from '../src/parts/human.ts';
import type { Walker } from '../src/parts/walker.ts';
import { World, type FrameMotion } from '../src/world.ts';
import { HZ, Port, Room, SUBSTEPS, transfer } from './pressure-sim.ts';

export const apertures = {
  hatch: { width: 0.8, height: 2, y: 0.92 },
  window: { width: 0.4, height: 0.4, y: 1.24 },
};
export type Setup = { opening: keyof typeof apertures; distance: number; strapped: boolean; outside: number };
export const initial: Setup = { opening: 'hatch', distance: 0.35, strapped: false, outside: 25_000 };
export const thickness = 0.14;
const rest: FrameMotion = { pivot: [0,0,0], residual: [0,0,0], omega: [0,0,0], alpha: [0,0,0] };

// Parallel pinned capsules tile the bulkhead. Leave the specified clear
// rectangle between their inner surfaces. Only the end wall is collidable.
function bulkhead(b: CommandBatch, w: Walker, setup: Setup) {
  const { width, height, y } = apertures[setup.opening];
  const r = thickness / 2;
  let n = w.nodeCount, count = 0;
  function bar(x: number, y: number, dx: number, dy: number) {
    b.addNode(x, y, r, 0, r);
    b.addNode(x + dx, y + dy, r, 0, r);
    b.addBeam(n, n+1, { rest: Math.abs(dx + dy), compliance: 0, damping: 0, yieldStrain: 1, breakStrain: 2 });
    n += 2;
    count++;
  }
  for (const sign of [-1, 1]) {
    for (let d = width/2+r; d < 1.25; d += 0.1) bar(sign*d, -0.3, 0, 2.6);
    for (let h = y + sign*(height/2+r); h > -0.4 && h < 2.4; h += sign*0.1)
      bar(-width/2, h, width, 0);
  }
  b.setContact(0.5, 2);
  // Omit the walker's coincident hinge pins. Keep a forward knee sample
  // from each leg (six hinge triples per leg after torso and feet).
  const skin = new Set([...w.torso, ...w.feet, ...w.hands, w.head, 16+8, 16+18+8]);
  b.allCollide('nodes', Array.from({length: w.nodeCount}, (_,i) => skin.has(i)));
  b.allCollide('beams', Array(count).fill(true));
  if (setup.strapped) {
    const z = -setup.distance - 0.3;
    // A wide triangle on the seat back (shoulders and hip centre).
    // Nearly collinear mounts let the whole restraint rock after venting.
    b.addNode(0.2, 1.54, z, 0, 0.01);
    b.addNode(0, 0.94, z, 0, 0.01);
    b.addNode(-0.2, 1.54, z, 0, 0.01);
    b.seatCharacter(w.character, n, n+1, n+2);
  }
}

// Effective areas in m². Spread the torso load over its corners so the
// air can turn the body. The remaining loads let the limbs trail behind.
function patches(w: Walker) {
  return [
    { nodes: w.torso, area: 0.24 },
    { nodes: [w.head], area: 0.04 },
    ...w.hands.map(n => ({ nodes: [n], area: 0.035 })),
    ...[0,1].map(i => ({ nodes: w.feet.slice(i*4, i*4+4), area: 0.065 })),
  ];
}

function centre(p: Float64Array, nodes: number[], axis: number) {
  let sum = 0;
  for (const n of nodes) sum += p[3*n+axis]!;
  return sum/nodes.length;
}

export class Decompression {
  world: World;
  walker: Walker;
  setup: Setup;
  gas = new Room(24, 100_000);
  breach: Port;
  loads: ReturnType<typeof patches>;
  positions: Float64Array;
  previous: Float64Array;
  step = 0;
  flow = 0;
  speed = 0;
  seated = false;
  contactAt = 0;
  clearAt = 0;
  impulse = 0;
  jetImpulse = 0;

  constructor(core: Core, setup: Setup) {
    this.setup = { ...setup };
    const a = apertures[setup.opening];
    this.breach = new Port(this.gas, setup.outside, a.width*a.height);
    this.world = new World(core);
    const b = new CommandBatch();
    const w = this.walker = addHuman(b, { node: 0, segment: 0, joint: 0, character: 0 },
      { x: 0, y: 0, z: -setup.distance });
    b.setCharacterAssist(w.character, 0);
    bulkhead(b, w, setup);
    this.loads = patches(w);
    if (this.world.apply(b).rejected) throw Error('Cabin setup rejected');
    this.world.stepInFrame(rest);
    this.seated = this.world.events().some(e => e.kind === EVENT_SEATED);
    this.previous = this.positions = this.world.positions();
  }

  tick() {
    const p = this.positions;
    const a = apertures[this.setup.opening];
    const area = a.width*a.height;
    const samples = this.loads.map(({ nodes, area }) => {
      const x = centre(p, nodes, 0), y = centre(p, nodes, 1), z = centre(p, nodes, 2);
      const dx = Math.max(0, Math.abs(x)-a.width/2), dy = Math.max(0, Math.abs(y-a.y)-a.height/2);
      const spread = 2*Math.PI*(z*z + dx*dx + dy*dy);
      const speed = (z-centre(this.previous, nodes, 2))*HZ;
      return { nodes, area, z, spread, speed, impulse: 0 };
    });
    // Approximate occlusion by the torso's projected overlap at the rim.
    // Taper away across 12 cm and leave at least 10% for gaps.
    const torso = this.walker.torso;
    const overlap = (axis: number, mid: number, length: number) => {
      const values = torso.map(n => p[3*n+axis]!);
      return Math.max(0, Math.min(mid+length/2, Math.max(...values)) -
        Math.max(mid-length/2, Math.min(...values)));
    };
    const gap = Math.max(0, -Math.max(...torso.map(n => p[3*n+2]!)),
      Math.min(...torso.map(n => p[3*n+2]!))-thickness);
    const covered = overlap(0,0,a.width)*overlap(1,a.y,a.height)*Math.max(0, 1-gap/0.12);
    this.breach.area = Math.max(0.1*area, area-covered);
    const ports = [this.breach], dt = 1/(HZ*SUBSTEPS);
    this.flow = 0;
    for (let i=0; i<SUBSTEPS; i++) {
      const density = this.gas.kg/this.gas.volume;
      transfer(ports, dt);
      const mass = this.breach.kg;
      if (mass <= 0) continue;
      this.flow += mass*HZ;
      const budget = mass*this.breach.speed;
      this.jetImpulse += budget;
      let total = 0;
      const wants = samples.map(s => {
        const wind = mass/(density*dt*(area+s.spread));
        const relative = s.z > thickness ? 0 : Math.max(0, wind-s.speed);
        const drag = 0.5*density*s.area*relative*relative*dt;
        total += drag;
        return drag;
      });
      const scale = total > budget ? budget/total : 1;
      samples.forEach((s,j) => s.impulse += wants[j]!*scale);
    }
    const b = new CommandBatch();
    for (const s of samples) {
      this.impulse += s.impulse;
      if (s.impulse > 0) for (const n of s.nodes) b.addForce(n, 0, 0, HZ*s.impulse/s.nodes.length);
    }
    if (this.world.apply(b).rejected) throw Error('Air load rejected');
    this.world.stepInFrame(rest);
    this.step++;
    this.previous = p;
    this.positions = this.world.positions();
    this.speed = (centre(this.positions, torso, 2)-centre(p, torso, 2))*HZ;
    // Only wall beams are flagged. A broad-phase candidate by itself
    // does not prove contact. Look for a node touching a capsule.
    if (!this.contactAt) {
      const pairs = this.world.craftPairs();
      if (pairs.kind.some((kind,i) => kind === 1 && pairs.gap[i]! <= 0.002)) this.contactAt = this.step;
    }
    if (!this.clearAt) {
      let clear = true;
      for (let j=0; j<this.walker.nodeCount; j++) {
        if (this.positions[3*j+2]! < thickness+0.11) clear = false;
      }
      if (clear) this.clearAt = this.step;
    }
  }
}
