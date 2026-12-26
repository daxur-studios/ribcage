// Plan 043. A deliberately marginal ascent article, not a rated launch vehicle.
import { BEAM_BROKEN, BEAM_YIELDED, CommandBatch, Core, PressureFeed, PressureHull, World,
  STEP_SECONDS, assemble, compileCraft, planetAir } from '../src/index.ts';
import { setPatchAir } from '../src/planet-air.ts';
import { cylindricalHull } from '../src/parts/cylindrical-hull.ts';

const radiusM = 6371000, gravityMS2 = 9.81;
const airAt = planetAir({ radiusM, gravityMS2, pressurePa: 101325, gasConstant: 287, gamma: 1.4,
  layers: [[0, 288], [11000, 216], [20000, 216], [80000, 260]] });

export const n = 12, rings = 7, height = 12, fuel = 8500, duration = 45;
const steps = duration / STEP_SECONDS;
export const feedDuration = 14;
const ratedN = 520000;
// Trial settings for a pressure-sensitive inlet. No ambient or wall load term.
export const inlet = { zeroFlowPa: 85000, fullFlowPa: 114000, tripBelow: 0.35 };
const cases = [
  { name: 'Regulated', vent: false, shear: 0, power: 1 },
  { name: 'Valve open', vent: true, shear: 0, power: 1 },
  { name: 'Wind shear', vent: false, shear: 80, power: 1 },
  { name: 'Valve open · 80%', vent: true, shear: 0, power: 0.8 },
];
// A lightweight liquid for this trial. Keep the same mass distribution and
// propulsion in every run. Only the gas supply available to the valve varies.
export const liquidDensity = 175;
const fuelCases = [
  { name: 'Regulated', reserve: 40 },
  { name: 'Sealed', reserve: 0 },
  { name: 'Small bottle', reserve: 6 },
].map(m => ({ ...m, vent: false, shear: 0, power: 1 }));
const feedCases = [
  { ...fuelCases[0], limit: true },
  { ...fuelCases[1], name: 'Sealed · bypass', limit: false },
  { ...fuelCases[1], name: 'Sealed · limited', limit: true },
];

function rocket() {
  const part = cylindricalHull({ radius: 1.25, length: height, rings, ringNodes: n,
    wallArea: 0.00035, mass: 3200 }, 'frames');
  // Effective wall and frame stiffnesses. No weak bay or failure trigger.
  for (const b of part.beams) b.override = b.ring
    ? { ea: 10e6, yieldStrain: 0.035, breakStrain: 0.18 }
    : { ea: 660000, yieldStrain: 0.016, breakStrain: 0.18 };

  // Replace the two flat fans rooted at one rim vertex with symmetric
  // conical ends. Each apex belongs to its end segment and can move.
  part.hull = part.hull.filter(t => !t.nodes.every(i => part.nodes[i].y === part.nodes[t.nodes[0]].y));
  const noseM = 2.5, baseM = 0.6;
  for (const top of [false, true]) {
    const a = top ? (rings - 1) * n : 0;
    const id = part.nodes.push({ ...part.nodes[a], x: 0, z: 0, y: top ? height + noseM : -baseM, mass: 200 }) - 1;
    for (let j = 0; j < n; j++) {
      const p = a + j, q = a + (j + 1) % n;
      part.hull.push({ nodes: top ? [id, q, p] : [id, p, q], compartment: 0 });
      part.beams.push({ ...part.beams[0], a: p, b: id, ring: false });
    }
  }
  part.compartments[0].volume *= 1 + (noseM + baseM) / (3 * height);

  // Fuel and engine mass carried by the aft bay, payload on the upper rim.
  for (let j = 0; j < n; j++) {
    for (const k of [j, n + j]) part.nodes[k].mass += (1300 + fuel) / (2 * n);
    part.nodes[(rings - 1) * n + j].mass += 6800 / n;
    part.thrusters.push({ tail: j, head: n + j, maxThrust: ratedN / n });
  }
  // Keep each bay's skin drag and crossflow. Add nose drag and normal
  // force, and an effective tail stabiliser on the first body station.
  const nose = part.aero.at(-1)!;
  nose.coef[1] += 0.32;
  nose.coef[2] = nose.coef[0];
  part.aero[0].coef[2] = 6;
  return assemble({ root: 'body', parts: [{ id: 'body', part }], joins: [],
    place: { x: 0, y: 2, z: 0, yaw: 0 } });
}

