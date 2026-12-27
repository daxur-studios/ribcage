// Plan 043. A closed-tank inertia experiment. Native parcel contacts in
// the demo, or a host-side volume constraint for the headless comparison.
import { CommandBatch, Core, STEP_SECONDS as dt, World, assemble, compileCraft } from '../src/index.ts';
import { NO_SEGMENT, SEG_NEVER_LIVE } from '../src/commands.ts';
import { cylindricalHull } from '../src/parts/cylindrical-hull.ts';
import { ringPoint } from '../src/parts/shared.ts';
import { fuelVolume } from './fuel-volume.ts';

export type Vector = [number, number, number];
export const radius = .55, length = 4, parcelRadius = .16;
const dry = 1100, altitude = 12;
// A column, rings, or rings with a centre node. The four-point rings match
// the second moments of the original seven-point layers about all three axes.
const hex = { layers: 4, ring: 6, centre: true, offset: .333, start: .205, pitch: .33,
  size: parcelRadius, rotation: 0, wall: 12 } as const;
const square = { ...hex, ring: 4, centre: false, offset: hex.offset*Math.sqrt(6/7) } as const;
const dense = { ...hex, layers: 5, ring: 8, offset: .34, start: .18, pitch: .26, size: .125 } as const;
export const layouts = {
  column: { ...hex, layers: 3, ring: 0, offset: 0, start: .25, pitch: .45, size: .21 },
  square,
  squareRotated: { ...square, rotation: 2 },
  hex,
  rotated: { ...hex, rotation: 2 }, // 15 degrees, halfway between wall rails
  smaller: { ...hex, size: .14 },
  dense,
  finerWall: { ...hex, wall: 16 },
  finerRotated: { ...hex, wall: 16, rotation: 2 },
  finerDense: { ...dense, wall: 16 },
} as const;
export type Layout = keyof typeof layouts;
export type Model = Layout | 'bulk' | 'bulkFine' | 'bulkWall';
export const steering = [500, 350] as const;
const add = (a: Vector, b: Vector): Vector => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
const mul = (v: Vector, k: number): Vector => [v[0]*k, v[1]*k, v[2]*k];
const sub = (a: Vector, b: Vector) => add(a, mul(b, -1));
const dot = (a: Vector, b: Vector) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const angle = (a: Vector, b: Vector) => 2 * Math.asin(Math.min(1, Math.hypot(...sub(a,b)) / 2)) * 180 / Math.PI;

