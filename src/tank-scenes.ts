/**
 * Purpose: the scenes of plan 022, phase 22.3, exploding tanks, as command lists like
 * `blast-scenes.ts`:
 *  - "Rocket crash": full kerolox tanks thrown at flat ground, one per crash speed, far enough
 *    apart that no blast reaches the next. The fastest blasts, half its speed bursts, the slowest
 *    holds, and the ones between go either way by the core's spread, the same on every replay.
 *  - "Tank chain": three full tanks standing side by side; the first is set off and the others go
 *    up in its blast, each a step or more after the one that set it off.
 *  - "Plane crash": the test plane with a jet-fuel tank in its engine, dived into the ground. The
 *    engine hits first and its tank blasts.
 * Value: the headless test (`test/tank-scenes.test.ts`) and, later, the Explosions page (22.6)
 * build the very same worlds.
 *
 * The tank is the two-stage rocket's lower tank (`test/fixtures/two-stage.craft.json`): 2.5 m
 * across, 2.5 m long, aluminium, 1000 kg dry, holding 1500 kg of fuel shared by node mass. The
 * crash speeds and the plane's dive are **[assumption]**s of a test bed; the propellant figures
 * are `src/propellants.ts`'s.
 */

import { CommandBatch } from './commands.ts';
import { partMass, resolveBeam } from './parts/part.ts';
import { tank, type TankParams } from './parts/tank.ts';
import { DT, preparePlaneFlight, type PlaneFlight, type PlaneOptions } from './plane-flight.ts';
import { tagTank, type PropellantKind } from './propellants.ts';
import { ACTION_START_STEP } from './scenes3d.ts';
import { compileTerrain, flatTerrain, type Terrain } from './terrain.ts';

/** The two-stage rocket's lower tank. */
export const ROCKET_TANK: TankParams = { radius: 1.25, length: 2.5, ringNodes: 8, rings: 4, material: 'aluminium', wallArea: 0.0008, mass: 1000 };
/** Fuel in a full tank, kg (the rocket's). */
export const TANK_FUEL = 1500;
/** "Rocket crash": the crash speeds, m/s, one tank each; 40 is the speed that always blasts. */
export const CRASH_SPEEDS: readonly number[] = [5, 20, 25, 30, 35, 40];
/**
 * Space between crash tanks, metres. A full kerolox tank blasts with 300 kg of TNT, which ruptures
 * another tank out to about 70 m (`skin` 20 kg/m², `src/propellants.ts`), so they stand farther.
 */
export const CRASH_SPACING = 100;
/** Gap under a crash tank's lowest node sphere when it is thrown, metres. */
export const CRASH_HEIGHT = 0.3;
/** "Tank chain": the space between the tanks' axes, metres (a gap of 3.5 m between walls). */
export const CHAIN_SPACING = 6;
/** "Plane crash": the jet fuel in the engine's tank, kg, and the dive. */
export const PLANE_FUEL = 150;
export const PLANE_HEIGHT = 12;
export const PLANE_SINK = 45;

/** One tank in a scene: the world's tank index, its first node and node count, and where it stands. */
export interface SceneTank {
  tank: number;
  node0: number;
  nodeCount: number;
  x: number;
  /** The speed it is thrown at the ground, m/s (0 for one that stands). */
  speed: number;
}

export interface TankLayout {
  terrain: Terrain;
  tanks: SceneTank[];
  nodeCount: number;
}

/** The flat ground: two points a side, flat everywhere past them too. */
function ground(batch: CommandBatch, x1: number): Terrain {
  const terrain = flatTerrain(2, 2, -60, -60, Math.max(120, x1 + 60));
  compileTerrain(batch, terrain);
  return terrain;
}

/**
 * Appends one full tank standing upright with the underside of its lowest node sphere at height `y`
 * (the tank's nodes are spheres half a metre across), its axis through
 * `(x, z)`, holding `fuel` kg tagged as `kind`, its nodes from `node0` and tank `index`. The node
 * masses hold the fuel (dry plus share), so the core's mass check passes.
 */
function addFullTank(batch: CommandBatch, node0: number, index: number, x: number, y: number, fuel: number, kind: PropellantKind): number {
  const part = tank(ROCKET_TANK);
  const dry = partMass(part);
  let lowest = Infinity;
  for (const n of part.nodes) lowest = Math.min(lowest, n.y - n.radius);
  for (const n of part.nodes) batch.addNode(n.x + x, n.y - lowest + y, n.z, 1 / (n.mass * (1 + fuel / dry)), n.radius);
  for (const b of part.beams) {
    const r = resolveBeam(part, b);
    batch.addBeam(node0 + b.a, node0 + b.b, { rest: r.rest, compliance: r.compliance, damping: r.damping, yieldStrain: r.yieldStrain, breakStrain: r.breakStrain });
  }
  batch.addTank(fuel, fuel);
  batch.addTankNodes(index, part.nodes.map((n, i) => [node0 + i, n.mass / dry] as const));
  tagTank(batch, index, kind);
  return part.nodes.length;
}

