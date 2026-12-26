/**
 * Purpose: a spinning space colony, 3.2 km in radius and 32 km long, held together by about 800 joints and
 * beams roughly a kilometre long. Rim motors change its spin, and it can be dropped on flat ground.
 * Value: tests whether one engine can break a megastructure in real time. Spin tension, buckling and tearing
 * all come from the live beams; breaking and rubble are shared, in mega-crash.ts. Nothing here is scripted.
 * Notes: the engine runs a model at 1/16 size. With gravity unchanged, everything in the model happens four times
 * sooner (Froude scaling), forces and strains are the same, and one 60 Hz step covers 1/15 s of the real thing.
 * Big things move slowly enough for that, and it costs a quarter as much. Everything outside is in SI at full size.
 * The skin is lumped: each beam stands for the strip of hull it runs along, so its force is
 * real but detail finer than a cell (about 0.84 by 1 km) is not. No air, and the ground does not dent.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { hypot3 } from './det-math.ts';
import { G, MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

export { G, scatter, type Beam };
export type Hull = Structure;

export const RADIUS = 3200;
export const LENGTH = 32000;
/** Cells around and rings along. */
export const AROUND = 24;
export const RINGS = 33;
export const CELL = LENGTH / (RINGS - 1);
/** Spin that gives one g at the hull, rad/s (one turn in 113 s). */
export const ONE_G_SPIN = Math.sqrt(G / RADIUS);
/** Rim motors: one g of spin takes 20 s. */
export const SPIN_RATE = ONE_G_SPIN / 20;

/** Hull and soil, kg per m² of shell. */
const AREAL = 10_000;
/** The part of that which is soil, on the land strips only, kg per m² of land. */
export const SOIL = 4000;
/** The load-bearing part of the hull as solid metal, m, and its stiffness, Pa. */
const SKIN = 1;
const YOUNG = 2e11;
/** 1 GPa steel. A kilometre of hull necks in one place, so the whole beam parts at a few percent. */
const YIELD = 0.005;
const BREAK = 0.06;
const MODEL = 16;
const FASTER = Math.sqrt(MODEL);
/** Time one step covers, s. */
export const DT = FASTER / 60;
/** How high crushed hull holds a joint off the ground, m. Uneven, so wreckage lies in heaps. */
export const depth = (n: number): number => { const s = scatter(n + 9000); return 25 + 600 * s * s * s; };

/** The same where hull really lands on hull, so the heaps make themselves. */
const thin = (n: number): number => { const s = scatter(n + 9000); return 25 + 400 * s * s * s; };

/** Rubble ground: points along a side, their spacing (m), and the density of crushed hull with its voids, kg/m³ (assumed). */
export const GROUND_N = 257;
export const GROUND_CELL = 500;
export const BULK = 300;
const RUBBLE: Rubble = { points: GROUND_N, cell: GROUND_CELL, bulk: BULK, mound: 120, near: 15, slow: 12, calm: 12, rise: 4, clear: 60, dropped: 100, high: Infinity };

export interface CrashOptions {
  /** Height of the axis above the ground, m. */
  height?: number;
  /** Nose-down slope: the sine of the angle. */
  tilt?: number;
  /** Spin at the start, rad/s. */
  spin?: number;
  /** Hull plating stops hull plating. */
  collide?: boolean;
  /** Wreckage that has come to rest leaves the simulation and raises the ground instead. */
  rubble?: boolean;
  /** Loose contents on each joint, kg. `soil` of it is already in the hull's own weight; the rest is added. */
  contents?: { cargo: Float64Array; soil: Float64Array };
  /** Gravity after a drop, m/s², and the shape of the ground, m. */
  gravity?: number;
  relief?: (x: number, z: number) => number;
}

export const joint = (ring: number, around: number): number => ring * AROUND + ((around % AROUND) + AROUND) % AROUND;
export const HUBS: readonly [number, number] = [RINGS * AROUND, RINGS * AROUND + 1];
/** Three strips of land and three of window, each four cells wide. */
export const isWindow = (around: number): boolean => Math.floor(around / 4) % 2 === 1;

/** Cosine and sine at the middle of each of the 24 cells, by square roots and turns alone, so every machine builds the same hull. */
function around24(): [number, number][] {
  const c15 = (Math.sqrt(6) + Math.sqrt(2)) / 4, s15 = (Math.sqrt(6) - Math.sqrt(2)) / 4;
  let c = Math.sqrt((1 + c15) / 2), s = Math.sqrt((1 - c15) / 2);
  return Array.from({ length: AROUND }, () => {
    const at: [number, number] = [c, s];
    [c, s] = [c * c15 - s * s15, s * c15 + c * s15];
    return at;
  });
}

