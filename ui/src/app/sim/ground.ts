/** Purpose: a height grid the core stands on and the viewer draws. Value: one source for both, so what you see is what is hit. */
import type { CommandBatch } from '@daxur-studios/ribcage';

export interface Ground {
  /** Points along x and z, `cell` metres apart from `(x0, z0)`. */
  nx: number;
  nz: number;
  x0: number;
  z0: number;
  cell: number;
  friction: number;
  /** `heights[i + j * nx]`, metres. */
  heights: Float64Array;
}

/** A square of ground centred on the origin, `size` metres across. */
export function makeGround(size: number, cell: number, height: (x: number, z: number) => number = () => 0): Ground {
  const n = Math.round(size / cell) + 1;
  const x0 = (-(n - 1) * cell) / 2;
  const heights = new Float64Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[i + j * n] = height(x0 + i * cell, x0 + j * cell);
  return { nx: n, nz: n, x0, z0: x0, cell, friction: 0.8, heights };
}

export function sendGround(batch: CommandBatch, g: Ground): void {
  batch.setTerrain(g.nx, g.nz, g.x0, g.z0, g.cell, g.friction);
  batch.allTerrainHeights(g.heights);
}
