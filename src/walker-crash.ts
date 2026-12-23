/**
 * Purpose: a four-legged sky crane walker about 200 m tall, on the shared megastructure module. Its legs are beam
 * trusses joined by powered hinges, and it walks by setting their angles: nothing is slid along or animated.
 * Value: a structure that moves under its own power and falls, by the same physics, if it overbalances.
 * Notes: the gait is a crawl, one foot at a time, shifting the body fore or aft first so its weight stays over
 * the other three. Hinges turn about z only, so it walks in a straight line along x. Sizes and masses assumed.
 */

import { CommandBatch, JOINT_SERVO } from './commands.ts';
import type { Core } from './core.ts';
import { atan2, hypot3 } from './det-math.ts';
import { MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

const MODEL = 4;
export const WALKER_DT = Math.sqrt(MODEL) / 60;
const STEEL = { young: 200e9, yield: 2e-3, break: 0.02 };
/** Hip height, thigh and shin length, half the distance between hips along (x) and across (z), foot radius, m. */
export const HIP = 170, THIGH = 100, SHIN = 100, LONG = 80, ACROSS = 70, FOOT = 6;
const WIDE = 30, DECK = 3e6, LINK = 1.5e6;
/** One full cycle of four steps s, how far it goes m, how far the body sways m, how high a foot lifts m. */
export const GAIT = { cycle: 128, stride: 36, sway: 24, lift: 16 };
const CAP = 1.6e11, RATE = 0.4;
/** Legs in the order they step: back left, front left, back right, front right. [x sign, z sign] */
export const LEGS: readonly (readonly [number, number])[] = [[-1, 1], [1, 1], [-1, -1], [1, -1]];

export const WALKER_RUBBLE: Rubble = { points: 257, cell: 8, bulk: 300, mound: 20, near: 3, slow: 3, calm: 12, rise: 1.5, clear: 8, dropped: 30, high: 80 };

export type Part = 'deck' | 'thigh' | 'shin';
export interface Walker extends Structure {
  part: Part[];
  /** Six joints per hinge, hip then knee, leg by leg. */
  hinges: number[][];
  /** The two joints of each foot. */
  feet: [number, number][];
  deck: number[];
}

export function walker(): Walker {
  const at: number[] = [], kg: number[] = [], part: Part[] = [];
  const made: { a: number; b: number; area: number; skin: boolean }[] = [];
  const node = (x: number, y: number, z: number, mass: number): number => {
    at.push(x, y, z);
    return kg.push(mass) - 1;
  };
  const truss = (ids: readonly number[], kind: Part, area: number, reach = Infinity): void => {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]!, b = ids[j]!;
      if (hypot3(at[a * 3]! - at[b * 3]!, at[a * 3 + 1]! - at[b * 3 + 1]!, at[a * 3 + 2]! - at[b * 3 + 2]!) > reach) continue;
      part.push(kind);
      made.push({ a, b, area, skin: true });
    }
  };

  const deck: number[] = [], grid = new Map<string, number>();
  const out = ACROSS + WIDE / 2, inner = ACROSS - WIDE / 2;
  for (const y of [HIP, HIP + 40]) for (const x of [-LONG, 0, LONG]) for (const z of [-out, -inner, inner, out]) {
    const n = node(x, y, z, DECK);
    deck.push(n);
    grid.set(`${x},${y},${z}`, n);
  }
  truss(deck, 'deck', 10, 150);

  const hinges: number[][] = [], feet: [number, number][] = [];
  for (const [sx, sz] of LEGS) {
    const x = sx * LONG, z = sz * ACROSS;
    // Knees halfway down, the front pair bent back and the rear pair forward, so the weight stays centred.
    const bend = Math.sqrt(THIGH * THIGH - (HIP - FOOT) * (HIP - FOOT) / 4);
    const hip = [x, HIP] as const, knee = [x - sx * bend, (HIP + FOOT) / 2] as const, foot = [x, FOOT] as const;
    /** A leg section: two joints on the axis at each end, and two off it halfway. */
    const link = (from: readonly [number, number], to: readonly [number, number], kind: Part): { top: number[]; end: number[]; arm: number } => {
      const mx = (from[0] + to[0]) / 2, my = (from[1] + to[1]) / 2, dx = to[0] - from[0], dy = to[1] - from[1], l = Math.sqrt(dx * dx + dy * dy);
      const ox = -dy / l * WIDE, oy = dx / l * WIDE;
      const top = [node(from[0], from[1], z - WIDE / 2, LINK), node(from[0], from[1], z + WIDE / 2, LINK)];
      const mid = [node(mx + ox, my + oy, z, LINK), node(mx - ox, my - oy, z, LINK)];
      const end = [node(to[0], to[1], z - WIDE / 2, LINK), node(to[0], to[1], z + WIDE / 2, LINK)];
      truss([...top, ...mid, ...end], kind, 14);
      return { top, end, arm: mid[0]! };
    };
    const thigh = link(hip, knee, 'thigh'), shin = link(knee, foot, 'shin');
    const a = grid.get(`${x},${HIP},${z - WIDE / 2}`)!, b = grid.get(`${x},${HIP},${z + WIDE / 2}`)!;
    // The deck's arm for a hip is the joint straight above it.
    const up = grid.get(`${x},${HIP + 40},${z - WIDE / 2}`)!;
    hinges.push([a, b, up, thigh.top[0]!, thigh.top[1]!, thigh.arm]);
    hinges.push([thigh.end[0]!, thigh.end[1]!, thigh.arm, shin.top[0]!, shin.top[1]!, shin.arm]);
    feet.push([shin.end[0]!, shin.end[1]!]);
  }

  const nodes = Float64Array.from(at), mass = Float64Array.from(kg);
  const beams: Beam[] = made.map((s, k) => strut(nodes, mass, s.a, s.b, s.area, MODEL, { ...STEEL, weak: 0.85 + 0.3 * scatter(k) }, s.skin));
  return { nodes, mass, beams, part, hinges, feet, deck };
}

