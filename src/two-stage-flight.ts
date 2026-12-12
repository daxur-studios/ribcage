/**
 * Purpose: the two-stage flight (plan 021, phase 21.5). The two-stage rocket gets an engine on its
 * upper stage (an engine with a nozzle port, sitting on the decoupler) and its fuel, lifts off at
 * full throttle, and stages once the decoupler is `STAGE_ALTITUDE` above the ground: one Stage
 * press cuts the lower engine, fires the decoupler and lights the upper engine. The spent stage
 * coasts up, falls and hits the ground; the upper stage burns on to its own flameout.
 * Value: the milestone's flight, run headless by a test and by the craft page from the same code.
 */

import { CommandBatch } from './commands.ts';
import { EVENT_BREAK, EVENT_FLAMEOUT, EVENT_STAGED, NO_VESSEL, type Core } from './core.ts';
import { decoupler } from './parts/decoupler.ts';
import { engine } from './parts/engine.ts';
import { pod } from './parts/pod.ts';
import { tank } from './parts/tank.ts';
import { assemble, type Assembly, type Craft } from './parts/assemble.ts';
import type { CraftFeed, CraftStageAction, CraftTank } from './parts/craft-file.ts';
import { compileTwoStage, ownNodes, partThruster, Staging, stagingList, TWO_STAGE_IMPULSE } from './staging.ts';
import { compileTerrain, heightAt, landingField, type Terrain } from './terrain.ts';
import { World } from './world.ts';

/** The decoupler's height above the ground (its bottom ring's centre, metres) at which the flight stages. */
export const STAGE_ALTITUDE = 400;

/**
 * The flying two-stage rocket: the lower engine, its tank, the decoupler, then the upper stage's
 * engine (sitting on the decoupler by its nozzle ring), tank and pod.
 */
export function twoStageFlightAssembly(impulse = TWO_STAGE_IMPULSE): Assembly {
  const ring = { ringNodes: 8, material: 'aluminium' as const };
  return {
    root: 'engine',
    place: { x: 0, y: 0.6, z: 0, yaw: 0 },
    parts: [
      { id: 'engine', part: engine({ ringNodes: 8, topRadius: 1.25, nozzleRadius: 1.25, height: 1, material: 'steel', memberArea: 0.0006, mass: 800, maxThrust: 160000 }) },
      { id: 'tank0', part: tank({ ...ring, radius: 1.25, length: 2.5, rings: 4, wallArea: 0.0008, mass: 1000 }) },
      { id: 'decoupler', part: decoupler({ ...ring, radius: 1.25, height: 0.3, memberArea: 0.0006, mass: 150, impulse }) },
      { id: 'engine1', part: engine({ ringNodes: 8, topRadius: 1.25, nozzleRadius: 1.25, height: 0.8, material: 'steel', memberArea: 0.0003, mass: 400, maxThrust: 60000, nozzlePort: true }) },
      { id: 'tank1', part: tank({ ...ring, radius: 1.25, length: 2.5, rings: 4, wallArea: 0.0008, mass: 1000 }) },
      { id: 'pod', part: pod({ ...ring, bottomRadius: 1.25, topRadius: 0.75, height: 1.2, memberArea: 0.0006, mass: 1200 }) },
    ],
    joins: [
      { child: 'tank0', childPort: 'bottom', parent: 'engine', parentPort: 'top', clock: 0 },
      { child: 'decoupler', childPort: 'bottom', parent: 'tank0', parentPort: 'top', clock: 0 },
      { child: 'engine1', childPort: 'bottom', parent: 'decoupler', parentPort: 'top', clock: 0 },
      { child: 'tank1', childPort: 'bottom', parent: 'engine1', parentPort: 'top', clock: 0 },
      { child: 'pod', childPort: 'bottom', parent: 'tank1', parentPort: 'top', clock: 0 },
    ],
  };
}

/** The flight's tanks: 1500 kg of fuel in each stage's tank, full. */
export const FLIGHT_TANKS: readonly CraftTank[] = [
  { part: 'tank0', capacity: 1500, fuel: 1500 },
  { part: 'tank1', capacity: 1500, fuel: 1500 },
];

