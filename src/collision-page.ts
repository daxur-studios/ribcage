/**
 * Purpose: the craft page's collision scenes (plan 008, phase 8.12) as plain numbers and command
 * bytes: the hopper dropped onto the parked rover, two rovers head-on, two tanks docked, and a tank
 * stack that takes more tanks dropped over a chosen spot; and the lines the page draws for the
 * step's craft pairs.
 * Value: they are built in Node from the same builders `src/collision-scenes.ts` records, so a page
 * run and a headless run send the same lists and end on the same hash, and the contact points the
 * page draws are tested against the core's own read (`World.craftPairs`).
 *
 * Nothing here touches the core's step: a scene is bytes in (a setup and a per-step list), and the
 * lines are made from a read-only copy of the pairs.
 */

import { COMMAND_BYTES, CommandBatch } from './commands.ts';
import type { CraftPairView } from './core.ts';
import { at, compiled, contactBytes, counts, flagsAll, append, headOnLaunched, HEAD_ON_STEPS, HOPPER_STEPS, hopperOnRover, joinBytes, rockBytes, type Counts, type Scene } from './collision-scenes.ts';
import type { Craft } from './parts/assemble.ts';
import type { LoadedCraft } from './parts/craft-file.ts';
import type { Flight } from './flight.ts';
import type { Scenario } from './craft-page.ts';
import { onePartCraft, TANK } from './dock-scenes.ts';
import { flatTerrain } from './terrain.ts';

type V = [number, number, number];

/** The collision scenes the page starts, by `?scene=` name. */
export type CollideKind = 'collide' | 'headon' | 'dock' | 'stack';
export const COLLIDE_KINDS: readonly CollideKind[] = ['collide', 'headon', 'dock', 'stack'];

/** What a collision scenario adds to the page's scenario: the commands a closed script cannot make, and the tank drop. */
export interface CollideExtras {
  /** The scene's own list for step `step`, if any (bytes, because they come from the recorded scenes). */
  stepBytes(step: number): Uint8Array | undefined;
  /** The commands that spawn one tank with its lowest point at `bottom`, over `(x, z)`. Each call renumbers after what the scene holds, so call it once per list sent. */
  dropTank(x: number, bottom: number, z: number): Uint8Array;
  /** The steps the scene runs by default (the recorded scene's length). */
  steps: number;
}

/** The step the stack scene drops its scripted tank on, and the height of its tank's lowest point. */
export const STACK_DROP_STEP = 10;
/** A tank's height from its lowest to its highest node, m. */
export const TANK_HEIGHT = TANK.length;
/** Gap between a stack's top and the tank dropped over it, m. */
export const DROP_GAP = 1.5;
/** The step the dock scene's rings are joined on. */
export const DOCK_STEP = 3;
export const DOCK_STEPS = 240;
export const STACK_STEPS = 300;
/** How many steps each collision scene runs when started from its button, or -1 for no stop (the stack keeps taking tanks). */
export const COLLIDE_RUN: Record<CollideKind, number> = { collide: HOPPER_STEPS, headon: HEAD_ON_STEPS, dock: DOCK_STEPS, stack: -1 };

/** `a` then `b` as one command list. */
export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

/** Counts of everything a setup holds, for numbering the next craft after it. */
export function countsOf(setup: Uint8Array): Counts {
  const n = counts();
  let maxPart = -1;
  for (let o = 0; o < setup.byteLength; o += COMMAND_BYTES) {
    const v = new DataView(setup.buffer, setup.byteOffset + o, COMMAND_BYTES);
    switch (v.getUint32(0, true)) {
      case 1:
        n.nodes++;
        break;
      case 2:
        n.beams++;
        break;
      case 9:
        n.thrusters++;
        break;
      case 11:
        n.segments++;
        break;
      case 15:
        n.joints++;
        break;
      case 20:
        n.aero++;
        break;
      case 31:
        n.compartments++;
        break;
      case 37:
        n.groups++;
        break;
      case 33:
        maxPart = Math.max(maxPart, v.getFloat64(16 + 8, true));
        break;
    }
  }
  n.parts = maxPart + 1;
  return n;
}

