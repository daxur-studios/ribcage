/**
 * Purpose: staging (plan 021, phase 21.3): an ordered list of action sets, each fired by one Stage
 * press, and the two-stage rocket that splits on it. A set can fire decouplers (by part id) and
 * light thrusters. Firing a decoupler sends `CMD_FIRE_DECOUPLER` for its break group, pushing along
 * the line from its bottom ring's centre to its top ring's centre as they stand at that moment.
 * Value: a game's Stage button. The host keeps the list; the craft file carries it (version 3,
 * phase 21.4), with the tanks and feeds that `compileFuel` turns into commands.
 */

import { CommandBatch } from './commands.ts';
import { decoupler } from './parts/decoupler.ts';
import { engine } from './parts/engine.ts';
import { pod } from './parts/pod.ts';
import { tank } from './parts/tank.ts';
import { assemble, compileCraft, decouplerGroup, type Assembly, type Craft } from './parts/assemble.ts';
import type { CraftFeed, CraftStageAction, CraftTank } from './parts/craft-file.ts';
import { compileTerrain, landingField, type Terrain } from './terrain.ts';

/** One action of a stage: fire a decoupler part, or set a thruster's throttle. */
export type StageAction = { decouple: string } | { throttle: number; thruster: number };

/** The staging list: stage 0 first, each an action set fired together. */
export type StagingList = readonly (readonly StageAction[])[];

/**
 * Walks a staging list. `stage` appends the next set's commands to `batch` and returns its number,
 * or -1 once the list is spent. Positions are the world's current ones (`World.positions()`).
 */
export class Staging {
  readonly list: StagingList;
  readonly craft: Craft;
  /** Break groups in the world before this craft's (the core numbers groups world-wide). */
  readonly firstGroup: number;
  #next = 0;

  constructor(craft: Craft, list: StagingList, firstGroup = 0) {
    for (const set of list) {
      for (const a of set) {
        if ('decouple' in a && !(craft.decouplers ?? []).some((d) => d.part === a.decouple)) throw new Error(`the staging list names ${a.decouple}, which is not a decoupler of the craft`);
      }
    }
    this.list = list;
    this.craft = craft;
    this.firstGroup = firstGroup;
  }

  /** The next stage's number (the list's length once spent). */
  get next(): number {
    return this.#next;
  }

