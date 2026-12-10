/**
 * Purpose: the craft page's Rockets group (plan 021, phase 21.7): "Burn to empty", "Tall rocket
 * burn", "Two-stage rocket" (staged by a Stage button) and "Two-stage flight", each with a fuel
 * gauge per tank.
 * Value: the scenes are the milestone's own runs, built by the same helpers, so the page shows what
 * the tests check: "Tall rocket burn", the pad rocket staged at step 120 and the flight end on the
 * 21.6 hashes, and `test/rocket-page.test.ts` runs every scene here in Node through the page's loop.
 *
 * A scene that reads positions to stage (the Stage button, the flight's altitude trigger) binds the
 * page's world view, so the page sends it one step at a time and each step reads what the one
 * before it left, as the headless runs do.
 */

import { CommandBatch } from './commands.ts';
import type { Scenario } from './craft-page.ts';
import type { Flight } from './flight.ts';
import type { Mech } from './mech-scenes.ts';
import type { Craft } from './parts/assemble.ts';
import { assemble } from './parts/assemble.ts';
import type { CraftTank, LoadedCraft } from './parts/craft-file.ts';
import { compileTwoStage, ownNodes, partThruster, prepareTwoStage, Staging, TWO_STAGE_IMPULSE, TWO_STAGE_LIST, twoStageAssembly } from './staging.ts';
import { BURN_SECONDS, FUEL_FRACTION, fuelTallRocket, PAD_STEPS, prepareTallRocket } from './tall-rocket.ts';
import { compileTerrain, landingField, type Terrain } from './terrain.ts';
import { prepareTwoStageFlight, STAGE_ALTITUDE } from './two-stage-flight.ts';
import type { WorldReads } from './world-view.ts';

export type RocketKind = 'burnempty' | 'rocketburn' | 'twostage' | 'stageflight';
export const ROCKET_KINDS: readonly RocketKind[] = ['burnempty', 'rocketburn', 'twostage', 'stageflight'];

export function isRocketKind(value: string): value is RocketKind {
  return (ROCKET_KINDS as readonly string[]).includes(value);
}

/** One tank as the gauges show it, in the world's tank order. */
export interface Gauge {
  name: string;
  /** Fuel when full, kg. */
  capacity: number;
  /** The tank part's dry mass, kg (its fuel rides on top of it). */
  dry: number;
}

/** The page's fuel gauges: one per tank. */
export interface FuelGauges {
  tanks: readonly Gauge[];
}

/** "Burn to empty": the fuel in the pad rocket's lower tank, which its clamped engine burns at 50 kg/s (12 s). */
export const BURN_EMPTY_TANKS: readonly CraftTank[] = [{ part: 'tank0', capacity: 1500, fuel: 600 }];
/** Steps of "Burn to empty" the test and the tape run: the 12 s burn and 3 s after it. */
export const BURN_EMPTY_STEPS = 900;
/** Steps the 21.6 tapes ran: the tall rocket to its flameout, the pad rocket staged at step 120, the flight to its end. */
export const ROCKET_BURN_STEPS = 720;
export const TWO_STAGE_STEPS = 240;
export const TWO_STAGE_PRESS = 120;
export const STAGE_FLIGHT_STEPS = 2749;

/** A built craft as the page reads it (the page reads only `craft` off the load). */
function flightOf(craft: Craft, field: Terrain, setup: CommandBatch): Flight {
  return { loaded: { craft } as unknown as LoadedCraft, field, setup, thrusterCount: craft.thrusters.length, segmentOf: [] };
}

/** The dry mass of each tank part named. */
function gauges(craft: Craft, tanks: readonly CraftTank[]): FuelGauges {
  return {
    tanks: tanks.map((t) => ({ name: t.part, capacity: t.capacity, dry: ownNodes(craft, t.part).reduce((a, n) => a + craft.nodes[n]!.mass, 0) })),
  };
}

/** The engine's nozzle ring (its lowest ring, the thruster's own nodes left out), to pin it. */
export function nozzleRing(craft: Craft, part: string): number[] {
  const own = ownNodes(craft, part);
  let low = Infinity;
  for (const n of own) low = Math.min(low, craft.nodes[n]!.y);
  return own.filter((n) => Math.abs(craft.nodes[n]!.y - low) < 1e-3 && !craft.thrusters.some((t) => t.tail === n || t.head === n));
}

/**
 * "Burn to empty": the two-stage rocket on the pad, its engine's nozzle ring pinned, its lower
 * tank part holding 600 kg of fuel, the engine at full throttle until the tank runs dry and it
 * flames out. The tank part ends at its dry mass; the clamp holds the rocket on the pad.
 */
function burnEmpty(): Scenario {
  const craft = assemble(twoStageAssembly(TWO_STAGE_IMPULSE));
  const field = landingField();
  const setup = new CommandBatch();
  compileTerrain(setup, field);
  compileTwoStage(setup, craft, BURN_EMPTY_TANKS);
  for (const n of nozzleRing(craft, 'engine')) setup.setInvMass(n, 0);
  setup.setThrottle(partThruster(craft, 'engine'), 1);
  return { kind: 'burnempty', flight: flightOf(craft, field, setup), script: null, steps: null, fuel: gauges(craft, BURN_EMPTY_TANKS), view: [14, 4, 14] };
}

