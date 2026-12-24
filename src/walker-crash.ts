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
export const GAIT = { cycle: 160, stride: 36, sway: 24, lift: 16 };
const CAP = 1.6e11, RATE = 0.4;
/** Legs in the order they step: back left, front left, back right, front right. [x sign, z sign] */
export const LEGS: readonly (readonly [number, number])[] = [[-1, 1], [1, 1], [-1, -1], [1, -1]];

export const WALKER_RUBBLE: Rubble = { points: 257, cell: 8, bulk: 300, mound: 20, near: 3, slow: 3, calm: 12, rise: 1.5, clear: 8, dropped: 30, high: 80 };

/** The hanging load and the block that balances it behind, kg; where the hook hangs, ahead of the middle and above ground. */
const LOAD = 8e6, COUNTER = 17e6, STEEL_NODE = 1e6;
export const HOOK = [200, 90, 0] as const;
/** Weight added to the hook each second when overloading it, as a share of the load. */
const OVERLOAD = 0.35;
/** A charge at a knee, kg of TNT, and how far it is felt, m. */
const CHARGE = 3e8, REACH = 120, HOUSE = 2e5;
/** The street it walks over: houses as [x, z, height], m. */
export const STREET: readonly (readonly [number, number, number])[] = [[-40, -14, 34], [-12, 16, 26], [40, -15, 28], [68, 14, 44], [120, -16, 38], [148, 15, 30], [200, -13, 46], [228, 16, 28]];

export type Part = 'deck' | 'thigh' | 'shin' | 'jib' | 'cable' | 'house';
const WIDTH: Record<Part, number> = { deck: 10, thigh: 20, shin: 20, jib: 3, cable: 2, house: 8 };
/** Width each part shows wind and water, m, drag coefficient included: about its outline from the side, shared among its beams. */
const SAIL: Record<Part, number> = { deck: 1, thigh: 3, shin: 3, jib: 1, cable: 0.5, house: 1.5 };
export interface Walker extends Structure {
  part: Part[];
  /** Six joints per hinge, hip then knee, leg by leg. */
  hinges: number[][];
  /** The two joints of each foot. */
  feet: [number, number][];
  deck: number[];
  /** The load's joint, and the counterweight's. */
  hook: number;
  counter: number;
  /** Per leg: the beams that hold its shin below the knee, and a knee joint. */
  legs: { sever: number[]; knee: number }[];
  /** Eight joints per house: the four on the ground, then the four of the roof. */
  houses: number[][];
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

  const hinges: number[][] = [], feet: [number, number][] = [], legs: Walker['legs'] = [];
  for (const [sx, sz] of LEGS) {
    const x = sx * LONG, z = sz * ACROSS;
    // Knees halfway down, the front pair bent back and the rear pair forward, so the weight stays centred.
    const bend = Math.sqrt(THIGH * THIGH - (HIP - FOOT) * (HIP - FOOT) / 4);
    const hip = [x, HIP] as const, knee = [x - sx * bend, (HIP + FOOT) / 2] as const, foot = [x, FOOT] as const;
    /** A leg section: two joints on the axis at each end, and two off it halfway. */
    const link = (from: readonly [number, number], to: readonly [number, number], kind: Part): { top: number[]; mid: number[]; end: number[]; arm: number } => {
      const mx = (from[0] + to[0]) / 2, my = (from[1] + to[1]) / 2, dx = to[0] - from[0], dy = to[1] - from[1], l = Math.sqrt(dx * dx + dy * dy);
      const ox = -dy / l * WIDE, oy = dx / l * WIDE;
      const top = [node(from[0], from[1], z - WIDE / 2, LINK), node(from[0], from[1], z + WIDE / 2, LINK)];
      const mid = [node(mx + ox, my + oy, z, LINK), node(mx - ox, my - oy, z, LINK)];
      const end = [node(to[0], to[1], z - WIDE / 2, LINK), node(to[0], to[1], z + WIDE / 2, LINK)];
      truss([...top, ...mid, ...end], kind, 14);
      return { top, mid, end, arm: mid[0]! };
    };
    const thigh = link(hip, knee, 'thigh'), shin = link(knee, foot, 'shin');
    const a = grid.get(`${x},${HIP},${z - WIDE / 2}`)!, b = grid.get(`${x},${HIP},${z + WIDE / 2}`)!;
    // The deck's arm for a hip is the joint straight above it.
    const up = grid.get(`${x},${HIP + 40},${z - WIDE / 2}`)!;
    hinges.push([a, b, up, thigh.top[0]!, thigh.top[1]!, thigh.arm]);
    hinges.push([thigh.end[0]!, thigh.end[1]!, thigh.arm, shin.top[0]!, shin.top[1]!, shin.arm]);
    feet.push([shin.end[0]!, shin.end[1]!]);
    const above = new Set(shin.top), below = new Set([...shin.mid, ...shin.end]);
    const sever = made.flatMap(({ a, b }, k) => (above.has(a) && below.has(b)) || (above.has(b) && below.has(a)) ? [k] : []);
    legs.push({ sever, knee: shin.top[0]! });
  }