/** The tank's own ring beam (bottom ring node 0 to node 1): compliance, damping, yield and break strain. */
function ringBeam(tank: Uint8Array): [number, number, number, number] {
  for (let o = 0; o < tank.byteLength; o += COMMAND_BYTES) {
    const v = new DataView(tank.buffer, tank.byteOffset + o, COMMAND_BYTES);
    if (v.getUint32(0, true) !== 2) continue;
    const [a, b] = [v.getUint32(4, true), v.getUint32(8, true)];
    if (Math.min(a, b) === 0 && Math.max(a, b) === 1) return [1, 2, 3, 4].map((i) => v.getFloat64(16 + 8 * i, true)) as [number, number, number, number];
  }
  throw new Error('the tank has no ring beam');
}

const TANK_TEXT = onePartCraft('tank', TANK);

/** Rock, contact, and a tank standing on it at the origin, plus the first node of the next craft. */
function stackBase(): { records: Uint8Array[]; n: Counts } {
  const records: Uint8Array[] = [rockBytes(), contactBytes(0.5, 2)];
  const n = counts();
  const span = append(records, compiled(at(TANK_TEXT, 0, 0, 0)), n, 'tank-0');
  records.push(flagsAll(n, span));
  return { records, n };
}

/** Two tanks on rock, one over the other with a 0.45 m gap, joined ring to ring at `DOCK_STEP`. */
function dockScene(): { scene: Scene; n: Counts } {
  const records: Uint8Array[] = [rockBytes(), contactBytes(0.5, 2)];
  const n = counts();
  const a = append(records, compiled(at(TANK_TEXT, 0, 0, 0)), n, 'tank-a');
  records.push(flagsAll(n, a));
  const b = append(records, compiled(at(TANK_TEXT, 0, TANK_HEIGHT + 0.45, 0)), n, 'tank-b');
  records.push(flagsAll(n, b));
  const spec = ringBeam(compiled(at(TANK_TEXT, 0, 0, 0)));
  const dock = new CommandBatch();
  for (let k = 0; k < 8; k++) dock.dock(a.node0 + 8 + k, b.node0 + k, ...spec);
  const held = dock.bytes.slice();
  const setup = joinBytes(records);
  const scene: Scene = { name: 'dock', steps: DOCK_STEPS, setup, script: (s) => (s === DOCK_STEP ? held : undefined), spans: [a, b], ends: new Uint32Array(0), mass: new Float64Array(0) };
  return { scene, n };
}

/** The recorded scene as the page's stand-in craft: the page reads node and beam counts off it and nothing else. */
export function stubCraft(nodes: number, beams: number): Craft {
  return {
    nodes: Array.from({ length: nodes }, () => ({ x: 0, y: 0, z: 0, radius: 0.05 })),
    beams: Array.from({ length: beams }, () => ({})),
    panels: [],
    tree: [],
    thrusters: [],
    compartments: [],
  } as unknown as Craft;
}

/** Counts of nodes and beams in a setup. */
export function sizeOf(setup: Uint8Array): { nodes: number; beams: number } {
  const n = countsOf(setup);
  return { nodes: n.nodes, beams: n.beams };
}

/** The scenario for a collision scene. `hopperText` is the hopper's craft file. */
export function collisionScenario(kind: CollideKind, hopperText: string): Scenario {
  let scene: Scene;
  let n: Counts;
  let scripted: ((s: number) => Uint8Array | undefined) | null = null;
  switch (kind) {
    case 'collide':
      scene = hopperOnRover(hopperText);
      n = countsOf(scene.setup);
      break;
    case 'headon':
      scene = headOnLaunched();
      n = countsOf(scene.setup);
      break;
    case 'dock': {
      const d = dockScene();
      scene = d.scene;
      n = d.n;
      break;
    }
    case 'stack': {
      const base = stackBase();
      n = base.n;
      const setup = joinBytes(base.records);
      scene = { name: 'stack', steps: STACK_STEPS, setup, script: () => undefined, spans: [], ends: new Uint32Array(0), mass: new Float64Array(0) };
      scripted = (s) => (s === STACK_DROP_STEP ? drop(0, TANK_HEIGHT + DROP_GAP, 0) : undefined);
      break;
    }
  }
  const drop = (x: number, bottom: number, z: number): Uint8Array => {
    const records: Uint8Array[] = [];
    const span = append(records, compiled(at(TANK_TEXT, x, bottom, z)), n, 'tank');
    records.push(flagsAll(n, span));
    return joinBytes(records);
  };
  const size = sizeOf(scene.setup);
  const field = flatTerrain(65, 65, -16, -16, 0.5, 0.8);
  const flight: Flight = {
    loaded: { craft: stubCraft(size.nodes, size.beams) } as unknown as LoadedCraft,
    field,
    setup: CommandBatch.fromBytes(scene.setup),
    thrusterCount: 0,
    segmentOf: null,
  };
  // A scripted drop renumbers `n` once, so a repeat ask for the same step gets the same bytes.
  const made = new Map<number, Uint8Array | undefined>();
  const stepBytes = (s: number): Uint8Array | undefined => {
    if (!scripted) return s === 0 ? undefined : scene.script(s);
    if (!made.has(s)) made.set(s, scripted(s));
    return made.get(s);
  };
  const extras: CollideExtras = { stepBytes, dropTank: drop, steps: scene.steps };
  return { kind, flight, script: null, steps: null, collide: extras };
}

