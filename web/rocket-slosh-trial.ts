// Plan 043. A closed-tank inertia experiment. All inertia and wall reactions
// come from Ribcage. The parcels approximate bulk motion, not a free surface.
import { CommandBatch, Core, STEP_SECONDS as dt, World, assemble, compileCraft } from '../src/index.ts';
import { NO_SEGMENT, SEG_NEVER_LIVE } from '../src/commands.ts';
import { cylindricalHull } from '../src/parts/cylindrical-hull.ts';
import { ringPoint } from '../src/parts/shared.ts';

export type Vector = [number, number, number];
export const radius = .55, length = 4, parcelRadius = .16;
const n = 12, top = 2 * n, dry = 1100, layers = 4, count = layers * 7, altitude = 12;
export const steering = [500, 350] as const;
const add = (a: Vector, b: Vector): Vector => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
const mul = (v: Vector, k: number): Vector => [v[0]*k, v[1]*k, v[2]*k];
const sub = (a: Vector, b: Vector) => add(a, mul(b, -1));
const dot = (a: Vector, b: Vector) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const angle = (a: Vector, b: Vector) => 2 * Math.asin(Math.min(1, Math.hypot(...sub(a,b)) / 2)) * 180 / Math.PI;

function stage(world: World, locked: boolean) {
  const part = cylindricalHull({ radius, length, rings: 3, ringNodes: n, nodeRadius: .035,
    wallArea: .00045, mass: dry }, 'frames');
  const capacity = 800 * part.compartments[0].volume, fuel = .35 * capacity;
  const b = new CommandBatch();
  b.setPlanet({ centre: [0, 0, 0], radius: 1, g0: 0 });
  b.setAir(0, 0, [0, 0, 0], 340);
  compileCraft(b, assemble({ root: 'tank', parts: [{ id: 'tank', part }], joins: [],
    place: { x: 0, y: altitude, z: 0, yaw: 0 } }), { segments: false, structDamp: 0 });
  const first = part.nodes.length;
  // Keep the shell rigid in both runs to isolate the effect of changing inertia.
  b.addSegment(NO_SEGMENT, SEG_NEVER_LIVE, 0, 0);
  for (let i = 0; i < first; i++) b.setNodeSegment(i, 0);
  b.addTank(capacity, fuel);
  for (let i = 0; i < count; i++) {
    const slot = i % 7;
    const [x,z] = ringPoint(6, slot % 6, slot === 6 ? 0 : .333);
    // A tank node must retain positive dry mass even at empty.
    b.addNode(x, altitude + .205 + Math.floor(i/7)*.33, z, count/(fuel + .001), parcelRadius);
    if (locked) {
      b.dock(0, first+i, 1e-8, 0, .1, 1);
      b.setNodeSegment(first+i, 0);
    }
  }
  b.addTankNodes(0, Array.from({length: count}, (_,i) => [first+i, 1/count] as const));
  b.makeRigid(0);
  if (!locked) {
    // The structural surface beams form the collision cage. No tangential
    // friction, low overlap recovery speed to avoid a springy rebound.
    b.allCollide('nodes', Array.from({ length: first+count }, (_,i) => i >= first));
    b.allCollide('beams', part.beams.map(m => !!m.surface));
    b.setContact(0, .2);
  }
  // Opposite jets at the two ends generate a couple, with a matching
  // counter-pulse. No propellant leaves the test article during the test.
  for (const j of [0,6]) b.addThruster(top+j, n+j, 1200);
  for (const [axis, thrust] of [[0,steering[0]],[3,steering[1]]]) {
    for (const j of [axis,axis+6]) {
      const k = (j+6)%n;
      b.addThruster(top+k, top+j, thrust);
      b.addThruster(j, k, thrust);
    }
  }
  const result = world.apply(b);
  if (result.rejected) throw Error('Rejected setup ' + JSON.stringify(result));
  return first;
}

export type Manoeuvre = 'coast' | 'turn' | 'brake' | 'both';
export function slosh(core: Core, locked: boolean, mode: Manoeuvre = 'both') {
  const w = new World(core);
  try {
    const first = stage(w, locked);
    const frames = [];
    let previous: Vector = [0,1,0];
    for (let tick = 0; tick < 480; tick++) {
      const braking = (mode === 'both' || mode === 'brake') && tick >= 30 && tick < 72;
      const steer = mode === 'both' || mode === 'turn';
      const turn = !steer ? 0 : tick >= 78 && tick < 108 ? 1 : tick >= 144 && tick < 174 ? -1 : 0;
      const b = new CommandBatch();
      for (const start of [0, 2, 4, 6, 8]) {
        const on = start === 0 ? braking : start === 2 || start === 6 ? turn === 1 : turn === -1;
        b.setThrottle(start, Number(on));
        b.setThrottle(start + 1, Number(on));
      }
      if (w.apply(b).rejected) throw Error('Rejected jet command');
      w.step();
      const p = w.positions();
      const point = (i: number): Vector => [p[3*i], p[3*i+1], p[3*i+2]];
      const aft = mul(add(point(0),point(6)), .5);
      const axis = mul(sub(mul(add(point(top),point(top+6)), .5), aft), 1/length);
      const right = mul(sub(point(0),aft), 1/radius);
      const depth = mul(sub(point(3),aft), 1/radius);
      const parcels = Array.from({length: count}, (_,i) => {
        const r = sub(point(first+i), aft);
        return [dot(r,right), dot(r,axis), dot(r,depth)] as Vector;
      });
      const centre = mul(parcels.reduce(add), 1/count);
      // Free parcels have their own vessel ids. Angular momentum is about
      // the common world origin, so it can be summed without a frame shift.
      const total = { mass: 0, momentum: [0,0,0] as Vector, spin: [0,0,0] as Vector };
      for (const id of new Set(w.vessels().nodeVessel)) {
        const props = w.vesselProps(id);
        total.mass += props.mass;
        total.momentum = add(total.momentum, props.momentum);
        total.spin = add(total.spin, props.spin);
      }
      frames.push({ t: (tick+1)*dt, braking, turn, axis, right, depth, aft, parcels,
        centre, rate: angle(previous,axis)/dt, ...total });
      previous = axis;
    }
    return { frames, fuel: w.tankFuel()[0], hash: w.stateHash };
  } finally { w.free(); }
}
export type SloshFrame = ReturnType<typeof slosh>['frames'][number];