export function centre(p: Float64Array, ring: number, axis: number) {
  let sum = 0;
  for (let j = 0; j < n; j++) sum += p[3 * (ring * n + j) + axis];
  return sum / n;
}

export interface LaunchFrame {
  points: Float64Array;
  flags: Uint8Array;
  altitude: number;
  q: number;
  speed: number;
  density: number;
  g: number;
  wind: number;
  inside: number;
  outside: number;
  gasKg: number;
  fuelKg: number;
  tankM3: number;
  gasM3: number;
  reserveKg: number;
  ventedKg: number;
  throttle: number;
  delivered: number;
  requested: number;
  tripped: boolean;
  burnKg: number;
  compression: number;
  yielded: number;
  broken: number;
  venting: boolean;
  span: number;
}

// Read q at body station 2, on the bay immediately below the mid ring.
// Air and pressure are the inputs to this step. Damage and shape are
// the resulting state. Stop the recording at severe folding or tearing,
// before continuing would require contact between opposite walls.
function step(world: World, gas: PressureHull, mode: typeof cases[number] & { reserve?: number }, i: number,
  previousLoad: number, velocity: number[], reserve?: number, feed?: PressureFeed) {
  const p = world.positions();
  const air = airAt([centre(p, 3, 0), radiusM + centre(p, 3, 1), centre(p, 3, 2)],
    (_, __, h) => ({ x: mode.shear * Math.max(0, 1 - Math.abs(h - 8500) / 400), y: 0, z: 0 }));
  const edit = new CommandBatch();
  setPatchAir(edit, air);
  const requested = Math.min(1, 0.44 + i / 240) * (air.altitudeM > 6000 ? mode.power : 1);

  // A balanced relief valve bleeds gas as outside static pressure falls.
  // The fault opens a larger path to ambient. Neither path imposes pressure.
  const venting = mode.vent && air.altitudeM > 7100;
  const relief = Math.min(0.05, Math.max(0, (previousLoad - 46000) * 0.000005));
  const supply = reserve === undefined ? undefined : {
    targetPa: Math.min(120000, air.pressurePa + 44000),
    maxKg: Math.min(reserve, 2 * STEP_SECONDS),
  };
  const sealed = mode.reserve === 0;
  const wetFuelKg = supply ? world.tankFuel()[0] : undefined;
  const gasStep = gas.apply(air.pressurePa, sealed ? 0 : venting ? 0.25 : relief, supply);
  if (!gasStep) throw Error('Lost enclosure before the end of the launch trial');
  const command = feed ? feed.throttle(requested, gasStep) : requested;
  for (let j = 0; j < n; j++) edit.setThrottle(j, command);
  if (world.apply(edit).rejected) throw Error('Launch control rejected');
  world.step();
  const burns = world.engineBurns();
  const delivered = burns.reduce((sum, b) => sum + Math.hypot(...b.exhaust), 0) / ratedN;
  const points = world.positions();
  const { flags, ratio } = world.snapshot().beams;
  const { flow } = world.aero();
  const speed = Math.hypot(flow[6], flow[7], flow[8]);
  const density = air.densityKgM3;
  const q = 0.5 * density * speed ** 2 / 1000;
  const { nodeVessel } = world.vessels();
  if (nodeVessel.some(id => id !== nodeVessel[0])) throw Error('Cannot report whole-rocket G after a split');
  const v = world.vesselProps(nodeVessel[0]);
  // Specific acceleration of the vehicle, using gravity at the middle ring.
  const r = radiusM + air.altitudeM;
  const factor = gravityMS2 * (radiusM / r) ** 2 / r;
  const acceleration = v.momentum.map((m, d) => {
    const next = m / v.mass;
    const a = (next - velocity[d]) / STEP_SECONDS;
    velocity[d] = next;
    return a + factor * (centre(p, 3, d) + (d === 1 ? radiusM : 0));
  });
  const span = Math.hypot(...[0, 1, 2].map(k => centre(points, rings - 1, k) - centre(points, 0, k)));
  const frame: LaunchFrame = {
    points, flags: new Uint8Array(flags), altitude: air.altitudeM, q, speed, density,
    g: Math.hypot(...acceleration) / gravityMS2, wind: air.wind[0],
    inside: gasStep.insidePa / 1000, outside: air.pressurePa / 1000, gasKg: gas.kg,
    tankM3: gasStep.volumeM3, gasM3: gasStep.gasVolumeM3,
    reserveKg: (reserve ?? 0) - gasStep.addedKg, ventedKg: gasStep.outKg,
    fuelKg: wetFuelKg ?? world.tankFuel()[0], throttle: command, delivered, requested, tripped: feed?.tripped ?? false,
    burnKg: burns.reduce((sum, b) => sum + b.fuelKg, 0), compression: -Math.min(0, ...ratio),
    yielded: flags.filter(f => f & BEAM_YIELDED).length, broken: flags.filter(f => f & BEAM_BROKEN).length,
    venting, span,
  };
  return { frame, load: gasStep.loadPa };
}