/** The flight's feeds: each engine draws from its own stage's tank. */
export const FLIGHT_FEEDS: readonly CraftFeed[] = [
  { engine: 'engine', flow: 100, tanks: ['tank0'] },
  { engine: 'engine1', flow: 40, tanks: ['tank1'] },
];

/** The flight's staging list: one stage that cuts the lower engine, fires the decoupler and lights the upper engine. */
export const FLIGHT_STAGING: readonly (readonly CraftStageAction[])[] = [
  [
    { engine: 'engine', throttle: 0 },
    { decouple: 'decoupler' },
    { engine: 'engine1', throttle: 1 },
  ],
];

export interface TwoStageFlight {
  craft: Craft;
  field: Terrain;
  /** The landing field, the fuelled craft, its tanks and feeds, sleeping on, and the lower engine at full throttle. */
  setup: CommandBatch;
  staging: Staging;
  /** The lower and upper engines' thruster indices. */
  engines: [number, number];
}

export function prepareTwoStageFlight(impulse = TWO_STAGE_IMPULSE): TwoStageFlight {
  const craft = assemble(twoStageFlightAssembly(impulse));
  const field = landingField();
  const setup = new CommandBatch();
  compileTerrain(setup, field);
  compileTwoStage(setup, craft, FLIGHT_TANKS, FLIGHT_FEEDS);
  const engines: [number, number] = [partThruster(craft, 'engine'), partThruster(craft, 'engine1')];
  setup.setThrottle(engines[0], 1);
  return { craft, field, setup, staging: new Staging(craft, stagingList(craft, FLIGHT_STAGING)), engines };
}

/** One sample a second (every 60 steps) of the flight. */
export interface FlightSample {
  step: number;
  /** The upper stage's pod centre height above the ground (metres). */
  upper: number;
  /** The lower stage's lowest node height (metres). */
  lower: number;
}

export interface FlightRun {
  /** The step of the Stage press, or -1. */
  staged: number;
  /** The decoupler's height when it staged. */
  stageAltitude: number;
  /** `EVENT_STAGED` steps (one expected). */
  stagedEvents: number[];
  /** Flameout steps of the lower and upper engines (-1 for none). */
  flameout: [number, number];
  /** The first step the spent stage touched the ground after staging, or -1. */
  impact: number;
  /** The spent stage's downward speed just before impact (m/s). */
  impactSpeed: number;
  /** The spent stage's highest point after staging. */
  lowerApex: number;
  /** Beams of the spent stage broken by the impact (the decoupler's own cut not counted). */
  lowerBreaks: number;
  /** The first step a beam of the spent stage broke, or -1. */
  firstLowerBreak: number;
  /** Beams of the upper stage broken at any time. */
  upperBreaks: number;
  /** Vessels at the end. */
  vessels: number;
  /** The upper stage's pod height at each second, and at its flameout. */
  samples: FlightSample[];
  /** The pod height at the upper engine's flameout. */
  burnoutAltitude: number;
  /** The upper engine's thrust line's angle from straight up at its flameout (radians). */
  burnoutTilt: number;
  hash: bigint;
  steps: number;
}

/** A spent-stage node this close to the ground (metres) counts as touching it (node radii are about 0.2 m). */
const TOUCH = 0.5;

/**
 * Runs the flight: lift-off at full throttle, the Stage press once the decoupler is
 * `STAGE_ALTITUDE` up, then on until the upper engine flames out and the spent stage has lain on
 * the ground `settle` steps (or `limit` steps in all). `progress` is called once a simulated second.
 */
