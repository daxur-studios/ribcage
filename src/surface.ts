/**
 * Ground materials (plan 007, phase 7.1): the rows a host writes into the core's material table
 * with `CommandBatch.setSurface`, and the cells that use them with `surfaceCells`. Row 0 is rock:
 * the hard contact and the terrain's own friction, and every cell's material until written.
 */
import { CommandBatch } from './commands.ts';
import type { Terrain } from './terrain.ts';

export interface SurfaceMaterial {
  name: string;
  /** Pressure stiffness, Pa/m: a contact's spring is this times its footprint `π·max(r, 0.05)²`. */
  kp: number;
  /** Pressure damping, Pa·s/m. */
  cp: number;
  friction: number;
  /** Bearing strength, Pa (used by the deformable grid, phase 7.2). */
  bearing: number;
  /** Deepest the ground gives, m (used by the deformable grid, phase 7.2). */
  maxDepth: number;
}

/** Row 0 of the table: rock. */
export const ROCK = 0;

/** Bearing strengths were retuned in phase 7.3 (ER 007): the light rover must rut every soft ground. */
export const SAND: SurfaceMaterial = { name: 'sand', kp: 5.0e6, cp: 2.0e4, friction: 0.55, bearing: 50e3, maxDepth: 0.5 };
export const MUD: SurfaceMaterial = { name: 'mud', kp: 1.0e6, cp: 1.0e5, friction: 0.3, bearing: 14e3, maxDepth: 1.0 };
export const SNOW: SurfaceMaterial = { name: 'snow', kp: 5.0e5, cp: 1.0e4, friction: 0.15, bearing: 15e3, maxDepth: 1.5 };

/** The plan's soft grounds in table order: sand is row 1, mud row 2, snow row 3. */
export const SOFT_GROUNDS: readonly SurfaceMaterial[] = [SAND, MUD, SNOW];

/** Cells in a terrain grid (`(nx − 1)·(nz − 1)`, cell `i + j·(nx − 1)`). */
export function cellCount(t: Terrain): number {
  return (t.nx - 1) * (t.nz - 1);
}

/** Writes `material` as row `row` and lays it on every cell of `t`. */
export function coverWith(batch: CommandBatch, t: Terrain, row: number, material: SurfaceMaterial): void {
  batch.setSurface(row, material.kp, material.cp, material.friction, material.bearing, material.maxDepth);
  batch.allSurfaceCells(new Uint8Array(cellCount(t)).fill(row));
}

/**
 * A material's erosion (plan 030, phase 30.2), written with `CommandBatch.setErosion` into the same
 * row as its `setSurface`.
 */
export interface ErosionMaterial {
  name: string;
  /** Metres of it that can erode; 0 never erodes. */
  looseDepth: number;
  /** Bulk density as it lies, kg/m³. */
  density: number;
  /** Scour threshold, Pa: stress below it removes nothing. */
  scourThreshold: number;
  /** Metres per second per pascal over the threshold. */
  erosionRate: number;
  /** Share of normal pressure that scours as tangential stress does, 0 to 1. */
  pressureShare: number;
}

/**
 * Erosion values per ground (plan 030), tuned in phase 30.5: under a lander-sized load (12 kN
 * descending from 10 m to 1 m over 20 s, then 16 kN for 5 s at launch) each lands inside the
 * bands of mass, depth and radius ER 030 states, regolith about a tonne over the descent. A pad
 * never erodes; rock (row 0) has no erosion row at all. `core/tests/erosion_bands.rs` checks these
 * numbers against the bands and reads them from this file.
 */
export const EROSION_PRESETS: Readonly<Record<'regolith' | 'sand' | 'soil' | 'gravel' | 'snow' | 'mud' | 'pad', ErosionMaterial>> = {
  regolith: { name: 'regolith', looseDepth: 0.3, density: 1500, scourThreshold: 2, erosionRate: 1e-5, pressureShare: 0.3 },
  sand: { name: 'sand', looseDepth: 1.0, density: 1600, scourThreshold: 5, erosionRate: 2.4e-5, pressureShare: 0.2 },
  soil: { name: 'soil', looseDepth: 0.2, density: 1300, scourThreshold: 50, erosionRate: 1e-5, pressureShare: 0.1 },
  gravel: { name: 'gravel', looseDepth: 0.3, density: 1800, scourThreshold: 120, erosionRate: 8e-6, pressureShare: 0.1 },
  snow: { name: 'snow', looseDepth: 1.5, density: 300, scourThreshold: 3, erosionRate: 1.5e-4, pressureShare: 0.2 },
  mud: { name: 'mud', looseDepth: 0.3, density: 1700, scourThreshold: 50, erosionRate: 6e-6, pressureShare: 0.05 },
  pad: { name: 'pad', looseDepth: 0, density: 2400, scourThreshold: 0, erosionRate: 0, pressureShare: 0 },
};

/** Writes `material`'s erosion as row `row`. */
export function setErosionRow(batch: CommandBatch, row: number, material: ErosionMaterial): number {
  return batch.setErosion(row, material.looseDepth, material.density, material.scourThreshold, material.erosionRate, material.pressureShare);
}

/**
 * A material's crater law (plan 022, phase 22.3b), written with `CommandBatch.setCrater` into the
 * same row as its `setSurface`.
 */
export interface CraterMaterial {
  name: string;
  /** Crater radius per kg^0.3 of TNT for a surface burst, m; 0 never craters. */
  radiusK: number;
  /** Crater depth as a share of its radius. */
  depthRatio: number;
  /** The deepest a crater cuts any point, m. */
  digDepth: number;
  /** Bulk density as it lies, kg/m³ (the erosion presets' values). */
  density: number;
}

/**
 * Crater values per ground (plan 022, phase 22.3b). Dry ground follows Glasstone and Dolan (1977)
 * §6.09: a 1 kt surface burst (5e5 kg of TNT, as the blasts count a nuclear yield) leaves a
 * crater about 18.3 m in radius and half that deep, scaling as W^0.3, so radiusK = 18.288 /
 * (5e5)^0.3. Mud and snow are given 1.5 times the radius, an assumption for wet and loose ground.
 * A pad never craters; rock (row 0) has no row. The dig depth (100 m) is an assumption that only
 * bounds the largest yields.
 */
export const CRATER_PRESETS: Readonly<Record<'regolith' | 'sand' | 'soil' | 'gravel' | 'snow' | 'mud' | 'pad', CraterMaterial>> = {
  regolith: { name: 'regolith', radiusK: 0.3568, depthRatio: 0.5, digDepth: 100, density: 1500 },
  sand: { name: 'sand', radiusK: 0.3568, depthRatio: 0.5, digDepth: 100, density: 1600 },
  soil: { name: 'soil', radiusK: 0.3568, depthRatio: 0.5, digDepth: 100, density: 1300 },
  gravel: { name: 'gravel', radiusK: 0.3568, depthRatio: 0.5, digDepth: 100, density: 1800 },
  snow: { name: 'snow', radiusK: 0.5353, depthRatio: 0.5, digDepth: 100, density: 300 },
  mud: { name: 'mud', radiusK: 0.5353, depthRatio: 0.5, digDepth: 100, density: 1700 },
  pad: { name: 'pad', radiusK: 0, depthRatio: 0, digDepth: 0, density: 2400 },
};

/** Writes `material`'s crater law as row `row`. */
export function setCraterRow(batch: CommandBatch, row: number, material: CraterMaterial): number {
  return batch.setCrater(row, material.radiusK, material.depthRatio, material.digDepth, material.density);
}