const smooth = (t: number): number => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };

export class WalkerCrash extends MegaCrash {
  declare readonly hull: Walker;
  walking = false;
  /** Seconds walked. */
  clock = 0;

  constructor(core: Core) {
    const shape = walker();
    super(core, shape, { model: MODEL, rest: () => FOOT, armOn: 'break', standing: true, rubble: WALKER_RUBBLE, settle: true });
    const b = new CommandBatch();
    for (const h of shape.hinges) b.addJoint(h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!);
    const { rejected } = this.world.apply(b);
    if (rejected) throw new Error(`the hinges were refused: ${rejected}`);
    this.#aim();
    this.damp(1);
    for (let i = 0; i < 300; i++) this.step();
    this.tick = 0;
    this.damp(0.05);
  }

  /** How far the middle of the deck has gone along x, m. */
  get walked(): number {
    return this.hull.deck.reduce((a, n) => a + this.pos[n * 3]!, 0) / this.hull.deck.length;
  }

  /** Where each foot and the body should be, after `clock` seconds of walking. */
  plan(): { body: number; feet: [number, number][] } {
    const { cycle, stride, sway, lift } = GAIT, quarter = cycle / 4;
    const t = this.clock, n = Math.floor(t / quarter), u = t / quarter - n;
    // Each quarter: sway the body clear of the leg that is next, then swing it.
    const side = (q: number): number => LEGS[q % 4]![0] < 0 ? sway : -sway;
    const from = t < quarter ? 0 : side(n + 3);
    const body = stride * t / cycle + from + (side(n) - from) * smooth(u / 0.5);
    const feet = LEGS.map(([sx], leg): [number, number] => {
      const done = Math.floor((n + 3 - leg) / 4), swinging = n % 4 === leg ? (u - 0.5) / 0.5 : 0;
      const along = smooth(swinging);
      const up = swinging > 0 && swinging < 1 ? lift * Math.min(1, 4 * swinging * (1 - swinging) * 1.5) : 0;
      return [sx * LONG + stride * (done + along), FOOT + up];
    });
    return { body, feet };
  }

  /** Sets every hinge toward the angles that put the feet where the plan has them. */
  #aim(): void {
    const { body, feet } = this.plan(), b = new CommandBatch(), m = MODEL;
    LEGS.forEach(([sx], leg) => {
      const pose = (hx: number, fx: number, fy: number): [number, number] => {
        const dx = fx - hx, dy = fy - HIP;
        const d = Math.max(Math.abs(THIGH - SHIN) + 1, Math.min(THIGH + SHIN - 0.5, Math.sqrt(dx * dx + dy * dy)));
        // The thigh is the line to the foot turned by the hip's opening angle: clockwise for a knee behind,
        // anticlockwise for one ahead.
        const c = (THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d), t = sx * Math.sqrt(1 - c * c);
        const ux = dx / Math.sqrt(dx * dx + dy * dy), uy = dy / Math.sqrt(dx * dx + dy * dy);
        const tx = ux * c + uy * t, ty = uy * c - ux * t;
        const thigh = atan2(ty, tx), shin = atan2(dy - THIGH * ty, dx - THIGH * tx);
        return [thigh, shin];
      };
      const built = pose(sx * LONG, sx * LONG, FOOT), now = pose(sx * LONG + body, feet[leg]![0], feet[leg]![1]);
      const hip = now[0] - built[0], knee = now[1] - built[1] - hip;
      b.setJointTarget(leg * 2, JOINT_SERVO, hip, RATE * Math.sqrt(m), CAP / m);
      b.setJointTarget(leg * 2 + 1, JOINT_SERVO, knee, RATE * Math.sqrt(m), CAP / m);
    });
    this.world.apply(b);
  }

  protected override drive(): void {
    if (!this.walking) return;
    this.clock += this.dt;
    this.#aim();
  }
}
