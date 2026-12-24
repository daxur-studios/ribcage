/**
 * Purpose: a skyscraper 1.6 km tall and 200 m square, as about 250 joints and very long beams, that stands on
 * its foundations until its supports are cut.
 * Value: the second structure on mega-crash.ts: all it adds is its shape, its weights and where it is cut.
 * Notes: the model is 1/4 size. Floors are lumped into the joints. Cutting a beam is the only thing done to
 * it; what then leans, buckles or falls comes from the live beams. Figures for mass and steel are assumed.
 */

import type { Core } from './core.ts';
import { G, MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

export const SIDE = 200;
export const STOREYS = 20;
export const STOREY = 80;
export const HEIGHT = STOREYS * STOREY;
/** Joints around one level: three bays to a face. */
export const ROUND = 12;
const MASS = 2e9;
const MODEL = 4;
export const TOWER_DT = Math.sqrt(MODEL) / 60;
/** Column steel at the foot, m². It carries the tower at about a fifth of its yield. */
const COLUMN = 8;
const STEEL = { young: 2e11, yield: 0.005, break: 0.03 };
/** Height of the foundations above the ground, m. */
const FOOT = 3;
export const TOWER_RUBBLE: Rubble = { points: 257, cell: 20, bulk: 300, mound: 14, near: 3, slow: 4, calm: 12, rise: 1.5, clear: 10, dropped: 40, high: 60 };

export const at = (level: number, around: number): number => level * ROUND + ((around % ROUND) + ROUND) % ROUND;

/** Around the square, anticlockwise from the corner at (-x, -z). */
function plan(k: number): [number, number] {
  const side = Math.floor(k / 3), t = (k % 3) / 3, h = SIDE / 2;
  return side === 0 ? [-h + SIDE * t, -h] : side === 1 ? [h, -h + SIDE * t] : side === 2 ? [h - SIDE * t, h] : [-h, h - SIDE * t];
}

export function tower(): Structure {
  const count = (STOREYS + 1) * ROUND;
  const nodes = new Float64Array(count * 3), mass = new Float64Array(count);
  for (let i = 0; i <= STOREYS; i++) for (let k = 0; k < ROUND; k++) {
    const [x, z] = plan(k);
    nodes.set([x, FOOT + i * STOREY, z], at(i, k) * 3);
    mass[at(i, k)] = MASS / (STOREYS * ROUND);
  }
  const beams: Beam[] = [];
  const beam = (a: number, b: number, area: number, skin = false): void => {
    beams.push(strut(nodes, mass, a, b, area, MODEL, { ...STEEL, weak: 0.8 + 0.4 * scatter(beams.length) }, skin));
  };
  for (let i = 0; i <= STOREYS; i++) {
    /** Lighter steel higher up, where there is less to carry. */
    const steel = COLUMN * (0.3 + 0.7 * (1 - i / STOREYS));
    for (let k = 0; k < ROUND; k++) {
      if (i > 0) {
        beam(at(i, k), at(i, k + 1), steel * 0.4, true);
        if (k < ROUND / 2) beam(at(i, k), at(i, k + ROUND / 2), steel * 0.25);
        beam(at(i, k), at(i, k + 4), steel * 0.2);
      }
      if (i === STOREYS) continue;
      beam(at(i, k), at(i + 1, k), steel, true);
      beam(at(i, k), at(i + 1, k + 1), steel * 0.3);
      beam(at(i, k + 1), at(i + 1, k), steel * 0.3);
    }
  }
  return { nodes, mass, beams, fixed: Array.from({ length: ROUND }, (_, k) => at(0, k)) };
}

/** What a demolition or a blow can sever. */
export type Cut = 'side' | 'foot' | 'waist';

export class TowerCrash extends MegaCrash {
  constructor(core: Core, options: { collide?: boolean; rubble?: boolean } = {}) {
    const { collide = true, rubble = true } = options;
    const shape = tower();
    super(core, shape, { model: MODEL, rest: n => n < ROUND ? FOOT : FOOT + 12 * scatter(n + 9000) ** 3, armOn: 'break', standing: true, rubble: TOWER_RUBBLE, collide, settle: rubble,
      // The facade hangs on the twelve columns of each storey.
      sail: k => { const s = shape.beams[k]!; return s.b - s.a === ROUND ? 1.2 * SIDE / ROUND : 0; } });
    // It takes up its own weight before anyone looks.
    this.damp(3);
    for (let i = 0; i < 150; i++) this.step();
    this.tick = 0;
    this.damp(0.03);
  }

  /**
   * The beams each cut severs: columns and braces in one storey. `side` leaves only the face towards -x, so the
   * tower falls towards +x; `foot` takes the whole lowest storey; `waist` does as `side`, halfway up.
   */
  supports(cut: Cut): number[] {
    const storey = cut === 'waist' ? STOREYS / 2 : 0, { nodes, beams } = this.hull;
    const low = storey * ROUND, high = low + ROUND;
    return beams.flatMap((s, k) => {
      const a = Math.min(s.a, s.b), b = Math.max(s.a, s.b);
      if (a < low || a >= high || b < high) return [];
      const x = (nodes[a * 3]! + nodes[b * 3]!) / 2;
      return cut === 'foot' || x > 1 - SIDE / 2 ? [k] : [];
    });
  }

  /** The most a foundation column carries of its own yield, roughly: weight over steel. */
  get footStress(): number { return MASS * G / (ROUND * COLUMN * STEEL.young * STEEL.yield); }
}
