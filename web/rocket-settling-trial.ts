// Plan 043. Axial pickup experiment in vacuum. No tilt, rotation or lateral flow.
import { CommandBatch, Core, PressureFeed, PressureHull, STEP_SECONDS as dt,
  World, assemble, compileCraft } from '../src/index.ts';
import { cylindricalHull } from '../src/parts/cylindrical-hull.ts';
import { inlet } from './max-q-trial.ts';

export const length = 4, pickup = .055, seconds = 10, pulseAt = 5.5, restartAt = 8, retryAt = 9;
export const pulses = [0, .9, 2.3] as const;
const n = 12, density = 800, auxKg = 12, dryKg = 1100;
const mainN = 18000, auxN = 2400;

// A plug of liquid in a constant-area cylinder. Track its trailing face from
// the engine end. Free drift preserves velocity. End impacts are inelastic.
// Native fuel mass stays distributed over the hull, with no slosh reaction.
export function drift(gap: number, speed: number, acceleration: number, room: number) {
  const next = gap + dt * (speed - .5 * acceleration * dt);
  const rate = speed - acceleration * dt;
  if (next <= 0) return { gap: 0, speed: Math.max(0, rate) };
  if (next >= room) return { gap: room, speed: Math.min(0, rate) };
  return { gap: next, speed: rate };
}

function stage(world: World, fraction: number) {
  const part = cylindricalHull({ radius: .55, length, rings: 3, ringNodes: n,
    wallArea: .00045, mass: dryKg }, 'frames');
  const capacity = density * part.compartments[0].volume;
  const fuel = capacity * fraction;
  const ends = Array.from({ length: 2 * n }, (_, j) => j < n ? j : j + n);
  for (const j of ends) part.nodes[j].mass += fuel / ends.length;
  for (let j = 0; j < n; j++) part.nodes[n + j].mass += auxKg / n;
  const b = new CommandBatch();
  b.setPlanet({ centre: [0, 0, 0], radius: 1, g0: 0 });
  b.setAir(0, 0, [0, 0, 0], 340);
  compileCraft(b, assemble({ root: 'tank', parts: [{ id: 'tank', part }], joins: [],
    place: { x: 0, y: 100, z: 0, yaw: 0 } }), { hull: true });
  b.addTank(capacity, fuel);
  b.addTankNodes(0, ends.map(i => [i, 1 / ends.length]));
  b.addTank(auxKg, auxKg);
  b.addTankNodes(1, Array.from({ length: n }, (_, j) => [n + j, 1 / n] as const));
  // Opposed pairs give centreline thrust. Auxiliary jets share their own supply.
  for (const [tail, thrust] of [[0, mainN], [0, auxN], [2 * n, auxN]]) {
    for (const j of [0, n / 2]) b.addThruster(tail + j, n + j, thrust / 2);
  }
  for (let j = 0; j < 6; j++) b.addFeed(j, j < 2 ? 3 : 1, [j < 2 ? 0 : 1]);
  if (world.apply(b).rejected) throw Error('Stage assembly rejected');
  world.trackEngines(true);
  return { capacity, fuel };
}

export function settling(core: Core, pulse: number, reverse = true, retry = false) {
  const world = new World(core);
  try {
    const { capacity, fuel } = stage(world, .35);
    const gas = new PressureHull(world, 0, 120000, { tank: 0, densityKgM3: density });
    const feed = new PressureFeed(inlet);
    let motion = { gap: 0, speed: 0 }, velocity = 0;
    const frames = [];
    for (let i = 0; i < seconds / dt; i++) {
      const t = i * dt;
      const pressure = gas.apply(0);
      if (!pressure) throw Error('Lost tank enclosure');
      const depth = length * world.tankFuel()[0] / capacity;
      const wet = motion.gap <= pickup && motion.gap + depth > pickup;
      // Failed ignition stays latched even when fuel eventually arrives.
      const attempt = i === restartAt / dt || (retry && i === retryAt / dt && feed.tripped);
      if (attempt) feed.restart();
      const command = feed.throttle(t < 1 || t >= restartAt ? 1 : 0, wet ? pressure : null);
      const b = new CommandBatch();
      for (const j of [0, 1]) {
        b.setThrottle(j, command);
        b.setThrottle(j + 2, t >= pulseAt && t < pulseAt + pulse ? 1 : 0);
        b.setThrottle(j + 4, reverse && t >= 2 && t < 2.8 ? 1 : 0);
      }
      if (world.apply(b).rejected) throw Error('Thruster command rejected');
      world.step();
      const burns = world.engineBurns();
      const pair = (j: number) => Math.hypot(...burns[j].exhaust) + Math.hypot(...burns[j + 1].exhaust);
      const { mass, momentum } = world.vesselProps(0);
      // Fixed +Y stage in zero gravity. Use measured vehicle acceleration,
      // including partial or failed burns, never the requested throttle.
      const next = momentum[1] / mass;
      const acceleration = (next - velocity) / dt;
      velocity = next;
      const [fuelKg, jetsKg] = world.tankFuel();
      frames.push({ t, ...motion, depth, wet, attempt, tripped: feed.tripped, pa: pressure.insidePa,
        main: pair(0), jets: pair(2) - pair(4), acceleration, velocity, mass, fuelKg, jetsKg });
      motion = drift(motion.gap, motion.speed, acceleration, length * (1 - fuelKg / capacity));
    }
    return { frames, hash: world.stateHash, fuel, capacity };
  } finally {
    world.free();
  }
}
export type SettlingFrame = ReturnType<typeof settling>['frames'][number];