/** The hull along x, centred on `height`, nose down by `tilt`. */
export function hull(height: number, tilt: number): Hull {
  const count = RINGS * AROUND + 2;
  const nodes = new Float64Array(count * 3), mass = new Float64Array(count);
  const level = Math.sqrt(1 - tilt * tilt), circle = around24();
  const put = (n: number, x: number, y: number, z: number, m: number): void => {
    nodes.set([x * level + y * tilt, height - x * tilt + y * level, z], n * 3);
    mass[n] = m;
  };
  const arc = 2 * Math.PI * RADIUS / AROUND;
  const cap = AREAL * Math.PI * RADIUS * RADIUS;
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < AROUND; j++) {
    const end = i === 0 || i === RINGS - 1, [c, s] = circle[j]!;
    put(joint(i, j), i * CELL - LENGTH / 2, RADIUS * c, RADIUS * s,
      AREAL * arc * CELL * (end ? 0.5 : 1) + (end ? cap * 0.6 / AROUND : 0));
  }
  put(HUBS[0], -LENGTH / 2 - 900, 0, 0, cap * 0.4);
  put(HUBS[1], LENGTH / 2 + 900, 0, 0, cap * 0.4);

  const beams: Beam[] = [];
  const beam = (a: number, b: number, width: number, skin = false): void => {
    beams.push(strut(nodes, mass, a, b, SKIN * width, MODEL, { young: YOUNG, yield: YIELD, break: BREAK, weak: 0.8 + 0.4 * scatter(beams.length) }, skin));
  };
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < AROUND; j++) {
    const end = i === 0 || i === RINGS - 1;
    beam(joint(i, j), joint(i, j + 1), CELL * (end ? 0.5 : 0.8), true);
    // Chords across two and three cells: the deep frame that keeps a ring round.
    beam(joint(i, j), joint(i, j + 2), CELL * 0.4);
    beam(joint(i, j), joint(i, j + 3), CELL * 0.2);
    if (end) beam(joint(i, j), HUBS[i === 0 ? 0 : 1], arc * 0.7);
    else if (i % 8 === 0) beam(joint(i, j), joint(i, j + AROUND / 3), CELL * 0.08); // bulkhead braces
    if (i === RINGS - 1) continue;
    const cross = isWindow(j) ? 0.2 : 0.4;
    beam(joint(i, j), joint(i + 1, j), arc * 0.7, true);
    beam(joint(i, j), joint(i + 1, j + 1), arc * cross);
    beam(joint(i, j + 1), joint(i + 1, j), arc * cross);
  }
  return { nodes, mass, beams };
}

export class ColonyCrash extends MegaCrash {
  /** The spin the motors work towards, rad/s, or null when off. */
  target: number | null = null;

  constructor(core: Core, options: CrashOptions = {}) {
    const { height = 9000, tilt = 0.14, spin = 0, collide = false, rubble = false } = options;
    const shell = hull(height, tilt), { contents, gravity, relief } = options;
    if (contents) shell.mass.forEach((m, n) => { shell.mass[n] = m - contents.soil[n]!; });
    super(core, shell, { ...(gravity !== undefined && { gravity }), ...(relief && { relief }), ...(contents && { cargo: contents.cargo }), model: MODEL, rest: collide || rubble ? thin : depth, armOn: 'touch', rubble: RUBBLE, collide, settle: rubble });
    // Starting at speed stretches the hull at once. Let that ringing die before anyone looks.
    this.damp(3);
    if (spin) {
      this.#turn(spin / DT);
      for (let i = 0; i < 90; i++) this.step();
      this.tick = 0;
    }
    this.damp(0.03);
  }

  /** Pushes every joint along its own circle about the axis, `alpha` rad/s², for the coming step. */
  #turn(alpha: number): void {
    const { centre, axis } = this.#axis(), b = new CommandBatch(), { mass } = this.hull, p = this.pos;
    for (let n = 0; n < mass.length; n++) {
      const x = p[n * 3]! - centre[0], y = p[n * 3 + 1]! - centre[1], z = p[n * 3 + 2]! - centre[2], f = mass[n]! * alpha;
      b.addForce(n, f * (axis[1] * z - axis[2] * y), f * (axis[2] * x - axis[0] * z), f * (axis[0] * y - axis[1] * x));
    }
    this.world.apply(b);
  }

  /** Centre of mass, and the direction from one hub to the other. */
  #axis(): { centre: [number, number, number]; axis: [number, number, number] } {
    const { mass } = this.hull, p = this.pos, c: [number, number, number] = [0, 0, 0];
    for (let n = 0; n < mass.length; n++) for (let k = 0; k < 3; k++) c[k]! += mass[n]! * p[n * 3 + k]! / this.totalMass;
    const d = [0, 1, 2].map(k => p[HUBS[1] * 3 + k]! - p[HUBS[0] * 3 + k]!), l = hypot3(d[0]!, d[1]!, d[2]!);
    return { centre: c, axis: [d[0]! / l, d[1]! / l, d[2]! / l] };
  }

  /** Measured from the joints: angular momentum about the axis over inertia, rad/s. */
  get spin(): number {
    const { centre, axis } = this.#axis(), { mass } = this.hull, p = this.pos, q = this.was;
    let momentum = 0, inertia = 0;
    for (let n = 0; n < mass.length; n++) {
      const r = [0, 1, 2].map(k => p[n * 3 + k]! - centre[k]!), v = [0, 1, 2].map(k => (p[n * 3 + k]! - q[n * 3 + k]!) / this.dt);
      const along = r[0]! * axis[0] + r[1]! * axis[1] + r[2]! * axis[2];
      momentum += mass[n]! * (axis[0] * (r[1]! * v[2]! - r[2]! * v[1]!) + axis[1] * (r[2]! * v[0]! - r[0]! * v[2]!) + axis[2] * (r[0]! * v[1]! - r[1]! * v[0]!));
      inertia += mass[n]! * (r[0]! * r[0]! + r[1]! * r[1]! + r[2]! * r[2]! - along * along);
    }
    return momentum / inertia;
  }

  /** Turns gravity on and sends the whole colony down (and forward) at these speeds, m/s. */
  drop(down = 0, forward = 0): void {
    if (this.falling) return;
    this.falling = true;
    this.target = null;
    this.push(forward, -down, 0);
  }

  protected override drive(): void {
    if (this.target === null || this.falling) return;
    const gap = this.target - this.spin;
    if (Math.abs(gap) > 1e-6) this.#turn(Math.max(-SPIN_RATE, Math.min(SPIN_RATE, gap / DT)));
  }
}
