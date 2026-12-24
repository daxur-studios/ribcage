/**
 * Purpose: a stepped arcology 960 m wide and 640 m high, as about 400 joints and long live beams: eight storeys
 * of city blocks, each 80 m tall, in four tiers. It stands until a storey is cut out, something lands on it or
 * a charge goes off, and then storeys fall onto the storeys below.
 * Value: a solid-framed building on mega-crash.ts: the weight above is what destroys what is below.
 * Notes: the model is 1/4 size. The feet are fixed. Only the storey cut breaks beams by order, as demolition
 * charges would. Figures for mass, steel and charge are assumed.
 */

import type { Core } from './core.ts';
import { MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

const MODEL = 4;
export const ARCOLOGY_DT = Math.sqrt(MODEL) / 60;
export const BAY = 120, STOREY = 80;
/** Half the width of each level in bays, from the ground up. */
const HALF = [4, 4, 4, 3, 3, 2, 2, 1, 1];
export const HEIGHT = (HALF.length - 1) * STOREY;
const FOOT = 3;
const STEEL = { young: 2e11, yield: 0.005, break: 0.025 };
/** kg on a joint in the middle of a floor. */
const FLOOR = 40e6;
/** The block that lands on it, kg, and the height of its underside, m. */
export const BLOCK_MASS = 150e6;
const BLOCK_HEIGHT = HEIGHT + 320;
/** The charges, kg of TNT: in the middle of the lowest storey, and at the foot of one corner. */
export const CHARGE = { blast: 15e6, corner: 10e6 };
const REACH = 800;
/** The storey a demolition takes out: the one above this level. */
const CUT = 1;

export const ARCOLOGY_RUBBLE: Rubble = { points: 257, cell: 10, bulk: 300, mound: 30, near: 4, slow: 4, calm: 12, rise: 2, clear: 10, dropped: 40, high: 120 };

/** What happens to it. */
export type Trial = 'stand' | 'storey' | 'drop' | 'blast' | 'corner';

export type Part = 'column' | 'floor' | 'brace' | 'block';
/** Width each part shows a blast, m. The beams stand for the walls and floors beside them. */
const WIDTH: Record<Part, number> = { column: 40, floor: 60, brace: 20, block: 10 };

/** Width beam `k` shows wind and water, m: the walls hang on the outer columns, which shelter the rest. */
function sail({ nodes, beams, part }: Arcology, k: number): number {
  if (part[k] === 'block') return 10;
  const n = beams[k]!.b * 3, half = HALF[Math.round((nodes[n + 1]! - FOOT) / STOREY)]!;
  return part[k] === 'column' && Math.max(Math.abs(nodes[n]!), Math.abs(nodes[n + 2]!)) > (half - 0.5) * BAY ? 0.3 * BAY : 0;
}

export interface Arcology extends Structure {
  part: Part[];
  /** Cells the outer walls and the floor slabs hang in, each four joints round. */
  walls: [number, number, number, number][];
  slabs: [number, number, number, number][];
  /** The columns and braces of the storey a demolition takes out. */
  cuts: number[];
  /** The joint in the middle of the top. */
  top: number;
  /** First joint of the falling block, or the joint count without one. */
  block: number;
}

export function arcology(withBlock = false): Arcology {
  const at: number[] = [], kg: number[] = [], fixed: number[] = [], part: Part[] = [], cuts: number[] = [];
  const made: { a: number; b: number; area: number; skin: boolean }[] = [];
  const node = (x: number, y: number, z: number, mass: number, held = false): number => {
    const n = kg.length;
    at.push(x, y, z);
    kg.push(mass);
    if (held) fixed.push(n);
    return n;
  };
  const beam = (a: number, b: number, kind: Part, area: number, skin = false): number => {
    part.push(kind);
    return made.push({ a, b, area, skin }) - 1;
  };
  const floors = HALF.map((half, l) => {
    const map = new Map<string, number>();
    for (let i = -half; i <= half; i++) for (let k = -half; k <= half; k++) {
      const share = (Math.abs(i) === half ? 0.5 : 1) * (Math.abs(k) === half ? 0.5 : 1);
      map.set(`${i},${k}`, node(i * BAY, FOOT + l * STOREY, k * BAY, FLOOR * share, l === 0));
    }
    return (i: number, k: number): number => map.get(`${i},${k}`)!;
  });
  const walls: Arcology['walls'] = [], slabs: Arcology['slabs'] = [];
  for (let l = 1; l < HALF.length; l++) {
    const half = HALF[l]!, under = floors[l - 1]!, over = floors[l]!;
    // Columns thicken toward the ground, with what they carry.
    const area = 1.2 * (HALF.length - l) + 1;
    for (let i = -half; i <= half; i++) for (let k = -half; k <= half; k++) {
      const id = beam(under(i, k), over(i, k), 'column', area, true);
      if (l === CUT + 1) cuts.push(id);
    }
    // Floor, braced in its own plane.
    for (let i = -half; i <= half; i++) for (let k = -half; k <= half; k++) {
      if (i < half) beam(over(i, k), over(i + 1, k), 'floor', 2, true);
      if (k < half) beam(over(i, k), over(i, k + 1), 'floor', 2, true);
      if (i < half && k < half) {
        if ((i + k) & 1) beam(over(i, k), over(i + 1, k + 1), 'floor', 0.6);
        else beam(over(i + 1, k), over(i, k + 1), 'floor', 0.6);
        slabs.push([over(i, k), over(i + 1, k), over(i + 1, k + 1), over(i, k + 1)]);
      }
    }
    // Braced walls: the four faces and the two lines through the middle.
    for (const line of [-half, 0, half]) for (let j = -half; j < half; j++) {
      for (const along of [false, true]) {
        const low = along ? [under(j, line), under(j + 1, line)] : [under(line, j), under(line, j + 1)];
        const high = along ? [over(j, line), over(j + 1, line)] : [over(line, j), over(line, j + 1)];
        const first = beam(low[0]!, high[1]!, 'brace', 0.1 * area), second = beam(low[1]!, high[0]!, 'brace', 0.1 * area);
        if (l === CUT + 1) cuts.push(first, second);
        if (line !== 0) walls.push([low[0]!, low[1]!, high[1]!, high[0]!]);
      }
    }
  }
  const top = floors.at(-1)!(0, 0);
  const block = kg.length;
  if (withBlock) {
    const corner: number[] = [];
    for (let i = 0; i < 3; i++) for (let low = 0; low < 2; low++) for (let side = 0; side < 2; side++) {
      corner.push(node((i - 1) * 100 + 30, BLOCK_HEIGHT + (low ? 0 : 60), side ? 70 : -30, BLOCK_MASS / 12));
    }
    for (let a = 0; a < corner.length; a++) for (let b = a + 1; b < corner.length; b++) {
      if (Math.abs((a >> 2) - (b >> 2)) <= 1) beam(corner[a]!, corner[b]!, 'block', 3, true);
    }
  }
  const nodes = Float64Array.from(at), mass = Float64Array.from(kg);
  const beams: Beam[] = made.map((s, k) => strut(nodes, mass, s.a, s.b, s.area, MODEL, { ...STEEL, weak: 0.85 + 0.3 * scatter(k) }, s.skin));
  return { nodes, mass, beams, fixed, part, walls, slabs, cuts, top, block };
}

export class ArcologyCrash extends MegaCrash {
  /** May be changed while it stands, except to 'drop': the block is built with it. */
  trial: Trial;
  declare readonly hull: Arcology;
  /** The charge has gone off, at this step, here (m). */
  fired = 0;
  readonly charge = [0, 0, 0];

  constructor(core: Core, trial: Trial = 'stand', options: { collide?: boolean; rubble?: boolean } = {}) {
    const { collide = true, rubble = true } = options;
    const shape = arcology(trial === 'drop');
    const held = new Set(shape.fixed);
    super(core, shape, {
      model: MODEL, rest: n => held.has(n) ? FOOT : FOOT + 1 + 9 * scatter(n + 9000) ** 2,
      armOn: 'break', standing: true, rubble: ARCOLOGY_RUBBLE, collide, settle: rubble, width: k => WIDTH[shape.part[k]!], sail: k => sail(shape, k),
    });
    this.trial = 'stand';
    this.standUp(shape.block);
    this.trial = trial;
  }

  /** Sets off a charge: in the middle of the lowest storey, or at the foot of one corner. */
  fire(corner: boolean): void {
    const edge = HALF[0]! * BAY - 40;
    const at = [corner ? -edge : 60, 40, corner ? edge : 60] as const;
    this.blast(...at, corner ? CHARGE.corner : CHARGE.blast, REACH);
    this.charge.splice(0, 3, ...at);
    this.fired = this.tick + 1;
  }

  /** Demolition charges on every column and brace of one low storey. */
  demolish(): void { this.cut(this.hull.cuts); }

  protected override drive(): void {
    if (this.fired || this.tick * this.dt < 3) return;
    if (this.trial === 'blast' || this.trial === 'corner') this.fire(this.trial === 'corner');
    else if (this.trial === 'storey') { this.demolish(); this.fired = this.tick + 1; }
  }

  /** How far the top has come down, m. */
  get sag(): number {
    const n = this.hull.top * 3 + 1;
    return this.hull.nodes[n]! - this.pos[n]!;
  }
}
