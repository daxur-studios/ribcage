/**
 * Purpose: the loose contents of a breaking colony: water that flows inside it, soil, and air. What escapes
 * flies as lumps that keep their mass and momentum, lands on hull or ground, and there runs or piles up.
 * Value: tests one way to carry materials from a wreck to a world, with every kilogram accounted for.
 * Notes: contents weigh on the hull's joints, and lumps push what they hit. Lumps never touch each other. Inside, water is
 * a depth on each of 12,288 squares and feels the hull's own motion (spin, falls, blows), but not Coriolis forces.
 * Air is only a total that leaks: it pushes on nothing. Freezing time and the lumps' scatter are assumed.
 */

import { AROUND, CELL, ColonyCrash, DT, GROUND_CELL, GROUND_N, LENGTH, RADIUS, RINGS, SOIL, isWindow, joint, scatter, type CrashOptions } from './colony-crash.ts';
import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { hypot3 } from './det-math.ts';

/** Squares each way in one hull cell. The colony page draws its plates on the same squares, in the same order. */
export const FINE = 4;
const PER = FINE * FINE;
/** Hull cells, without the end caps, and squares in all. */
const CELLS = (RINGS - 1) * AROUND;
export const SQUARES = CELLS * PER;
const LONG = CELL / FINE, WIDE = 2 * Math.PI * RADIUS / AROUND / FINE, AREA = LONG * WIDE;

const WATER = 1000, DIRT = 1600, ICE = 550; // kg/m³; ice as loose blocks
/** Height of the wall between land and window, and of the land beside it above the valley floor, m. */
const WALL = 150, SLOPE = 90;
/** Most lumps in flight at once. With none free, contents stay where they are. */
export const LUMPS = 16384;
/** Least water in a new lump, as a depth on its square, m: while there is room, and once half the lumps are used. */
const POUR = 4, POUR_FULL = 12;
/** Freezing in vacuum: seconds for most of a lump to turn (assumed), and the share that boils off to freeze the rest (from the latent heats, from 15 °C). */
const FREEZE = 300, BOIL = 0.14;
/** Seconds over which the hull's motion is averaged, and the pull off the floor that lifts things, m/s². */
const FEEL = 0.5, LIFT = -0.3;
/** Choked air flow through a hole at one atmosphere, kg/s per m². */
const CHOKED = 237;
/** Air inside, kg. */
export const AIR = 1.2 * Math.PI * RADIUS * RADIUS * LENGTH;
/** Side of the boxes used to find hull near a lump, m. */
const BOX = 2000;
/** Steps between updates of water on the ground. */
const EVERY = 8;
const EDGE = GROUND_CELL * (GROUND_N - 1) / 2;

export type Place = 'orbit' | 'moon';
export interface SpillOptions extends Omit<CrashOptions, 'contents' | 'gravity' | 'relief'> {
  place: Place;
  /** Mean depth of water over the land, m. */
  water?: number;
}

/** Where all of one material is, kg. */
export interface Tally { aboard: number; flying: number; ground: number; vapour: number; gone: number }

/** Bowls in the lunar ground: centre, radius and depth, m. */
const CRATERS = [[7000, 9000, 13_000, 650], [-15_000, -9000, 8000, 420], [24_000, -14_000, 9000, 480], [-24_000, 17_000, 7000, 350], [34_000, 24_000, 10_000, 500], [-38_000, -22_000, 11_000, 500]] as const;
export function moonGround(x: number, z: number): number {
  let h = 0;
  for (const [cx, cz, r, d] of CRATERS) {
    const q = ((x - cx) ** 2 + (z - cz) ** 2) / (r * r);
    if (q < 1) h -= d * (1 - q) * (1 - q * 0.3);
  }
  return h;
}