/**
 * "Rocket crash": a full kerolox tank per speed in `speeds`, `CRASH_SPACING` apart along +x,
 * each thrown at the ground at its speed in the first step (a force of its mass times the speed
 * over one step, so the tank leaves at that speed whatever its lattice; a uniform push loads no
 * beam). It meets the ground a step or two later.
 */
export function buildRocketCrash(batch: CommandBatch, speeds: readonly number[] = CRASH_SPEEDS): TankLayout {
  const terrain = ground(batch, CRASH_SPACING * speeds.length);
  const tanks: SceneTank[] = [];
  let node0 = 0;
  speeds.forEach((speed, k) => {
    const x = CRASH_SPACING * k;
    const count = addFullTank(batch, node0, k, x, CRASH_HEIGHT, TANK_FUEL, 'kerolox');
    tanks.push({ tank: k, node0, nodeCount: count, x, speed });
    node0 += count;
  });
  const part = tank(ROCKET_TANK);
  const dry = partMass(part);
  for (const t of tanks) {
    part.nodes.forEach((n, i) => batch.addForce(t.node0 + i, 0, (-n.mass * (1 + TANK_FUEL / dry) * t.speed) / DT, 0));
  }
  return { terrain, tanks, nodeCount: node0 };
}

/** "Tank chain": three full kerolox tanks standing in a row along +x, `CHAIN_SPACING` apart. */
export function buildTankChain(batch: CommandBatch, count = 3): TankLayout {
  const terrain = ground(batch, CHAIN_SPACING * count);
  const tanks: SceneTank[] = [];
  let node0 = 0;
  for (let k = 0; k < count; k++) {
    const x = CHAIN_SPACING * k;
    const n = addFullTank(batch, node0, k, x, 0.01, TANK_FUEL, 'kerolox');
    tanks.push({ tank: k, node0, nodeCount: n, x, speed: 0 });
    node0 += n;
  }
  return { terrain, tanks, nodeCount: node0 };
}

/** "Tank chain"'s action: the first tank is set off fully mixed once the row has stood (`ACTION_START_STEP`). */
export function chainAction(batch: CommandBatch, step: number): void {
  if (step === ACTION_START_STEP) batch.explode(0, 1);
}

export interface PlaneCrash {
  flight: PlaneFlight;
  terrain: Terrain;
  /** The world's index of the engine's tank (0). */
  tank: number;
  /** The engine's own nodes. */
  engineNodes: number[];
}

/**
 * "Plane crash": the ground, then the plane at `PLANE_HEIGHT` and cruise speed (`preparePlaneFlight`)
 * with a `PLANE_FUEL` kg jet-fuel tank on its engine's own nodes, shared by node mass, and pushed
 * down at `PLANE_SINK` m/s in the first step as well. It flies its trim, so its tail, where the
 * engine is, is lowest, and the engine hits the ground first.
 */
export function buildPlaneCrash(craftText: string, options: PlaneOptions = {}): { batches: CommandBatch[]; crash: PlaneCrash } {
  const pre = new CommandBatch();
  const flight = preparePlaneFlight(craftText, { height: PLANE_HEIGHT, ...options });
  const terrain = ground(pre, 200);
  const entry = flight.craft.tree.find((t) => t.id === 'engine');
  if (!entry) throw new Error('the plane has no engine part');
  const engineNodes = [...new Set(entry.nodeOf)].sort((a, b) => a - b);
  let mass = 0;
  for (const n of engineNodes) mass += flight.craft.nodes[n]!.mass;
  const extra = new CommandBatch();
  extra.addTank(PLANE_FUEL, PLANE_FUEL);
  extra.addTankNodes(0, engineNodes.map((n) => [n, flight.craft.nodes[n]!.mass / mass] as const));
  tagTank(extra, 0, 'jet');
  for (const [i, n] of flight.craft.nodes.entries()) extra.addForce(i, 0, (-n.mass * PLANE_SINK) / DT, 0);
  return { batches: [pre, flight.setup, extra], crash: { flight, terrain, tank: 0, engineNodes } };
}