function flight(name: string, frames: LaunchFrame[]) {
  const peak = frames.reduce((k, f, i) => f.q > frames[k].q ? i : k, 0);
  return { name, frames, peak, yieldAt: frames.findIndex(f => f.yielded), breakAt: frames.findIndex(f => f.broken) };
}
export type Flight = ReturnType<typeof flight>;

// Dry flights first differ after 27 seconds. Fuel flights diverge at ignition.
// Save once at the shared boundary. Playback speed never affects fixed steps.
export function* launches(core: Core, wet: boolean | 'feed' = false) {
  const craft = rocket();
  const batch = new CommandBatch();
  batch.setPlanet({ centre: [0, -radiusM, 0], radius: radiusM, g0: gravityMS2 });
  compileCraft(batch, craft, { hull: true, aero: 'world', requireConnectedAero: true });
  batch.addTank(fuel, fuel);
  batch.addTankNodes(0, Array.from({ length: 2 * n }, (_, j) => [j, 1 / (2 * n)] as const));
  for (let j = 0; j < n; j++) batch.addFeed(j, 160 / n, [0]);
  const world = new World(core);
  try {
    if (world.apply(batch).rejected) throw Error('Launch assembly rejected');
    world.trackEngines(true);
    const gas = wet ? new PressureHull(world, 0, 120000, { tank: 0, densityKgM3: liquidDensity })
      : new PressureHull(world, 0, 102000);
    const shared: LaunchFrame[] = [], flights: Flight[] = [];
    const v = [0, 0, 0];
    let load = 0;
    for (let i = 0; !wet && i < 27 / STEP_SECONDS; i++) {
      if (i % 60 === 0) yield { name: 'Liftoff', seconds: i * STEP_SECONDS };
      const result = step(world, gas, cases[0], i, load, v);
      shared.push(result.frame);
      load = result.load;
    }
    const bytes = world.save(), kg = gas.kg;
    const modes: (typeof cases[number] & { reserve?: number; limit?: boolean })[] =
      wet === 'feed' ? feedCases : wet ? fuelCases : cases;
    const end = wet === 'feed' ? feedDuration / STEP_SECONDS : steps;
    for (const mode of modes) {
      world.load(bytes);
      world.trackEngines(true);
      const feed = mode.limit ? new PressureFeed(inlet) : undefined;
      gas.restore(kg);
      const frames = shared.slice(), velocity = v.slice();
      let previous = load, reserve = mode.reserve;
      for (let i = shared.length; i < end; i++) {
        if (i % 60 === 0) yield { name: mode.name, seconds: i * STEP_SECONDS };
        const { frame, load } = step(world, gas, mode, i, previous, velocity, reserve, feed);
        if (wet) reserve = frame.reserveKg;
        frames.push(frame);
        previous = load;
        // A recording limit only. Never restrain the simulated nodes.
        if (frame.broken >= 12 || frame.span < 10.5) break;
      }
      flights.push(flight(mode.name, frames));
    }
    return { craft, flights };
  } finally {
    world.free();
  }
}