  stage(batch: CommandBatch, positions: Float64Array): number {
    if (this.#next >= this.list.length) return -1;
    const k = this.#next++;
    for (const a of this.list[k]!) {
      if ('decouple' in a) {
        const d = this.craft.decouplers!.find((x) => x.part === a.decouple)!;
        const dir = pushDirection(positions, d.bottom, d.top);
        batch.fireDecoupler(decouplerGroup(this.craft, d.group, this.firstGroup), d.impulse, dir[0], dir[1], dir[2]);
      } else {
        batch.setThrottle(a.thruster, a.throttle);
      }
    }
    return k;
  }
}

/** The line from the centre of `bottom` to the centre of `top`, as they stand (not normalised). */
export function pushDirection(positions: Float64Array, bottom: readonly number[], top: readonly number[]): [number, number, number] {
  const centre = (ring: readonly number[]): [number, number, number] => {
    const c: [number, number, number] = [0, 0, 0];
    for (const n of ring) for (let i = 0; i < 3; i++) c[i]! += positions[3 * n + i]!;
    return [c[0] / ring.length, c[1] / ring.length, c[2] / ring.length];
  };
  const a = centre(bottom);
  const b = centre(top);
  return [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
}

/**
 * The craft nodes a part made: those of its nodes no earlier part in the tree has (a merged ring
 * belongs to the part it merged into). In the part's own node order.
 */
export function ownNodes(craft: Craft, part: string): number[] {
  const k = craft.tree.findIndex((t) => t.id === part);
  if (k < 0) throw new Error(`the craft has no part ${part}`);
  const earlier = new Set<number>();
  for (let i = 0; i < k; i++) for (const n of craft.tree[i]!.nodeOf) earlier.add(n);
  const out: number[] = [];
  for (const n of craft.tree[k]!.nodeOf) if (!earlier.has(n) && !out.includes(n)) out.push(n);
  return out;
}

/**
 * The craft as it stands fuelled: a part's mass in a craft file is its dry mass, and the core
 * counts a tank's fuel in its nodes' masses, so each tank's fuel is added to its part's own nodes,
 * shared by node mass. Compile this craft, then `compileFuel` with the dry one.
 */
export function fuelled(craft: Craft, tanks: readonly CraftTank[]): Craft {
  if (tanks.length === 0) return craft;
  const nodes = craft.nodes.map((n) => ({ ...n }));
  for (const t of tanks) {
    const own = ownNodes(craft, t.part);
    let mass = 0;
    for (const n of own) mass += craft.nodes[n]!.mass;
    for (const n of own) nodes[n]!.mass = craft.nodes[n]!.mass + (craft.nodes[n]!.mass / mass) * t.fuel;
  }
  return { ...craft, nodes };
}

/** The index in `craft.thrusters` of an engine part's one thruster. */
export function partThruster(craft: Craft, part: string): number {
  const own = new Set(ownNodes(craft, part));
  const found = craft.thrusters.flatMap((t, i) => (own.has(t.tail) ? [i] : []));
  if (found.length !== 1) throw new Error(`part ${part} has ${found.length} thrusters, not one`);
  return found[0]!;
}

/** Where a craft's tanks and thrusters start among the world's (the core numbers them world-wide). */
export interface FuelBase {
  tank: number;
  thruster: number;
}

/**
 * Appends a craft's tanks and feeds (plan 021, phase 21.4): each tank holds its part's own nodes,
 * its fuel shared by node mass, and each feed draws for its engine's thruster from its tanks in
 * order. `craft` is the dry craft; send this after compiling `fuelled(craft, tanks)`, so the node
 * masses already hold the fuel. Returns the tanks' world indices in
 * the order given.
 */
export function compileFuel(batch: CommandBatch, craft: Craft, tanks: readonly CraftTank[], feeds: readonly CraftFeed[] = [], base: FuelBase = { tank: 0, thruster: 0 }): number[] {
  const index = new Map<string, number>();
  for (const t of tanks) {
    const nodes = ownNodes(craft, t.part);
    let mass = 0;
    for (const n of nodes) mass += craft.nodes[n]!.mass;
    const k = base.tank + index.size;
    batch.addTank(t.capacity, t.fuel);
    batch.addTankNodes(k, nodes.map((n) => [n, craft.nodes[n]!.mass / mass] as const));
    index.set(t.part, k);
  }
  for (const f of feeds) {
    const from = f.tanks.map((p) => {
      const k = index.get(p);
      if (k === undefined) throw new Error(`the feed for ${f.engine} names ${p}, which has no tank`);
      return k;
    });
    batch.addFeed(base.thruster + partThruster(craft, f.engine), f.flow, from);
  }
  return [...index.values()];
}

/** A file's staging list as one `Staging` walks: engine parts become their thrusters' world indices. */
export function stagingList(craft: Craft, staging: readonly (readonly CraftStageAction[])[], firstThruster = 0): StagingList {
  return staging.map((set) => set.map((a): StageAction => ('decouple' in a ? { decouple: a.decouple } : { throttle: a.throttle, thruster: firstThruster + partThruster(craft, a.engine) })));
}

/** The two-stage rocket's decoupler push, newton-seconds each side. */
export const TWO_STAGE_IMPULSE = 1500;

/**
 * The two-stage rocket, built in code (the file carries decouplers from 21.4): an engine, a tank,
 * the decoupler, then the upper stage's tank and pod: 4150 kg, the upper stage about 2.3 t. The
 * upper stage has no engine yet: the engine generator has only a top ring (21.5 adds one).
 */
export function twoStageAssembly(impulse = TWO_STAGE_IMPULSE): Assembly {
  const ring = { ringNodes: 8, material: 'aluminium' as const };
  return {
    root: 'engine',
    place: { x: 0, y: 0.6, z: 0, yaw: 0 },
    parts: [
      { id: 'engine', part: engine({ ringNodes: 8, topRadius: 1.25, nozzleRadius: 1.25, height: 1, material: 'steel', memberArea: 0.0006, mass: 800, maxThrust: 160000 }) },
      { id: 'tank0', part: tank({ ...ring, radius: 1.25, length: 2.5, rings: 4, wallArea: 0.0008, mass: 1000 }) },
      { id: 'decoupler', part: decoupler({ ...ring, radius: 1.25, height: 0.3, memberArea: 0.0006, mass: 150, impulse }) },
      { id: 'tank1', part: tank({ ...ring, radius: 1.25, length: 2.5, rings: 4, wallArea: 0.0008, mass: 1000 }) },
      { id: 'pod', part: pod({ ...ring, bottomRadius: 1.25, topRadius: 0.75, height: 1.2, memberArea: 0.0006, mass: 1200 }) },
    ],
    joins: [
      { child: 'tank0', childPort: 'bottom', parent: 'engine', parentPort: 'top', clock: 0 },
      { child: 'decoupler', childPort: 'bottom', parent: 'tank0', parentPort: 'top', clock: 0 },
      { child: 'tank1', childPort: 'bottom', parent: 'decoupler', parentPort: 'top', clock: 0 },
      { child: 'pod', childPort: 'bottom', parent: 'tank1', parentPort: 'top', clock: 0 },
    ],
  };
}

/** The two-stage rocket's staging list: one stage, the decoupler. */
export const TWO_STAGE_LIST: StagingList = [[{ decouple: 'decoupler' }]];

/** The two-stage rocket's tanks: 1500 kg of fuel in each tank part, full. */
export const TWO_STAGE_TANKS: readonly CraftTank[] = [
  { part: 'tank0', capacity: 1500, fuel: 1500 },
  { part: 'tank1', capacity: 1500, fuel: 1500 },
];

/** The two-stage rocket's feeds: the engine draws 50 kg/s at full throttle from the lower tank. */
export const TWO_STAGE_FEEDS: readonly CraftFeed[] = [{ engine: 'engine', flow: 50, tanks: ['tank0'] }];

export interface TwoStage {
  craft: Craft;
  field: Terrain;
  /** The landing field, then the craft (rigid engine and pod, sleeping on). */
  setup: CommandBatch;
  staging: Staging;
}

/** The two-stage rocket's setup after the terrain: the craft, its tanks and feeds (none when empty), sleeping on. */
export function compileTwoStage(batch: CommandBatch, craft: Craft, tanks: readonly CraftTank[] = TWO_STAGE_TANKS, feeds: readonly CraftFeed[] = TWO_STAGE_FEEDS): void {
  compileCraft(batch, fuelled(craft, tanks), { segments: true, rigid: true, aero: true, hull: false, wheelContact: false });
  compileFuel(batch, craft, tanks, feeds);
  batch.setSleeping(true);
}

/**
 * The two-stage rocket standing on the landing field, with its staging list. Dry unless `fuel`
 * (the 21.3 pad test weighs it dry; the craft file and the flight carry the fuel).
 */
export function prepareTwoStage(impulse = TWO_STAGE_IMPULSE, list: StagingList = TWO_STAGE_LIST, fuel = false): TwoStage {
  const craft = assemble(twoStageAssembly(impulse));
  const field = landingField();
  const setup = new CommandBatch();
  compileTerrain(setup, field);
  compileTwoStage(setup, craft, fuel ? TWO_STAGE_TANKS : [], fuel ? TWO_STAGE_FEEDS : []);
  return { craft, field, setup, staging: new Staging(craft, list) };
}