  // The crane: a mast on the deck, a jib out over the front with the load hung from it, and a counterweight behind.
  const join = (a: number, b: number, kind: Part, area: number): void => { part.push(kind); made.push({ a, b, area, skin: true }); };
  const top = (x: number, z: number): number => grid.get(`${x},${HIP + 40},${z}`)!;
  const apex = [-25, 25].map(z => node(0, 300, z, STEEL_NODE));
  const jib = [-20, 20].map(z => node(110, 250, z, STEEL_NODE));
  const tip = node(HOOK[0], 250, 0, 2 * STEEL_NODE);
  const back = node(-120, 240, 0, COUNTER);
  const hook = node(HOOK[0], HOOK[1], HOOK[2], LOAD);
  join(apex[0]!, apex[1]!, 'jib', 4);
  join(jib[0]!, jib[1]!, 'jib', 4);
  for (let side = 0; side < 2; side++) {
    const z = side ? inner : -inner, a = apex[side]!, j = jib[side]!;
    for (const x of [-LONG, 0, LONG]) join(a, top(x, z), 'jib', 6);
    for (const to of [a, top(LONG, z), top(0, z), tip]) join(j, to, 'jib', 5);
    join(j, top(LONG, -z), 'jib', 2);
    join(tip, a, 'jib', 5);
    join(tip, top(LONG, z), 'jib', 5);
    for (const to of [a, top(-LONG, z), top(0, z), top(-LONG, -z)]) join(back, to, 'jib', 6);
  }
  join(tip, hook, 'cable', 4);

  // Houses on their own foundations, in the street between the legs.
  const houses: number[][] = [], fixed: number[] = [];
  for (const [x, z, high] of STREET) {
    const ids: number[] = [];
    for (const y of [3, high]) for (const [dx, dz] of [[-10, -10], [10, -10], [10, 10], [-10, 10]] as const) ids.push(node(x + dx, y, z + dz, HOUSE));
    fixed.push(...ids.slice(0, 4));
    for (let i = 0; i < 8; i++) for (let j = Math.max(i + 1, 4); j < 8; j++) join(ids[i]!, ids[j]!, 'house', 0.3);
    houses.push(ids);
  }

  const nodes = Float64Array.from(at), mass = Float64Array.from(kg);
  const beams: Beam[] = made.map((s, k) => strut(nodes, mass, s.a, s.b, s.area, MODEL, { ...STEEL, weak: 0.85 + 0.3 * scatter(k) }, s.skin));
  return { nodes, mass, beams, part, hinges, feet, deck, hook, counter: back, legs, houses, fixed };
}

const smooth = (t: number): number => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };

export class WalkerCrash extends MegaCrash {
  declare readonly hull: Walker;
  walking = false;
  /** Seconds walked. */
  clock = 0;
  /** Weight is being added to the hook until something gives. */
  overloading = false;

  constructor(core: Core) {
    const shape = walker();
    const small = new Set(shape.houses.flat());
    super(core, shape, {
      model: MODEL, rest: n => small.has(n) ? 3 : n === shape.hook ? 14 : FOOT, armOn: 'break', standing: true,
      rubble: WALKER_RUBBLE, collide: true, settle: true, width: k => WIDTH[shape.part[k]!], sail: k => SAIL[shape.part[k]!],
    });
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

  /** Severs leg `leg` just below the knee. */
  cutLeg(leg: number): void { this.cut(this.hull.legs[leg]!.sever); }

  /** An explosion at the knee of leg `leg`. */
  blastKnee(leg: number): void {
    const n = this.hull.legs[leg]!.knee * 3;
    this.blast(this.pos[n]!, this.pos[n + 1]!, this.pos[n + 2]! + 12, CHARGE, REACH);
  }

  protected override drive(): void {
    if (this.overloading) this.pile([this.hull.hook], OVERLOAD);
    if (!this.walking) return;
    this.clock += this.dt;
    this.#aim();
  }
}
