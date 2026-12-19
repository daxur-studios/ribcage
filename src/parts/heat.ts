/**
 * Purpose: gives a whole craft its heat numbers (plan 035): each node a heat capacity and an area
 * to cool from, each beam its material's conductivity and strength table, all read off the members
 * the craft already has.
 * Value: any craft the assembler builds can burn, sag and melt with one call and no part knowing
 * about heat.
 */

import type { CommandBatch } from '../commands.ts';
import type { Craft } from './assemble.ts';
import { MATERIALS, type MaterialId } from './material.ts';

/** The heat material row each part material takes. A host's own rows go after these. */
export const HEAT_ROW: Readonly<Record<MaterialId, number>> = { steel: 0, aluminium: 1, carbon: 2 };

/** Appends the three part materials as heat materials. Once per world, before any `compileHeat`. */
export function heatMaterials(batch: CommandBatch): void {
  for (const id of ['steel', 'aluminium', 'carbon'] as const) {
    const m = MATERIALS[id];
    batch.setHeatMaterial(HEAT_ROW[id], { conductivity: m.conductivity, strength: m.heatStrength, keepsLoss: m.keepsHeatLoss });
  }
}

export interface CompileHeatOptions {
  /** The craft's first node and beam in the world. Default 0. */
  firstNode?: number;
  firstBeam?: number;
  /** Multiplies every node's cooling area, for plating the beams do not show. Default 1. */
  exposure?: number;
  /** Kilograms of fuel counted in each craft node's mass. For tanks given `setTankFire`: the core counts their fuel's heat itself, so it is left out here. */
  fuel?: ReadonlyMap<number, number>;
}

/**
 * Appends heat numbers for a compiled `craft`. A node holds heat for its whole mass, at the mean
 * specific heat of the members that meet there, so an engine or a full tank end warms slowly. It
 * cools from half the sides of those members, taken as square bars.
 */
export function compileHeat(batch: CommandBatch, craft: Craft, options: CompileHeatOptions = {}): void {
  const { firstNode = 0, firstBeam = 0, exposure = 1, fuel } = options;
  const n = craft.nodes.length;
  const mass = new Float64Array(n);
  const heat = new Float64Array(n);
  const area = new Float64Array(n);
  for (const b of craft.beams) {
    const p = craft.nodes[b.a]!;
    const q = craft.nodes[b.b]!;
    const length = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y) + (q.z - p.z) * (q.z - p.z));
    const m = MATERIALS[b.material];
    const half = 0.5 * m.density * b.area * length;
    for (const i of [b.a, b.b]) {
      mass[i]! += half;
      heat[i]! += half * m.specificHeat;
      area[i]! += 2 * Math.sqrt(b.area) * length;
    }
  }
  for (let i = 0; i < n; i++) {
    if (mass[i]! > 0) batch.setNodeHeat(firstNode + i, ((craft.nodes[i]!.mass - (fuel?.get(i) ?? 0)) * heat[i]!) / mass[i]!, area[i]! * exposure);
  }
  for (const [k, b] of craft.beams.entries()) batch.setBeamHeat(firstBeam + k, HEAT_ROW[b.material], b.area);
}