/**
 * "Tall rocket burn": `runRocketBurn`'s scene, step for step: the tall rocket with its five tanks
 * fuelled for a 12 s burn, full throttle from the start, the clamp let go at step 120. Air off, as
 * the check runs it. After the flameout it coasts up, falls and hits the ground.
 */
function rocketBurn(rocketText: string): Scenario {
  const rocket = prepareTallRocket(rocketText, { aero: false });
  const craft = rocket.flight.loaded.craft;
  const fuel = fuelTallRocket(rocket.flight.setup, rocket, BURN_SECONDS);
  rocket.flight.setup.setThrottle(0, 1);
  const tanks: Gauge[] = fuel.tanks.map((_, i) => {
    const nodes = fuel.nodes[i]!;
    const mass = nodes.reduce((a, n) => a + craft.nodes[n]!.mass, 0);
    // fuelTallRocket fills each tank to FUEL_FRACTION of its nodes' mass, which stay the dry mass.
    return { name: craft.tree.filter((t) => t.id.startsWith('tank'))[i]!.id, capacity: FUEL_FRACTION * mass, dry: mass };
  });
  return {
    kind: 'rocketburn',
    flight: rocket.flight,
    script: (batch, step) => {
      if (step === PAD_STEPS) for (const n of rocket.clamp) batch.setInvMass(n, 1 / craft.nodes[n]!.mass);
    },
    steps: null,
    fuel: { tanks },
    view: [30, 8, 30],
  };
}

/** The Stage button: fires the next set of the staging list with the positions the world stands at. */
function stageMech(staging: Staging, world: () => WorldReads | null): Mech {
  return {
    controls: [{ id: 'stage', label: 'Stage', title: 'Fire the next stage of the staging list: the decoupler splits the rocket in two' }],
    press(batch, id) {
      const w = world();
      if (id === 'stage' && w) staging.stage(batch, w.positions());
    },
  };
}

/** "Two-stage rocket": the fuelled two-stage rocket on the pad, engine off; Stage fires the decoupler. */
function twoStage(): Scenario {
  const r = prepareTwoStage(TWO_STAGE_IMPULSE, TWO_STAGE_LIST, true);
  let world: WorldReads | null = null;
  return {
    kind: 'twostage',
    flight: flightOf(r.craft, r.field, r.setup),
    script: null,
    steps: null,
    bind: (w) => {
      world = w;
    },
    mech: stageMech(r.staging, () => world),
    keys: { g: () => 'stage' },
    fuel: gauges(r.craft, [
      { part: 'tank0', capacity: 1500, fuel: 1500 },
      { part: 'tank1', capacity: 1500, fuel: 1500 },
    ]),
    view: [14, 4, 14],
  };
}

/**
 * "Two-stage flight": `runTwoStageFlight`'s scene, step for step: lift-off at full throttle, and
 * the Stage press once the decoupler's bottom ring is `STAGE_ALTITUDE` up (cut the lower engine,
 * fire the decoupler, light the upper engine). The spent stage falls and breaks on the ground.
 */
function stageFlight(): Scenario {
  const f = prepareTwoStageFlight();
  const d = f.craft.decouplers![0]!;
  let world: WorldReads | null = null;
  let staged = false;
  return {
    kind: 'stageflight',
    flight: flightOf(f.craft, f.field, f.setup),
    script: (batch) => {
      if (staged || !world) return;
      const pos = world.positions();
      let y = 0;
      for (const n of d.bottom) y += pos[3 * n + 1]!;
      if (y / d.bottom.length >= STAGE_ALTITUDE) {
        f.staging.stage(batch, pos);
        staged = true;
      }
    },
    steps: null,
    bind: (w) => {
      world = w;
    },
    fuel: gauges(f.craft, [
      { part: 'tank0', capacity: 1500, fuel: 1500 },
      { part: 'tank1', capacity: 1500, fuel: 1500 },
    ]),
    view: [20, 6, 20],
    follow: ownNodes(f.craft, 'pod')[0]!,
  };
}

/** The Rockets group's scene of `kind`. `rocketText` is the tall rocket's craft file. */
export function rocketScenario(kind: RocketKind, rocketText: string): Scenario {
  // A rocket settling on its pad is not a landing: no slow motion near the ground.
  const s = kind === 'burnempty' ? burnEmpty() : kind === 'rocketburn' ? rocketBurn(rocketText) : kind === 'twostage' ? twoStage() : stageFlight();
  return { ...s, slowMo: false };
}

/** A gauge's line: the bar, the fuel and the tank part's mass now (dry plus fuel). */
export function gaugeText(g: Gauge, fuel: number): string {
  const f = Math.max(0, Math.min(1, fuel / g.capacity));
  const tenth = Math.round(f * 10);
  return `${g.name} ${'█'.repeat(tenth)}${'░'.repeat(10 - tenth)} ${fuel.toFixed(0)} of ${g.capacity.toFixed(0)} kg fuel · mass ${(g.dry + fuel).toFixed(0)} kg`;
}