export function stage(world: World, locked: boolean, layout: Model) {
  const bulk = layout === 'bulk' || layout === 'bulkFine' || layout === 'bulkWall';
  const pack = bulk ? { ...layouts.column, layers: 1, start: .7, wall: layout === 'bulkWall' ? 16 : 12 } : layouts[layout];
  const n = pack.wall, top = 2*n;
  const width = pack.ring + Number(pack.centre), count = pack.layers * width;
  const shell = (ringNodes: number) => cylindricalHull({ radius, length, rings: 3, ringNodes,
    // Keep the shorter beams inside the assembly stiffness budget before
    // rigidifying the shell. Only their collision geometry is active in flight.
    nodeRadius: .035, wallArea: .00045*(12/ringNodes)**2, mass: dry }, 'frames');
  const reference = shell(12), part = n === 12 ? reference : shell(n);
  if (n !== 12) {
    // Refining the rigid cage would also change the dry inertia and polygon
    // volume. Preserve each ring's mass and use the same nominal fill below.
    for (let j = 0; j < 3; j++) {
      const mass = reference.nodes.slice(j*12, (j+1)*12).reduce((s,p) => s+p.mass, 0);
      for (let i = 0; i < n; i++) part.nodes[j*n+i].mass = mass/n;
    }
  }
  const capacity = 800 * reference.compartments[0].volume, fuel = .35 * capacity;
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
    const slot = i % width;
    const [x,z] = pack.ring && slot < pack.ring
      ? ringPoint(pack.ring, slot, pack.offset, pack.rotation) : [0,0];
    // A tank node must retain positive dry mass even at empty.
    b.addNode(x, altitude + pack.start + Math.floor(i/width)*pack.pitch, z, count/(fuel + .001), pack.size);
    if (locked) {
      b.dock(0, first+i, 1e-8, 0, .1, 1);
      b.setNodeSegment(first+i, 0);
    }
  }
  b.addTankNodes(0, Array.from({length: count}, (_,i) => [first+i, 1/count] as const));
  b.makeRigid(0);
  if (!locked) {
    // Request distinct vessel IDs on spawn. In the volume trial only the
    // one carrier is eligible, so it can never make a sphere contact.
    b.allCollide('nodes', Array.from({ length: first+count }, (_,i) => i >= first));
    if (!bulk) {
      // Frictionless beam cage with low overlap recovery speed.
      b.allCollide('beams', part.beams.map(m => !!m.surface));
      b.setContact(0, .2);
    }
  }
  // Opposite jets at the two ends generate a couple, with a matching
  // counter-pulse. No propellant leaves the test article during the test.
  for (const j of [0,n/2]) b.addThruster(top+j, n+j, 1200);
  for (const [axis, thrust] of [[0,steering[0]],[n/4,steering[1]]]) {
    for (const j of [axis,axis+n/2]) {
      const k = (j+n/2)%n;
      b.addThruster(top+k, top+j, thrust);
      b.addThruster(j, k, thrust);
    }
  }
  const result = world.apply(b);
  if (result.rejected) throw Error('Rejected setup ' + JSON.stringify(result));
  // A smooth bore of the same capacity as the polygonal control.
  const volume = bulk && !locked ? fuelVolume(Math.sqrt(capacity/(800*Math.PI*length)),
    length, fuel/capacity, layout === 'bulkFine' ? 192 : 96) : undefined;
  const transverse = volume ? world.segmentProps(0)!.inertia[0] : 0;
  return { first, count, n, top, volume, transverse };
}

const cross = (a: Vector, b: Vector): Vector =>
  [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];

// Outward relative speed to remove. The same contact law runs against a
// prescribed tank in the oscillation test and a free shell in flight.
export function volumeContact(volume: ReturnType<typeof fuelVolume>, axis: Vector, lever: Vector, relative: Vector) {
  const y = dot(lever,axis);
  const lateral = sub(lever,mul(axis,y)), r = Math.hypot(...lateral);
  const radial: Vector = r < 1e-10 ? [0,0,0] : mul(lateral,1/r);
  // Four semi-implicit substeps advance a constant force by 5/8 of
  // delta-v times dt. Split a stop across two ticks to meet the wall.
  const horizon = 1.375*dt;
  const ahead = r + horizon*dot(relative,radial);
  const axial = y + horizon*dot(relative,axis);
  let excess = 0, penetration = 0, normal: Vector | undefined;
  for (const plane of volume.planes) {
    const d = plane.radial*ahead + plane.axial*(Math.abs(axial)-length/2) - plane.limit;
    if (d > excess) {
      excess = d;
      penetration = Math.max(0, plane.radial*r + plane.axial*(Math.abs(y)-length/2) - plane.limit);
      normal = r < 1e-10 ? mul(axis,Math.sign(axial))
        : add(mul(radial,plane.radial),mul(axis,plane.axial*Math.sign(axial)));
    }
  }
  if (!normal) return;
  // Recover residual penetration gradually as the contact normal turns.
  const speed = Math.min(excess/dt, dot(relative,normal) + .2*penetration/dt);
  if (speed > 0) return { normal, speed };
}

