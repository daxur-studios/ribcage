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