export function runTwoStageFlight(core: Core, opts: { limit?: number; settle?: number; progress?: (seconds: number) => void } = {}): FlightRun {
  const limit = opts.limit ?? 60 * 90;
  const settle = opts.settle ?? 60;
  const f = prepareTwoStageFlight();
  const craft = f.craft;
  const world = new World(core);
  try {
    world.apply(f.setup);
    const d = craft.decouplers![0]!;
    const cut = new Set(craft.breakGroups![d.group]!.beams);
    const podNodes = ownNodes(craft, 'pod');
    // The craft's nodes below the cut (those of the engine, tank0 and the decoupler's bottom ring).
    const lowerSet = new Set<number>([...ownNodes(craft, 'engine'), ...ownNodes(craft, 'tank0'), ...d.bottom]);
    const lowerNodes = [...lowerSet];
    const ground = (x: number, z: number) => heightAt(f.field, x, z);
    const run: FlightRun = { staged: -1, stageAltitude: NaN, stagedEvents: [], flameout: [-1, -1], impact: -1, impactSpeed: 0, lowerApex: -Infinity, lowerBreaks: 0, firstLowerBreak: -1, upperBreaks: 0, vessels: 0, samples: [], burnoutAltitude: NaN, burnoutTilt: NaN, hash: 0n, steps: 0 };
    const podHeight = (pos: Float64Array) => {
      let y = 0;
      let g = 0;
      for (const n of podNodes) {
        y += pos[3 * n + 1]!;
        g += ground(pos[3 * n]!, pos[3 * n + 2]!);
      }
      return (y - g) / podNodes.length;
    };
    const lowest = (pos: Float64Array) => {
      let low = Infinity;
      for (const n of lowerNodes) low = Math.min(low, pos[3 * n + 1]! - ground(pos[3 * n]!, pos[3 * n + 2]!));
      return low;
    };
    let lowerVy = 0;
    let s = 0;
    for (; s < limit; s++) {
      let pos = world.positions();
      if (run.staged < 0) {
        let y = 0;
        for (const n of d.bottom) y += pos[3 * n + 1]!;
        y /= d.bottom.length;
        if (y >= STAGE_ALTITUDE) {
          const b = new CommandBatch();
          f.staging.stage(b, pos);
          world.apply(b);
          run.staged = s;
          run.stageAltitude = y;
        }
      }
      const before = run.staged >= 0 ? lowest(pos) : 0;
      world.step();
      for (const e of world.events()) {
        if (e.kind === EVENT_STAGED) run.stagedEvents.push(s);
        if (e.kind === EVENT_FLAMEOUT) {
          if (e.index === f.engines[0]) run.flameout[0] = s;
          if (e.index === f.engines[1]) run.flameout[1] = s;
        }
        if (e.kind === EVENT_BREAK && !cut.has(e.index)) {
          const beam = craft.beams[e.index];
          if (beam === undefined) continue;
          if (lowerSet.has(beam.a) && lowerSet.has(beam.b)) {
            run.lowerBreaks++;
            if (run.firstLowerBreak < 0) run.firstLowerBreak = s;
          } else run.upperBreaks++;
        }
      }
      pos = world.positions();
      if (run.staged >= 0) {
        const low = lowest(pos);
        run.lowerApex = Math.max(run.lowerApex, low);
        const vy = (low - before) * 60;
        if (run.impact < 0 && low <= TOUCH && s > run.staged + 60) {
          run.impact = s;
          run.impactSpeed = -lowerVy;
        }
        lowerVy = vy;
      }
      if (s % 60 === 59) {
        run.samples.push({ step: s, upper: podHeight(pos), lower: lowest(pos) });
        opts.progress?.((s + 1) / 60);
      }
      if (run.flameout[1] === s) {
        run.burnoutAltitude = podHeight(pos);
        const t = craft.thrusters[f.engines[1]]!;
        const dir = [0, 1, 2].map((k) => pos[3 * t.head + k]! - pos[3 * t.tail + k]!);
        run.burnoutTilt = Math.acos(dir[1]! / Math.hypot(dir[0]!, dir[1]!, dir[2]!));
      }
      if (run.flameout[1] >= 0 && run.impact >= 0 && s >= run.flameout[1] && s >= run.impact + settle) break;
    }
    run.steps = s + 1;
    const v = world.vessels();
    run.vessels = new Set([...v.nodeVessel].filter((x) => x !== NO_VESSEL)).size;
    run.hash = world.stateHash;
    return run;
  } finally {
    world.free();
  }
}