// The native tank node carries the first moment. No intrinsic liquid spin.
// A frictionless, inelastic contact stops outward motion of the centroid
// against the volume limit. Only the dry shell's transverse inertia enters
// because the surface of revolution cannot apply a torque about its axis.
function react(w: World, b: CommandBatch, tank: ReturnType<typeof stage>, volume: ReturnType<typeof fuelVolume>) {
  const { first, n, top, transverse } = tank;
  const p = w.positions(), ids = w.vessels().nodeVessel;
  if (ids[first] === ids[0]) throw Error('Fuel and hull must have independent momenta');
  const shell = w.vesselProps(ids[0]), liquid = w.vesselProps(ids[first]);
  const point = (i: number): Vector => [p[3*i], p[3*i+1], p[3*i+2]];
  const centre = mul(add(point(n),point(n+n/2)), .5);
  const axis = mul(sub(point(top),point(0)), 1/length);
  const lever = sub(point(first),centre);
  const spin = sub(shell.spin,cross(centre,shell.momentum));
  const drift = sub(mul(liquid.momentum,1/liquid.mass),mul(shell.momentum,1/shell.mass));
  const relative = sub(drift,cross(mul(spin,1/transverse),lever));
  const contact = volumeContact(volume,axis,lever,relative);
  if (!contact) return;
  const { normal, speed } = contact;
  // The core freezes body torque per tick, but the two centres translate
  // between kicks. Use the mean lever at the four kick times (0..3/4 dt).
  // Relative acceleration from the pair is parallel to the impulse.
  const at = add(lever,mul(drift,.375*dt));
  const torque = cross(at,normal);
  const invMass = 1/liquid.mass + 1/shell.mass + dot(torque,torque)/transverse;
  const force = mul(normal, speed/(dt*invMass));
  b.addForce(first,...mul(force,-1));
  // Affine weights put the opposite force at the same point on the
  // rigid shell, including its moment. No direct edits to pose or speed.
  for (const j of [0,n/4]) {
    const weight = dot(at,sub(point(n+j),centre))/(2*radius**2);
    b.addForce(n+j,...mul(force,weight));
    b.addForce(n+j+n/2,...mul(force,-weight));
  }
  const endWeight = dot(at,axis)/(2*length);
  for (const j of [0,n/2]) {
    b.addForce(j,...mul(force,.25-endWeight));
    b.addForce(top+j,...mul(force,.25+endWeight));
  }
}

export type Manoeuvre = 'coast' | 'turn' | 'brake' | 'both';
export function advance(w: World, tick: number, mode: Manoeuvre, tank: ReturnType<typeof stage>) {
  const braking = (mode === 'both' || mode === 'brake') && tick >= 30 && tick < 72;
  const steer = mode === 'both' || mode === 'turn';
  const turn = !steer ? 0 : tick >= 78 && tick < 108 ? 1 : tick >= 144 && tick < 174 ? -1 : 0;
  const b = new CommandBatch();
  for (const start of [0, 2, 4, 6, 8]) {
    const on = start === 0 ? braking : start === 2 || start === 6 ? turn === 1 : turn === -1;
    b.setThrottle(start, Number(on));
    b.setThrottle(start + 1, Number(on));
  }
  if (tank.volume && tick > 0) react(w, b, tank, tank.volume);
  if (w.apply(b).rejected) throw Error('Rejected jet command');
  const steps = w.step();
  if (tank.volume && steps !== 4) throw Error('Volume contact assumes four substeps');
  return { braking, turn };
}

export const ticks = 480;
export function slosh(core: Core, locked: boolean, mode: Manoeuvre = 'both', layout: Model = 'hex') {
  const w = new World(core);
  try {
    const tank = stage(w, locked, layout);
    const { first, count, n, top } = tank;
    const frames = [];
    let previous: Vector = [0,1,0];
    for (let tick = 0; tick < ticks; tick++) {
      const { braking, turn } = advance(w, tick, mode, tank);
      const p = w.positions();
      const point = (i: number): Vector => [p[3*i], p[3*i+1], p[3*i+2]];
      const aft = mul(add(point(0),point(n/2)), .5);
      const axis = mul(sub(mul(add(point(top),point(top+n/2)), .5), aft), 1/length);
      const right = mul(sub(point(0),aft), 1/radius);
      const depth = mul(sub(point(n/4),aft), 1/radius);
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
