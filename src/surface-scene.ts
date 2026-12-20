/**
 * Purpose: plan 030, phase 30.7: the craft page's "Surface loads" scene. A scripted exhaust load
 * (no craft: the load a consuming game's engine would send) comes down on regolith, crosses a
 * landing pad's edge, settles on sand beside a parked rover and lifts off. Each step the scene reads
 * the last step's erosion table and turns what went into a bounded number of ordinary small nodes,
 * thrown along each tile's throw direction; the page redraws the ground the load dug.
 * Value: shows the 30.1 to 30.6 surface-load API end to end, the way a game would use it: loads in,
 * erosion rows out, debris as ordinary nodes, the changed ground drawn again.
 *
 * The load is the game's footprint: a plume of radius `R` (growing with height) cut into 12
 * equal-area samples on a 4 × 4 grid less its corners, each pressing down with a small outward
 * share. The rover is a live beam craft (live wheels too), parked on the sand.
 */

import { CommandBatch } from './commands.ts';
import type { ErosionRow } from './core.ts';
import type { Scenario } from './craft-page.ts';
import type { Flight } from './flight.ts';
import { ROVER_PARAMS } from './ground-scenes.ts';
import type { Craft } from './parts/assemble.ts';
import type { LoadedCraft } from './parts/craft-file.ts';
import { compileRover, rover } from './parts/rover.ts';
import { EROSION_PRESETS, SAND, setErosionRow, type SurfaceMaterial } from './surface.ts';
import { compileTerrain, flatTerrain, type Terrain } from './terrain.ts';
import type { WorldReads } from './world-view.ts';

export const SURFACE_KIND = 'exhaust';
export type SurfaceKind = typeof SURFACE_KIND;
export const isSurfaceKind = (k: string): k is SurfaceKind => k === SURFACE_KIND;

/** Steps per second of the core. */
const HZ = 60;
/** The material rows: regolith and sand (both on sand's compaction) and the pad (never moves). */
export const REGOLITH_ROW = 1;
export const SAND_ROW = 2;
export const PAD_ROW = 3;
/** A hard row for the pad: max depth zero, so it never compacts (as `erosion_bands.rs`'s pad). */
const PAD_GROUND: SurfaceMaterial = { name: 'pad', kp: 5.0e7, cp: 1.0e5, friction: 0.8, bearing: 1.0e6, maxDepth: 0 };
/** The pad, a 6 × 8 m slab in the middle of the field. */
export const PAD = { x0: -3, x1: 3, z0: -4, z1: 4 };
/** Sand from this x on; regolith short of it (off the pad). */
export const SAND_FROM_X = 5;

/** The script's times, in steps: settle, descend on regolith, cross the pad, hold on sand, lift off. */
export const T = { descend: 1 * HZ, cross: 10 * HZ, settle: 16 * HZ, launch: 21 * HZ, climb: 22 * HZ, off: 24 * HZ, end: 30 * HZ } as const;
/** Where the load comes down first (regolith) and where it ends (sand). */
const START_X = -9;
const END_X = 8;
/** Heights (m): the descent's top, the crossing's and the hold on sand. */
const TOP = 10;
const CROSS_H = 1.5;
const HOLD_H = 1.0;
/** Total force down, N: erosion_bands' lander, 12 kN, and 16 kN for the second of launch. */
const DESCENT_N = 12e3;
const LAUNCH_N = 16e3;
/** The outward share of each sample's force, as `surface_cost.rs`'s fixture (0.1 of its press per unit offset). */
const OUTWARD = 0.1;
/** The 4 × 4 grid's offsets, in plume radii (the corners left out). */
const GRID = [-0.75, -0.25, 0.25, 0.75] as const;
/** √12, for the samples' equal-area radius `R / √12`. */
const SQRT12 = Math.sqrt(12);

/** The debris: at most this many nodes in all and per step, one per `DEBRIS_KG` eroded. */
export const DEBRIS_MAX = 240;
const DEBRIS_PER_STEP = 3;
export const DEBRIS_KG = 10;
/** Each debris node: 1 kg, 4 cm. */
const DEBRIS_INV_MASS = 1;
const DEBRIS_RADIUS = 0.04;
/** The throw: speed along the tile's throw direction and up, m/s, given as one step's force. */
const THROW_OUT = 5;
const THROW_UP = 3.5;