// ---- contact lines -------------------------------------------------------------------------

/** What the page draws for the step's craft pairs: pairs of endpoints (xyz, three f32 each) and a colour per endpoint. */
export interface ContactLines {
  positions: Float32Array;
  colours: Float32Array;
  count: number;
}

/** Segment colours: red where the pair's gap is closed (touching or overlapping), amber where it is still open. */
const TOUCH_RGB: V = [1, 0.25, 0.2];
const NEAR_RGB: V = [1, 0.8, 0.2];
/** A short tick drawn up from the middle of each pair, m, so a pair whose two points coincide still shows. */
export const TICK = 0.12;

/**
 * The lines for a craft pair read: per pair, one segment from `pa` to `pb` (the two points the search
 * measured the gap between, to the f32), and a tick up from their middle. `count` is the number of
 * segments, two per pair, capped at `max`.
 */
export function contactLines(
  pairs: CraftPairView,
  max = 4096,
  origin: readonly [number, number, number] = [0, 0, 0],
): ContactLines {
  const pairsDrawn = Math.min(pairs.kind.length, Math.floor(max / 2));
  const positions = new Float32Array(pairsDrawn * 12);
  const colours = new Float32Array(pairsDrawn * 12);
  for (let i = 0; i < pairsDrawn; i++) {
    const [r, g, b] = pairs.gap[i]! <= 0 ? TOUCH_RGB : NEAR_RGB;
    const o = 12 * i;
    for (let k = 0; k < 3; k++) {
      // Relative to the render origin in 64 bits before the 32-bit store (plan 015, phase 15.6).
      const a = pairs.pa[3 * i + k]! - origin[k]!;
      const b = pairs.pb[3 * i + k]! - origin[k]!;
      positions[o + k] = a;
      positions[o + 3 + k] = b;
      positions[o + 6 + k] = (a + b) / 2;
      positions[o + 9 + k] = (a + b) / 2 + (k === 1 ? TICK : 0);
    }
    for (let v = 0; v < 4; v++) colours.set([r, g, b], o + 3 * v);
  }
  return { positions, colours, count: pairsDrawn * 2 };
}

// ---- where to drop a tank -------------------------------------------------------------------

/** A tank's footprint, m: nodes this close in x and z to the spot count as under it. */
export const DROP_REACH = 1.2;
/** The lowest point a dropped tank may start from, m. */
export const DROP_MIN_BOTTOM = 1.2;

/**
 * Where a tank dropped over the point of the ground a ray meets should start: over `(x, z)` with its
 * lowest point `DROP_GAP` above the highest node within `DROP_REACH` of it (or above the ground, at
 * `DROP_MIN_BOTTOM`). `origin` and `dir` are the cursor's ray; `positions` are the nodes now. Returns
 * `null` for a ray that does not reach the ground (looking up) or lands off the rock.
 */
export function dropSpot(origin: V, dir: V, positions: ArrayLike<number>, reach = 16): { x: number; bottom: number; z: number } | null {
  if (dir[1] >= -1e-6) return null;
  const t = -origin[1] / dir[1];
  if (t <= 0) return null;
  const x = origin[0] + t * dir[0];
  const z = origin[2] + t * dir[2];
  if (Math.abs(x) > reach || Math.abs(z) > reach) return null;
  let top = 0;
  for (let i = 0; 3 * i < positions.length; i++) {
    if (Math.abs(positions[3 * i]! - x) <= DROP_REACH && Math.abs(positions[3 * i + 2]! - z) <= DROP_REACH) top = Math.max(top, positions[3 * i + 1]!);
  }
  return { x, bottom: Math.max(DROP_MIN_BOTTOM, top + DROP_GAP), z };
}