/** Neighbouring square further along and further around, or -1. */
const ALONG = new Int32Array(SQUARES), ROUND = new Int32Array(SQUARES);
/** Lowest height water must reach to cross to them, m, above the hull. */
const SILL = new Float64Array(SQUARES * 2);
const LAND = new Uint8Array(SQUARES);
/** Height of the land inside, m. */
export const BED = new Float64Array(SQUARES);
/** Shares of the four corner joints at each square of a cell. */
const SHARE = Float64Array.from({ length: PER * 4 }, (_, n) => {
  const k = n >> 2, u = (Math.floor(k / FINE) + 0.5) / FINE, v = (k % FINE + 0.5) / FINE;
  return [(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v][n & 3]!;
});
/** The four joints round each hull cell. */
export const CORNERS = new Int32Array(CELLS * 4);
const square = (u: number, v: number): number => {
  const w = (v + AROUND * FINE) % (AROUND * FINE);
  return (Math.floor(u / FINE) * AROUND + Math.floor(w / FINE)) * PER + u % FINE * FINE + w % FINE;
};
for (let c = 0; c < CELLS; c++) {
  const i = Math.floor(c / AROUND), j = c % AROUND;
  CORNERS.set([joint(i, j), joint(i + 1, j), joint(i + 1, j + 1), joint(i, j + 1)], c * 4);
}
for (let u = 0; u < (RINGS - 1) * FINE; u++) for (let v = 0; v < AROUND * FINE; v++) {
  const f = square(u, v), strip = 4 * FINE, across = Math.abs((v % strip + 0.5) / strip * 2 - 1);
  LAND[f] = isWindow(Math.floor(v / FINE)) ? 0 : 1;
  BED[f] = LAND[f] ? SLOPE * across * Math.sqrt(across) + 12 * scatter(Math.floor(u / 6) * 7 + Math.floor(v / strip)) : 0;
}
for (let u = 0; u < (RINGS - 1) * FINE; u++) for (let v = 0; v < AROUND * FINE; v++) {
  const f = square(u, v);
  ALONG[f] = u + 1 < (RINGS - 1) * FINE ? square(u + 1, v) : -1;
  ROUND[f] = square(u, v + 1);
  [ALONG[f]!, ROUND[f]!].forEach((g, d) => { if (g >= 0) SILL[f * 2 + d] = LAND[f] === LAND[g] ? Math.max(BED[f]!, BED[g]!) : WALL; });
}

/** Lakes with one level in all three valleys, `mean` m deep over the land. */
function lakes(mean: number): Float64Array {
  const land = LAND.reduce((a, v) => a + v, 0);
  const fill = (level: number): Float64Array => BED.map((b, f) => LAND[f] ? Math.max(0, level - b) : 0);
  let low = 0, high = WALL + mean;
  for (let i = 0; i < 50; i++) { const mid = (low + high) / 2; if (fill(mid).reduce((a, d) => a + d, 0) < mean * land) low = mid; else high = mid; }
  return fill(high);
}

/** Puts kg on each square onto the joints around it. */
function onJoints(joints: number, ...loads: Float64Array[]): Float64Array {
  const out = new Float64Array(joints);
  for (let f = 0; f < SQUARES; f++) {
    let kg = 0;
    for (const l of loads) kg += l[f]!;
    if (kg > 0) for (let q = 0; q < 4; q++) out[CORNERS[Math.floor(f / PER) * 4 + q]!]! += kg * SHARE[f % PER * 4 + q]!;
  }
  return out;
}

export class ColonySpill {
  readonly crash: ColonyCrash;
  readonly place: Place;
  /** On each square inside: kg of each material. */
  readonly water: Float64Array;
  readonly ice = new Float64Array(SQUARES);
  readonly soil: Float64Array;
  /** Water that has run off the edge of each square into a hole, not yet let go, kg. */
  readonly spilt = new Float64Array(SQUARES);
  /** 1 where the hull has a hole. */
  readonly open = new Uint8Array(SQUARES);
  openCount = 0;
  /** Air still inside, kg. */
  air = AIR;

  /** Lumps in flight: `flying` of them, packed at the front. Position (m), velocity (m/s), age (s) and kg of each material. */
  flying = 0;
  readonly at = new Float64Array(LUMPS * 3);
  readonly speed = new Float64Array(LUMPS * 3);
  readonly age = new Float32Array(LUMPS);
  /** Keeps a lump's look when it moves in the list. */
  readonly seed = new Float32Array(LUMPS);
  readonly lumpWater = new Float64Array(LUMPS);
  readonly lumpIce = new Float64Array(LUMPS);
  readonly lumpSoil = new Float64Array(LUMPS);
  #born = 0;

  /** On the ground: water depth (m) and kg of soil and ice, at each point of the crash's rubble grid. */
  readonly pool: Float64Array;
  readonly heapSoil: Float64Array;
  readonly heapIce: Float64Array;
  poolTick = 0;
  readonly #east: Float64Array;
  readonly #south: Float64Array;
  /** The wet part of the ground: first and last column and row. */
  #wet = [GROUND_N, -1, GROUND_N, -1];
  readonly #gone = { water: 0, soil: 0 };
  #vapour = 0;

  /** Per hull cell: broken beams beside it, averaged velocity and acceleration, and what a thing on its floor feels: along, around, and into the floor. */
  readonly #hurt = new Uint8Array(CELLS);
  readonly #v = new Float64Array(CELLS * 3);
  readonly #a = new Float64Array(CELLS * 3);
  readonly felt = new Float64Array(CELLS * 3);
  readonly #out = new Float64Array(CELLS * 3);
  /** Middle of each cell, now and a step ago. */
  readonly #mid = new Float64Array(CELLS * 3);
  readonly #mid0 = new Float64Array(CELLS * 3);
  readonly #flow = new Float64Array(SQUARES * 2);
  readonly #wait = new Float32Array(SQUARES);
  /** Speed of each square of floor, m/s, and the pushes the contents give the joints, kg m/s. */
  readonly #floor = new Float64Array(SQUARES * 3);
  readonly #push: Float64Array;
  readonly #beside: [number, number][][];
  readonly #boxes = new Map<number, number[]>();
  /** Steps left in which a change of speed is the drop's own: the engine spreads one push over a step, so it shows in two. */
  #pushed = 0;
  #seen = 0;

  constructor(core: Core, options: SpillOptions) {
    const { place, water = 20, ...rest } = options;
    this.place = place;
    this.water = lakes(water).map(d => d * AREA * WATER);
    this.soil = Float64Array.from(LAND, l => l * SOIL * AREA);
    const joints = RINGS * AROUND + 2, soil = onJoints(joints, this.soil);
    this.#push = new Float64Array(joints * 3);
    this.crash = new ColonyCrash(core, {
      // The crash code always has ground at zero, so an orbit is far above it.
      ...(place === 'orbit' && { height: 200_000 }), ...rest, contents: { cargo: onJoints(joints, this.soil, this.water), soil },
      ...(place === 'moon' ? { gravity: 1.62, relief: moonGround, collide: true, rubble: true } : { collide: false, rubble: false }),
    });
    const n = this.crash.ground ? GROUND_N * GROUND_N : 0;
    [this.pool, this.heapSoil, this.heapIce, this.#east, this.#south] = [0, 1, 2, 3, 4].map(() => new Float64Array(n)) as [Float64Array, Float64Array, Float64Array, Float64Array, Float64Array];

    const { beams } = this.crash.hull, pairs = new Map<string, number>();
    const key = (a: number, b: number): string => a < b ? `${a},${b}` : `${b},${a}`;
    beams.forEach((b, k) => pairs.set(key(b.a, b.b), k));
    this.#beside = beams.map(() => []);
    for (let c = 0; c < CELLS; c++) [[0, 1], [1, 2], [2, 3], [0, 3], [0, 2], [1, 3]].forEach(([p, q], side) => {
      const k = pairs.get(key(CORNERS[c * 4 + p!]!, CORNERS[c * 4 + q!]!));
      if (k !== undefined) this.#beside[k]!.push([c, side]);
    });
    this.#feel(true);
  }

  /** Time one step covers, s. */
  get dt(): number { return DT; }
  /** Depth of water on square `f`, m. */
  depth(f: number): number { return this.water[f]! / (AREA * WATER); }
  /** Which way is out through the floor of each cell. */
  get outward(): Float64Array { return this.#out; }

  get time(): number { return this.crash.tick * DT; }

  /** Lets the colony fall, already moving at this speed, m/s. Its contents move with it: nothing aboard feels a jerk. */
  drop(down = 0, forward = 0): void {
    if (this.crash.falling) return;
    this.crash.drop(down, forward);
    this.#pushed = 2;
    for (let n = 0; n < this.flying; n++) { this.speed[n * 3]! += forward; this.speed[n * 3 + 1]! -= down; }
  }

  step(): void {
    // Motors on a torn hull would drive its pieces apart for ever.
    if (this.crash.brokenCount > 20) this.crash.target = null;
    this.crash.step();
    this.#feel(false);
    this.#tear();
    if (this.crash.brokenCount || this.crash.falling) this.#inside();
    this.#release();
    this.#fly();
    if (this.crash.ground && this.crash.tick % EVERY === 0) this.#run();
    this.#shove();
    this.crash.carry(onJoints(this.crash.hull.mass.length, this.water, this.spilt, this.ice, this.soil));
    this.air -= Math.min(this.air, CHOKED * this.openCount * AREA * this.air / AIR * DT);
  }

  /** What the floor of each cell does, and so what lies on it feels. */
  #feel(first: boolean): void {
    const { pos: p, was: w, falling, gravity } = this.crash, blend = first ? 1 : DT / FEEL, steady = first || this.#pushed > 0;
    if (this.#pushed) this.#pushed--;
    for (let c = 0; c < CELLS; c++) {
      const [a, b, d, e] = [0, 1, 2, 3].map(q => CORNERS[c * 4 + q]! * 3) as [number, number, number, number], o = c * 3;
      const g = [0, 0, 0], x = [0, 0, 0], y = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        this.#mid[o + k] = (p[a + k]! + p[b + k]! + p[d + k]! + p[e + k]!) / 4;
        this.#mid0[o + k] = (w[a + k]! + w[b + k]! + w[d + k]! + w[e + k]!) / 4;
        const v = (this.#mid[o + k]! - this.#mid0[o + k]!) / DT;
        this.#a[o + k]! += steady ? 0 : ((v - this.#v[o + k]!) / DT - this.#a[o + k]!) * blend;
        this.#v[o + k] = v;
        g[k] = (k === 1 && falling ? -gravity : 0) - this.#a[o + k]!;
        x[k] = p[b + k]! + p[d + k]! - p[a + k]! - p[e + k]!;
        y[k] = p[d + k]! + p[e + k]! - p[a + k]! - p[b + k]!;
      }
      // Out through the floor. The joints turn from y to z with `around`, so along × around points inwards.
      const n = [y[1]! * x[2]! - y[2]! * x[1]!, y[2]! * x[0]! - y[0]! * x[2]!, y[0]! * x[1]! - y[1]! * x[0]!];
      const dot = (q: number[]): number => (q[0]! * g[0]! + q[1]! * g[1]! + q[2]! * g[2]!) / (hypot3(q[0]!, q[1]!, q[2]!) || 1);
      const size = hypot3(n[0]!, n[1]!, n[2]!) || 1;
      this.felt[o] = dot(x); this.felt[o + 1] = dot(y); this.felt[o + 2] = dot(n);
      for (let k = 0; k < 3; k++) this.#out[o + k] = n[k]! / size;
    }
  }

  /** Pushes the joints around square `f` by kg m/s. */
  #kick(f: number, x: number, y: number, z: number): void {
    for (let q = 0; q < 4; q++) {
      const o = CORNERS[Math.floor(f / PER) * 4 + q]! * 3, share = SHARE[f % PER * 4 + q]!;
      this.#push[o]! += x * share; this.#push[o + 1]! += y * share; this.#push[o + 2]! += z * share;
    }
  }

  #shove(): void {
    const b = new CommandBatch(), p = this.#push;
    for (let n = 0; n < p.length / 3; n++) if (!this.crash.settled[n] && (p[n * 3] || p[n * 3 + 1] || p[n * 3 + 2])) b.addForce(n, p[n * 3]! / DT, p[n * 3 + 1]! / DT, p[n * 3 + 2]! / DT);
    p.fill(0);
    this.crash.world.apply(b);
  }

  /** Finds how fast each square of floor moves. */
  #pace(): void {
    const { pos: p, was: w } = this.crash, out = this.#floor;
    for (let f = 0; f < SQUARES; f++) for (let k = 0; k < 3; k++) {
      let v = 0;
      for (let q = 0; q < 4; q++) { const o = CORNERS[(f >> 4) * 4 + q]! * 3 + k; v += SHARE[(f & 15) * 4 + q]! * (p[o]! - w[o]!); }
      out[f * 3 + k] = v / DT;
    }
  }

  #hole(f: number): void { if (!this.open[f]) { this.open[f] = 1; this.openCount++; } }

  /** Opens the hull beside beams that broke, and wherever it is pulled apart. */
  #tear(): void {
    const { fresh, pos, hull, settled } = this.crash;
    for (const n of fresh) for (const [c, side] of this.#beside[n]!) {
      if (this.#hurt[c] === 255) continue;
      const all = ++this.#hurt[c]! >= 5;
      for (let k = 0; k < PER; k++) {
        const u = Math.floor(k / FINE), v = k % FINE;
        if (all || [v, FINE - 1 - u, FINE - 1 - v, u, Math.abs(u - v), Math.abs(u + v - FINE + 1)][side] === 0) this.#hole(c * PER + k);
      }
    }
    if (this.crash.brokenCount === this.#seen && !this.crash.impact) return;
    this.#seen = this.crash.brokenCount;
    const far = (o: Float64Array, a: number, b: number): number => hypot3(o[a * 3]! - o[b * 3]!, o[a * 3 + 1]! - o[b * 3 + 1]!, o[a * 3 + 2]! - o[b * 3 + 2]!);
    for (let c = 0; c < CELLS; c++) {
      if (this.#hurt[c] === 255) continue;
      const q = CORNERS.subarray(c * 4, c * 4 + 4);
      const apart = [[0, 1], [1, 2], [2, 3], [0, 3], [0, 2], [1, 3]].some(([a, b]) => far(pos, q[a!]!, q[b!]!) > 1.2 * far(hull.nodes, q[a!]!, q[b!]!));
      if (!apart && !q.some(n => settled[n])) continue;
      for (let k = 0; k < PER; k++) this.#hole(c * PER + k);
      this.#hurt[c] = 255; // nothing left to open
    }
  }

  /** Water inside runs by its level and by the way the hull moves. A hole is a drop with no floor. */
  #inside(): void {
    const { water, open, felt } = this, q = this.#flow, unit = 1 / (AREA * WATER), pace = this.#floor;
    this.#pace();
    for (let f = 0; f < SQUARES; f++) for (let d = 0; d < 2; d++) {
      const g = d ? ROUND[f]! : ALONG[f]!, o = f * 2 + d;
      if (g < 0) continue;
      // What lies over a hole waits to be let go: nothing runs out of it.
      const here = open[f] ? 0 : water[f]! * unit, there = open[g] ? 0 : water[g]! * unit;
      if ((here < 0.01 && there < 0.01) || (open[f] && open[g])) { q[o] = 0; continue; }
      const c = Math.floor(f / PER) * 3, e = Math.floor(g / PER) * 3;
      const down = Math.min(40, (felt[c + 2]! + felt[e + 2]!) / 2), pull = (felt[c + d]! + felt[e + d]!) / 2;
      if (down <= 0) { q[o] = 0; continue; }
      const top = open[f] ? -Infinity : BED[f]! + here, other = open[g] ? -Infinity : BED[g]! + there;
      const sill = open[f] ? BED[g]! : open[g] ? BED[f]! : SILL[o]!, deep = Math.max(top, other) - sill;
      if (deep <= 0.01) { q[o] = 0; continue; }
      const drop = Math.max(top, sill) - Math.max(other, sill), long = d ? WIDE : LONG;
      const limit = deep * Math.sqrt(down * deep) * 2;
      q[o] = Math.max(-limit, Math.min(limit, (q[o]! + DT * deep * (down * drop / long + Math.max(-40, Math.min(40, pull)))) / (1 + 0.02 * DT)));
    }
    // No square gives more than it has.
    const wants = new Float64Array(SQUARES), kg = (o: number): number => q[o]! * DT * WATER * (o & 1 ? LONG : WIDE);
    for (let o = 0; o < q.length; o++) if (q[o]) { const f = o >> 1, m = kg(o); wants[m > 0 ? f : o & 1 ? ROUND[f]! : ALONG[f]!]! += Math.abs(m); }
    for (let f = 0; f < SQUARES; f++) wants[f] = wants[f]! > water[f]! ? water[f]! / wants[f]! : 1;
    for (let o = 0; o < q.length; o++) if (q[o]) {
      const f = o >> 1, g = o & 1 ? ROUND[f]! : ALONG[f]!, part = wants[q[o]! > 0 ? f : g]!, m = kg(o) * part;
      q[o]! *= part;
      const from = m > 0 ? f : g, to = m > 0 ? g : f, kg2 = Math.abs(m);
      water[from]! -= kg2;
      if (open[to]) { this.spilt[from]! += kg2; continue; }
      water[to]! += kg2;
      // It arrives with the speed it had where it came from, and the hull there takes up the difference.
      const a = from * 3, b = to * 3;
      this.#kick(to, kg2 * (pace[a]! - pace[b]!), kg2 * (pace[a + 1]! - pace[b + 1]!), kg2 * (pace[a + 2]! - pace[b + 2]!));
    }
    for (let f = 0; f < SQUARES; f++) if (water[f]! < 0) water[f] = 0; // rounding only
  }

  /** What lies over a hole, or on a floor that drops away from it, leaves with the speed of the hull there. */
  #release(): void {
    const { water, spilt, ice, soil, open, felt } = this, { pos: p, was: w, settled } = this.crash;
    const small = (this.flying < LUMPS / 2 ? POUR : POUR_FULL) * AREA * WATER, patient = this.flying < LUMPS * 0.75;
    for (let c = 0; c < CELLS; c++) {
      const lifted = this.crash.tick * DT > 2 && felt[c * 3 + 2]! < LIFT, q = CORNERS.subarray(c * 4, c * 4 + 4), down = q.some(n => settled[n]);
      for (let f = c * PER; f < (c + 1) * PER; f++) {
        // Everything goes, or only what has run over an edge.
        const all = open[f] === 1 || lifted || down, wet = spilt[f]! + (all ? water[f]! : 0), kg = wet + (all ? ice[f]! + soil[f]! : 0);
        if (kg <= 0) continue;
        const at = [0, 0, 0], v = [0, 0, 0];
        for (let i = 0; i < 4; i++) for (let k = 0; k < 3; k++) {
          const share = SHARE[f % PER * 4 + i]!, o = q[i]! * 3 + k;
          at[k]! += share * p[o]!; v[k]! += share * (p[o]! - w[o]!) / DT;
        }
        if (down) this.#land(at[0]!, at[2]!, wet, ice[f]!, soil[f]!);
        else {
          // What pours over an edge gathers first, so it does not use up the lumps.
          this.#wait[f]! += DT;
          if ((!all && kg < small && !(patient && this.#wait[f]! > 3)) || this.flying === LUMPS) continue;
          const n = this.flying++, deep = Math.min(60, wet / (AREA * WATER));
          const push = !lifted ? Math.sqrt(2 * Math.max(0, Math.min(40, felt[c * 3 + 2]!)) * deep) : 0;
          for (let k = 0; k < 3; k++) {
            this.at[n * 3 + k] = at[k]! + this.#out[c * 3 + k]! * (lifted ? -20 - deep : 20);
            this.speed[n * 3 + k] = v[k]! + this.#out[c * 3 + k]! * push + (scatter(this.#born * 3 + k + 77) - 0.5) * 8;
          }
          this.lumpWater[n] = wet; this.lumpIce[n] = all ? ice[f]! : 0; this.lumpSoil[n] = all ? soil[f]! : 0;
          this.age[n] = 0;
          this.seed[n] = scatter(this.#born++);
        }
        this.#wait[f] = spilt[f] = 0;
        if (all) water[f] = ice[f] = soil[f] = 0;
      }
    }
  }

  #drop(n: number): void {
    const last = --this.flying;
    if (n === last) return;
    for (const o of [this.at, this.speed]) o.copyWithin(n * 3, last * 3, last * 3 + 3);
    for (const o of [this.age, this.seed, this.lumpWater, this.lumpIce, this.lumpSoil]) o[n] = o[last]!;
  }

  #fly(): void {
    if (!this.flying) return;
    const { at, speed: v, crash } = this, pull = crash.falling ? crash.gravity * DT : 0;
    this.#sort();
    for (let n = this.flying - 1; n >= 0; n--) {
      const o = n * 3;
      this.age[n]! += DT;
      const cold = this.lumpWater[n]! * DT / FREEZE;
      this.lumpWater[n]! -= cold;
      this.lumpIce[n]! += cold * (1 - BOIL);
      this.#vapour += cold * BOIL;
      v[o + 1]! -= pull;
      if (this.#strike(n)) { this.#drop(n); continue; }
      for (let k = 0; k < 3; k++) at[o + k]! += v[o + k]! * DT;
      if (!crash.ground || !crash.falling) continue;
      const x = at[o]!, z = at[o + 2]!, outside = Math.max(Math.abs(x), Math.abs(z)) >= EDGE;
      if (at[o + 1]! > (outside ? 0 : crash.groundAt(x, z))) continue;
      this.#land(x, z, this.lumpWater[n]!, this.lumpIce[n]!, this.lumpSoil[n]!);
      this.#drop(n);
    }
  }

  #box(x: number, y: number, z: number): number { return (Math.floor(x / BOX) + 512) * 1048576 + (Math.floor(y / BOX) + 512) * 1024 + Math.floor(z / BOX) + 512; }

  /** Lists the hull cells that still have some floor by the boxes they pass through. */
  #sort(): void {
    this.#boxes.clear();
    const { pos: p, was: w } = this.crash;
    for (let c = 0; c < CELLS; c++) {
      if (this.#hurt[c] === 255) continue;
      const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
      for (let q = 0; q < 4; q++) for (let k = 0; k < 3; k++) for (const s of [p, w]) {
        const x = s[CORNERS[c * 4 + q]! * 3 + k]!;
        low[k] = Math.min(low[k]!, x - 60); high[k] = Math.max(high[k]!, x + 60);
      }
      for (let x = Math.floor(low[0]! / BOX); x * BOX <= high[0]!; x++) for (let y = Math.floor(low[1]! / BOX); y * BOX <= high[1]!; y++) for (let z = Math.floor(low[2]! / BOX); z * BOX <= high[2]!; z++) {
        const key = this.#box(x * BOX, y * BOX, z * BOX), there = this.#boxes.get(key);
        if (there) there.push(c); else this.#boxes.set(key, [c]);
      }
    }
  }

  /** Moves lump `n` against the hull. True when it stayed on a floor. */
  #strike(n: number): boolean {
    const { at, speed: v } = this, o = n * 3, { pos: p, was: w } = this.crash;
    const x = at[o]!, y = at[o + 1]!, z = at[o + 2]!, near = this.#boxes.get(this.#box(x, y, z));
    if (!near) return false;
    const X = x + v[o]! * DT, Y = y + v[o + 1]! * DT, Z = z + v[o + 2]! * DT, m = this.#mid, m0 = this.#mid0, end = [X, Y, Z];
    for (const c of near) {
      const nx = this.#out[c * 3]!, ny = this.#out[c * 3 + 1]!, nz = this.#out[c * 3 + 2]!;
      const before = nx * (x - m0[c * 3]!) + ny * (y - m0[c * 3 + 1]!) + nz * (z - m0[c * 3 + 2]!);
      if (before * (nx * (X - m[c * 3]!) + ny * (Y - m[c * 3 + 1]!) + nz * (Z - m[c * 3 + 2]!)) > 0) continue;
      const a = CORNERS[c * 4]! * 3, b = CORNERS[c * 4 + 1]! * 3, d = CORNERS[c * 4 + 2]! * 3, e = CORNERS[c * 4 + 3]! * 3;
      // Where on the cell: its middle lines are close enough to straight.
      const part = (from: number, to: number, from2: number, to2: number): number => {
        let up = 0, down = 0;
        for (let k = 0; k < 3; k++) {
          const start = (p[from + k]! + p[from2 + k]!) / 2, line = (p[to + k]! + p[to2 + k]!) / 2 - start;
          up += (end[k]! - start) * line; down += line * line;
        }
        return up / down;
      };
      const u = part(a, b, e, d), t = part(a, e, b, d);
      if (!(u >= 0 && u < 1 && t >= 0 && t < 1)) continue;
      const f = c * PER + Math.floor(u * FINE) * FINE + Math.floor(t * FINE);
      if (this.open[f]) continue;
      const inside = before < 0, kg = this.lumpWater[n]! + this.lumpIce[n]! + this.lumpSoil[n]!, shares = SHARE.subarray(f % PER * 4, f % PER * 4 + 4), change = [0, 0, 0];
      let into = 0;
      for (let k = 0; k < 3; k++) {
        for (let q = 0; q < 4; q++) { const j = CORNERS[c * 4 + q]! * 3 + k; change[k]! += shares[q]! * (p[j]! - w[j]!) / DT; }
        change[k] = v[o + k]! - change[k]!;
        into += change[k]! * [nx, ny, nz][k]!;
      }
      // From inside it stays on the floor; on the outside it is knocked away.
      if (!inside) for (let k = 0; k < 3; k++) { change[k] = 1.2 * into * [nx, ny, nz][k]!; v[o + k]! -= change[k]!; }
      this.#kick(f, change[0]! * kg, change[1]! * kg, change[2]! * kg);
      if (!inside) return false;
      this.water[f]! += this.lumpWater[n]!; this.ice[f]! += this.lumpIce[n]!; this.soil[f]! += this.lumpSoil[n]!;
      return true;
    }
    return false;
  }

  /** Puts material on the ground: soil and ice raise it, water lies on it. */
  #land(x: number, z: number, water: number, ice: number, soil: number): void {
    const u = (x + EDGE) / GROUND_CELL, v = (z + EDGE) / GROUND_CELL, i = Math.floor(u), j = Math.floor(v);
    if (!this.crash.ground || i < 0 || j < 0 || i >= GROUND_N - 1 || j >= GROUND_N - 1) { this.#gone.water += water + ice; this.#gone.soil += soil; return; }
    const k = Math.round(u) + Math.round(v) * GROUND_N;
    if (soil + ice > 0) this.crash.bury(x, z, soil / DIRT + ice / ICE);
    this.heapSoil[k]! += soil;
    this.heapIce[k]! += ice;
    if (water <= 0) return;
    const a = u - i, b = v - j, deep = water / WATER / (GROUND_CELL * GROUND_CELL), at = i + j * GROUND_N;
    this.pool[at]! += deep * (1 - a) * (1 - b); this.pool[at + 1]! += deep * a * (1 - b);
    this.pool[at + GROUND_N]! += deep * (1 - a) * b; this.pool[at + GROUND_N + 1]! += deep * a * b;
    const r = this.#wet;
    this.#wet = [Math.min(r[0]!, i), Math.max(r[1]!, i + 1), Math.min(r[2]!, j), Math.max(r[3]!, j + 1)];
    this.poolTick = this.crash.tick;
  }

  /** Water on the ground runs downhill, over whatever has piled up. It drains off the edge of the map. */
  #run(): void {
    const bed = this.crash.ground!, { pool } = this, dt = DT * EVERY, g = this.crash.gravity, [x0, x1, z0, z1] = this.#wet as [number, number, number, number];
    if (x1 < 0) return;
    const i0 = Math.max(0, x0 - 1), i1 = Math.min(GROUND_N - 1, x1 + 1), j0 = Math.max(0, z0 - 1), j1 = Math.min(GROUND_N - 1, z1 + 1);
    const pipes: [Float64Array, number][] = [[this.#east, 1], [this.#south, GROUND_N]];
    for (const [q, to] of pipes) for (let j = j0; j <= (to === 1 ? j1 : j1 - 1); j++) for (let i = i0; i <= (to === 1 ? i1 - 1 : i1); i++) {
      const k = i + j * GROUND_N, m = k + to, a = bed[k]! + pool[k]!, b = bed[m]! + pool[m]!, deep = Math.max(a, b) - Math.max(bed[k]!, bed[m]!);
      if (deep < 0.02) { q[k] = 0; continue; }
      // Rough ground: drag grows with speed and with how thin the sheet is.
      const drag = 1 + dt * g * 0.0025 * Math.abs(q[k]!) / (deep * deep * Math.cbrt(deep));
      q[k] = (q[k]! + dt * g * deep * (a - b) / GROUND_CELL) / drag;
    }
    const wants = new Float64Array(pool.length), part = dt / GROUND_CELL;
    for (const [q, to] of pipes) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = i + j * GROUND_N; if (q[k]) wants[q[k]! > 0 ? k : k + to]! += Math.abs(q[k]!) * part; }
    // No point gives more than it has. Settled before any water moves.
    for (const [q, to] of pipes) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = i + j * GROUND_N, from = q[k]! > 0 ? k : k + to;
      if (q[k] && wants[from]! > pool[from]!) q[k]! *= pool[from]! / wants[from]!;
    }
    const next = [GROUND_N, -1, GROUND_N, -1];
    for (const [q, to] of pipes) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = i + j * GROUND_N; if (q[k]) { pool[k]! -= q[k]! * part; pool[k + to]! += q[k]! * part; } }
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = i + j * GROUND_N;
      if (pool[k]! < 0) pool[k] = 0;
      if (pool[k] === 0) continue;
      if (i === 0 || j === 0 || i === GROUND_N - 1 || j === GROUND_N - 1) { this.#gone.water += pool[k]! * GROUND_CELL * GROUND_CELL * WATER; pool[k] = 0; continue; }
      next[0] = Math.min(next[0]!, i); next[1] = Math.max(next[1]!, i); next[2] = Math.min(next[2]!, j); next[3] = Math.max(next[3]!, j);
    }
    this.#wet = next;
    this.poolTick = this.crash.tick;
  }

  /** Where all the water is, ice included. */
  get waterTally(): Tally {
    const sum = (o: Float64Array, n = o.length): number => { let s = 0; for (let i = 0; i < n; i++) s += o[i]!; return s; };
    return { aboard: sum(this.water) + sum(this.spilt) + sum(this.ice), flying: sum(this.lumpWater, this.flying) + sum(this.lumpIce, this.flying),
      ground: sum(this.pool) * GROUND_CELL * GROUND_CELL * WATER + sum(this.heapIce), vapour: this.#vapour, gone: this.#gone.water };
  }
  get soilTally(): Tally {
    const sum = (o: Float64Array, n = o.length): number => { let s = 0; for (let i = 0; i < n; i++) s += o[i]!; return s; };
    return { aboard: sum(this.soil), flying: sum(this.lumpSoil, this.flying), ground: sum(this.heapSoil), vapour: 0, gone: this.#gone.soil };
  }

  /** Momentum of hull, contents and lumps together, kg m/s. */
  get momentum(): [number, number, number] {
    const out: [number, number, number] = [0, 0, 0], { pos, was, hull, settled } = this.crash;
    for (let k = 0; k < 3; k++) {
      for (let n = 0; n < hull.mass.length; n++) if (!settled[n]) out[k]! += hull.mass[n]! * (pos[n * 3 + k]! - was[n * 3 + k]!) / DT;
      for (let n = 0; n < this.flying; n++) out[k]! += (this.lumpWater[n]! + this.lumpIce[n]! + this.lumpSoil[n]!) * this.speed[n * 3 + k]!;
    }
    return out;
  }

  dispose(): void { this.crash.dispose(); }
}