/** The load at step `n`: its centre on the ground, its height (m) and total force down (N), or null when off. */
export function loadAt(n: number): { x: number; z: number; h: number; force: number } | null {
  if (n < T.descend || n >= T.off) return null;
  if (n < T.cross) return { x: START_X, z: 0, h: TOP - ((TOP - CROSS_H) * (n - T.descend)) / (T.cross - T.descend), force: DESCENT_N };
  if (n < T.settle) return { x: START_X + ((END_X - START_X) * (n - T.cross)) / (T.settle - T.cross), z: 0, h: CROSS_H, force: DESCENT_N };
  if (n < T.launch) return { x: END_X, z: 0, h: CROSS_H - ((CROSS_H - HOLD_H) * Math.min(1, (n - T.settle) / HZ)), force: DESCENT_N };
  if (n < T.climb) return { x: END_X, z: 0, h: HOLD_H, force: LAUNCH_N };
  return { x: END_X, z: 0, h: HOLD_H + ((TOP - HOLD_H) * (n - T.climb)) / (T.off - T.climb), force: DESCENT_N };
}

/** What the load is doing at step `n`, for the status line. */
export function phaseAt(n: number): string {
  const l = loadAt(n);
  if (!l) return n < T.descend ? 'load off: the rover settles' : 'load off: debris settles';
  const at = `${l.h.toFixed(1)} m up, ${(l.force / 1000).toFixed(0)} kN`;
  if (n < T.cross) return `load descending on regolith, ${at}`;
  if (n < T.settle) return `load crossing ${rowAt(l.x, l.z) === PAD_ROW ? 'the pad' : l.x >= SAND_FROM_X ? 'onto sand' : 'regolith'}, ${at}`;
  if (n < T.launch) return `load on sand by the rover, ${at}`;
  if (n < T.climb) return `launch, ${at}`;
  return `load climbing away, ${at}`;
}

/** The plume's radius at height `h`, m: erosion_bands' descent (0.75 m at the ground, 5.75 m at 10 m). */
export const plumeRadius = (h: number): number => 0.75 + 0.5 * h;

/** Appends the load's 12 samples, the footprint a consuming game sends for one engine. */
export function appendLoad(batch: CommandBatch, x: number, z: number, h: number, force: number,
  intercepted?: (ox: number, oz: number) => boolean): void {
  const R = plumeRadius(h);
  const r = R / SQRT12;
  const per = force / 12;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      if ((i === 0 || i === 3) && (j === 0 || j === 3)) continue;
      const ox = GRID[i]!;
      const oz = GRID[j]!;
      if (intercepted?.(ox, oz)) continue;
      batch.surfaceLoad({ x: x + R * ox, y: 0, z: z + R * oz }, { x: OUTWARD * per * ox, y: -per, z: OUTWARD * per * oz }, r);
    }
  }
}

/** The material row a cell's centre lies on. */
export function rowAt(x: number, z: number): number {
  if (x >= PAD.x0 && x < PAD.x1 && z >= PAD.z0 && z < PAD.z1) return PAD_ROW;
  return x >= SAND_FROM_X ? SAND_ROW : REGOLITH_ROW;
}

/** The ground: 32 m flat, the deform grid over it, regolith, the pad and sand, each with its erosion. */
function placeExhaustGround(batch: CommandBatch, field: Terrain): void {
  compileTerrain(batch, field);
  for (const row of [REGOLITH_ROW, SAND_ROW]) batch.setSurface(row, SAND.kp, SAND.cp, SAND.friction, SAND.bearing, SAND.maxDepth);
  batch.setSurface(PAD_ROW, PAD_GROUND.kp, PAD_GROUND.cp, PAD_GROUND.friction, PAD_GROUND.bearing, PAD_GROUND.maxDepth);
  const ids = new Uint8Array((field.nx - 1) * (field.nz - 1));
  for (let j = 0; j < field.nz - 1; j++) {
    for (let i = 0; i < field.nx - 1; i++) ids[i + j * (field.nx - 1)] = rowAt(field.x0 + (i + 0.5) * field.cell, field.z0 + (j + 0.5) * field.cell);
  }
  batch.allSurfaceCells(ids);
  batch.setDeformGrid(field.x0, field.z0);
  setErosionRow(batch, REGOLITH_ROW, EROSION_PRESETS.regolith);
  setErosionRow(batch, SAND_ROW, EROSION_PRESETS.sand);
  setErosionRow(batch, PAD_ROW, EROSION_PRESETS.pad);
}

