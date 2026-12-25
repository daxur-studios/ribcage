/**
 * Purpose: a hundred skyscrapers, 300 m to 1.6 km tall, on one ground, that knock each other down.
 * Value: a city in real time. A building costs nothing until a cut, a blast or something falling reaches it.
 * Notes: each building is the tower of tower-crash.ts at its own size. Those left out stand in the pose the same building
 * takes under its own weight, worked out once for each size; `mega-crash.ts` puts them in and takes them out. No wind or
 * water: weather reaches every building at once.
 */

import type { Core } from './core.ts';
import { MegaCrash, scatter, type Block, type Structure } from './mega-crash.ts';
import { ROUND, TOWER_DT, TOWER_RUBBLE, tower } from './tower-crash.ts';

export const CITY_DT = TOWER_DT;
/** Buildings along a side, and from the middle of one to the middle of the next, m. */
export const BLOCKS = 10, PITCH = 300;
const MODEL = 4;
const OPTIONS = { model: MODEL, armOn: 'break', standing: true, rubble: TOWER_RUBBLE } as const;

export interface Building { x: number; z: number; storeys: number; wide: number }

/** Tallest in the middle, and no two streets alike. */
export function buildings(blocks = BLOCKS): Building[] {
  return Array.from({ length: blocks * blocks }, (_, i) => {
    const u = i % blocks - (blocks - 1) / 2, v = Math.floor(i / blocks) - (blocks - 1) / 2;
    const middle = Math.exp(-(u * u + v * v) / 5);
    return { x: u * PITCH, z: v * PITCH, storeys: 2 * Math.round(2 + 1.5 * scatter(i + 700) + 7.5 * middle * (0.7 + 0.3 * scatter(i + 900))), wide: scatter(i + 800) < 0.5 ? 160 : 200 };
  });
}

const height = (joint: number): number => joint < ROUND ? 3 : 3 + 12 * scatter(joint + 9000) ** 3;

/** One building on its own, until it has taken up its own weight. */
class Alone extends MegaCrash {
  constructor(core: Core, shape: Structure) {
    super(core, shape, { ...OPTIONS, rest: height });
    this.damp(3);
    for (let i = 0; i < 150; i++) this.step();
  }
}

/** The poses, kept for the next city. */
const kinds = new Map<string, { shape: Structure; stood: Float64Array }>();

function lay(core: Core, plan: readonly Building[]): { hull: Structure; pose: Float64Array; blocks: Block[] } {
  const blocks: Block[] = [];
  const nodes: number[] = [], pose: number[] = [], mass: number[] = [], beams: Structure['beams'] = [], fixed: number[] = [];
  for (const { x, z, storeys, wide } of plan) {
    const key = `${storeys},${wide}`;
    let kind = kinds.get(key);
    if (!kind) {
      const alone = new Alone(core, tower(storeys, wide));
      kinds.set(key, kind = { shape: alone.hull, stood: alone.pos });
      alone.dispose();
    }
    const { shape, stood } = kind, joint = mass.length;
    blocks.push({ joint, joints: shape.mass.length, beam: beams.length, beams: shape.beams.length });
    for (let n = 0; n < shape.mass.length; n++) for (const [to, from] of [[nodes, shape.nodes], [pose, stood]] as const) to.push(from[n * 3]! + x, from[n * 3 + 1]!, from[n * 3 + 2]! + z);
    for (const m of shape.mass) mass.push(m);
    for (const b of shape.beams) beams.push({ ...b, a: b.a + joint, b: b.b + joint });
    for (const n of shape.fixed!) fixed.push(n + joint);
  }
  return { hull: { nodes: new Float64Array(nodes), mass: new Float64Array(mass), beams, fixed }, pose: new Float64Array(pose), blocks };
}

export class CityCrash extends MegaCrash {
  readonly plan: readonly Building[];

  constructor(core: Core, blocks = BLOCKS) {
    const plan = buildings(blocks), { hull, pose, blocks: parts } = lay(core, plan);
    super(core, hull, { ...OPTIONS, pose, blocks: parts, collide: true, settle: true, rest: n => {
      const part = parts.find(p => n < p.joint + p.joints)!;
      return height(n - part.joint);
    } });
    this.plan = plan;
    this.damp(0.03);
  }

  /** Buildings in the simulation now. */
  get awake(): number { return this.out.reduce((a, o) => a + 1 - o, 0); }
  /** Buildings that have lost their top half. */
  get down(): number {
    return this.blocks.filter(({ joint, joints }) => this.pos[(joint + joints - 1) * 3 + 1]! < this.hull.nodes[(joint + joints - 1) * 3 + 1]! / 2).length;
  }

  /** The `count` tallest buildings. */
  tallest(count: number): number[] {
    return this.plan.map((_, i) => i).sort((a, b) => this.plan[b]!.storeys - this.plan[a]!.storeys || a - b).slice(0, count);
  }

  /** Columns and braces of a building's lowest storey: all but the face away from (x, z), so that it falls that way, or every one. */
  supports(i: number, x = 0, z = 0): number[] {
    const { beam, beams, joint } = this.blocks[i]!, { x: cx, z: cz, wide } = this.plan[i]!, { nodes, beams: all } = this.hull;
    return Array.from({ length: beams }, (_, k) => beam + k).filter(k => {
      const a = Math.min(all[k]!.a, all[k]!.b), b = Math.max(all[k]!.a, all[k]!.b);
      if (a >= joint + ROUND || b < joint + ROUND) return false;
      const along = ((nodes[a * 3]! + nodes[b * 3]!) / 2 - cx) * x + ((nodes[a * 3 + 2]! + nodes[b * 3 + 2]!) / 2 - cz) * z;
      return (!x && !z) || along > 1 - wide / 2;
    });
  }
}