export interface SurfaceScenario extends Scenario {
  /** Kilograms eroded so far, per row (regolith, sand, pad). */
  eroded(): { regolith: number; sand: number; pad: number };
  /** Debris nodes added so far. */
  debris(): number;
}

/** The scene. The world it binds must give the last step's erosion table (`erosion`). */
export function surfaceScenario(): SurfaceScenario {
  const field = flatTerrain(65, 65, -16, -16, 0.5);
  const r = rover({ ...ROVER_PARAMS, x: 11, z: 3 });
  const setup = new CommandBatch();
  placeExhaustGround(setup, field);
  compileRover(setup, r, { rigid: false });
  const craft = { ...r.craft, beams: r.craft.beams, tree: [], thrusters: [] } as unknown as Craft;
  const flight: Flight = { loaded: { craft } as unknown as LoadedCraft, field, setup, thrusterCount: 0, segmentOf: [] };
  const base = r.craft.nodes.length;
  let world: WorldReads | null = null;
  const kg = { regolith: 0, sand: 0, pad: 0 };
  let owed = 0;
  let added = 0;
  let last = -1;

  /** Takes in the table the last step left: the masses, and debris for each `DEBRIS_KG` (the heaviest tiles first). */
  const debrisFor = (batch: CommandBatch, rows: readonly ErosionRow[], centre: { x: number; z: number } | null): void => {
    let stepKg = 0;
    for (const row of rows) {
      stepKg += row.mass;
      if (row.material === REGOLITH_ROW) kg.regolith += row.mass;
      else if (row.material === SAND_ROW) kg.sand += row.mass;
      else if (row.material === PAD_ROW) kg.pad += row.mass;
    }
    owed += stepKg;
    if (added >= DEBRIS_MAX || rows.length === 0) return;
    // Ties keep the core's tile order, so the pick is deterministic.
    const order = rows.map((_, i) => i).sort((a, b) => rows[b]!.mass - rows[a]!.mass || a - b);
    let k = 0;
    while (owed >= DEBRIS_KG && k < DEBRIS_PER_STEP && added < DEBRIS_MAX) {
      const row = rows[order[k % order.length]!]!;
      let dx = row.throw.x;
      let dz = row.throw.z;
      if (dx === 0 && dz === 0 && centre) {
        dx = row.point.x - centre.x;
        dz = row.point.z - centre.z;
      }
      const len = Math.hypot(dx, dz);
      if (len > 0) {
        dx /= len;
        dz /= len;
      }
      const node = base + added;
      batch.addNode(row.point.x, row.point.y + DEBRIS_RADIUS + 0.02, row.point.z, DEBRIS_INV_MASS, DEBRIS_RADIUS);
      const m = 1 / DEBRIS_INV_MASS;
      batch.addForce(node, m * THROW_OUT * dx * HZ, m * THROW_UP * HZ, m * THROW_OUT * dz * HZ);
      owed -= DEBRIS_KG;
      added++;
      k++;
    }
  };

  return {
    kind: SURFACE_KIND,
    flight,
    bind: (w) => {
      world = w;
    },
    script: (batch, step) => {
      // The table the step before left (closed stepping: one step per page call, so the reads are its).
      if (step > 0 && step !== last && world) {
        const prev = loadAt(step - 1);
        debrisFor(batch, world.erosion(), prev ? { x: prev.x, z: prev.z } : null);
      }
      last = step;
      const l = loadAt(step);
      if (l) appendLoad(batch, l.x, l.z, l.h, l.force);
    },
    steps: T.end,
    ground: { name: 'sand', material: SAND },
    erosion: true,
    strip: PAD,
    slowMo: false,
    look: [0, 0, 0],
    view: [0, 9, 16],
    nodes: true,
    plume: (n) => {
      const l = loadAt(n);
      return l && { x: l.x, z: l.z, h: l.h, r: plumeRadius(l.h) };
    },
    counts: 'a scripted 12 kN exhaust load · regolith, a pad, sand · a parked rover',
    line: () => {
      const total = kg.regolith + kg.sand + kg.pad;
      return `${phaseAt(last)} · eroded ${total.toFixed(0)} kg (regolith ${kg.regolith.toFixed(0)}, sand ${kg.sand.toFixed(0)}, pad ${kg.pad.toFixed(0)}) · debris ${added}/${DEBRIS_MAX}`;
    },
    eroded: () => ({ ...kg }),
    debris: () => added,
  };
}
