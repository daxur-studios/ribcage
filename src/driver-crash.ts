/**
 * Purpose: a mass driver 2 km long on the shared megastructure module: a box-girder track on trestle pylons,
 * curving up at its far end, and a sled that magnetic coils hold above it, drive along it and throw off the tip.
 * Value: the sled's weight, thrust and turning force all load the live track, so a cut, a blast or too much
 * speed bends and breaks it where the physics says, and a sled that loses the rails hits what is there.
 * Notes: the coils are the only thing not made of beams: a force between each sled joint and the rail under it,
 * equal and opposite, limited in strength and reach. No air. Sizes, masses and coil strengths assumed.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

// Below 1: half the usual time step. At the full step the light, stiff track slowly gathered energy after a launch and broke itself.
const MODEL = 0.25;
export const DRIVER_DT = Math.sqrt(MODEL) / 60;
const STEEL = { young: 200e9, yield: 2e-3, break: 0.02 };

/** Track panels, their length, the box's half width and depth, m. */
export const PANELS = 40, PANEL = 50, HALF = 5, BOX = 12;
/** The track's start, the height of its level part, where it turns up and how far it has risen at the tip, m. */
export const START = -1200, LEVEL = 60, BEND = 0, RISE = 180;
export const LENGTH = PANELS * PANEL;
/** A pylon under every so many panels. */
const SPAN = 4;
/** How high the sled rides above the rails, m. */
export const RIDE = 8;
/** Thrust as an acceleration, m/s²: a good launch, and one that asks more than the curve can turn. */
export const THRUST = 60, OVERTHRUST = 260;
/** A coil's stiffness (rad/s it would swing a sled joint at), its strongest pull (N) and how far it reaches (m). */
const COIL = 14, PULL = 9e6, REACH = 7;
/** A charge at the foot of a pylon, kg of TNT, and how far it is felt, m. */
const CHARGE = 1e8, FELT = 150;

export const DRIVER_RUBBLE: Rubble = { points: 257, cell: 10, bulk: 300, mound: 14, near: 3, slow: 3, calm: 48, rise: 0.5, clear: 8, dropped: 20, high: 60 };

/** Height of the rails at `x`, m. */
export function railHeight(x: number): number {
  const over = Math.max(0, x - BEND) / (START + LENGTH - BEND);
  return LEVEL + RISE * over * over;
}

export type Part = 'rail' | 'girder' | 'pylon' | 'sled' | 'hold';
const WIDTH: Record<Part, number> = { rail: 4, girder: 3, pylon: 8, sled: 5, hold: 2 };
/** Width each part shows wind and water, m, drag coefficient included: about its outline from the side, shared among its beams. */
const SAIL: Record<Part, number> = { rail: 1, girder: 0.8, pylon: 2, sled: 3, hold: 0 };

export interface Driver extends Structure {
  part: Part[];
  /** Top joints of the track on each side (-z first), from the start to the tip. */
  rails: [number[], number[]];
  /** The sled's joints: rear then front on the -z side, rear then front on the +z side. */
  sled: number[];
  /** Every beam within a panel of the track. */
  panel: number[][];
  /** Each pylon, and one of its feet. */
  pylons: { x: number; foot: number }[];
}

export function driver(): Driver {
  const at: number[] = [], kg: number[] = [], part: Part[] = [], fixed: number[] = [];
  const made: { a: number; b: number; area: number }[] = [];
  const node = (x: number, y: number, z: number, mass: number): number => {
    at.push(x, y, z);
    return kg.push(mass) - 1;
  };
  /** Braces that cross others: they hold, but wreckage passes them, or two would shove each other apart. */
  const inner = new Set<number>();
  const join = (a: number, b: number, kind: Part, area: number, crosses = false): number => {
    if (crosses) inner.add(made.length);
    part.push(kind);
    return made.push({ a, b, area }) - 1;
  };
  const fix = (x: number, y: number, z: number): number => { const n = node(x, y, z, 1e6); fixed.push(n); return n; };

  // The track: a box girder, with a ring of four joints at each panel end.
  const rings: number[][] = [];
  for (let i = 0; i <= PANELS; i++) {
    const x = START + i * PANEL, y = railHeight(x);
    rings.push([node(x, y, -HALF, 2e4), node(x, y, HALF, 2e4), node(x, y - BOX, -HALF, 1.5e4), node(x, y - BOX, HALF, 1.5e4)]);
  }
  const panel: number[][] = [];
  rings.forEach(([a, b, c, d], i) => {
    join(a!, b!, 'girder', 0.1); join(c!, d!, 'girder', 0.1); join(a!, c!, 'girder', 0.1); join(b!, d!, 'girder', 0.1);
    join(a!, d!, 'girder', 0.05, true);
    if (i === PANELS) return;
    const [e, f, g, h] = rings[i + 1]!;
    // The last panels take the whole turning force with nothing beyond to share it, so they are built heavier.
    const heavy = i >= PANELS - 4 ? 5 : 1;
    panel.push([
      join(a!, e!, 'rail', 0.12), join(b!, f!, 'rail', 0.12), join(c!, g!, 'rail', 0.12), join(d!, h!, 'rail', 0.12),
      // Side, top and floor diagonals, both ways.
      ...[[a, g], [c, e], [b, h], [d, f]].map(([p, q]) => join(p!, q!, 'girder', 0.09 * heavy, true)),
      ...[[a, f], [b, e], [c, h], [d, g]].map(([p, q]) => join(p!, q!, 'girder', 0.045 * heavy, true)),
    ]);
  });

  // Trestle pylons: two legs a side, splayed along and across, and a waist where they are tall.
  const pylons: Driver['pylons'] = [];
  for (let i = 0; i <= PANELS; i += SPAN) {
    const x = START + i * PANEL, ring = rings[i]!, top = [ring[2]!, ring[3]!], y = at[top[0]! * 3 + 1]!;
    const feet: number[] = [], waist: number[] = [];
    for (const [s, z] of [[0, -1], [1, 1]] as const) for (const along of [-1, 1]) {
      const foot = fix(x + along * (14 + y * 0.12), 0, z * (16 + y * 0.12));
      const mid = node((at[foot * 3]! + x) / 2, y / 2, (at[foot * 3 + 2]! + z * HALF) / 2, 1.5e4);
      join(foot, mid, 'pylon', 0.18);
      join(mid, top[s]!, 'pylon', 0.18);
      feet.push(foot);
      waist.push(mid);
    }
    for (const [p, q] of [[0, 1], [2, 3], [0, 2], [1, 3]] as const) join(waist[p]!, waist[q]!, 'pylon', 0.08);
    join(waist[0]!, waist[3]!, 'pylon', 0.04, true);
    for (let k = 0; k < 4; k++) {
      join(waist[k]!, feet[k ^ 2]!, 'pylon', 0.06, true);
      join(waist[k]!, top[k < 2 ? 1 : 0]!, 'pylon', 0.06, true);
    }
    pylons.push({ x, foot: feet[3]! });
  }

  // The sled: a braced box riding over the first panel.
  const sled: number[] = [], corners: number[] = [];
  for (const z of [-HALF, HALF]) for (const x of [START + 4, START + 34]) {
    sled.push(node(x, LEVEL + RIDE, z, 4e4));
    corners.push(sled[sled.length - 1]!);
  }
  for (const z of [-HALF, HALF]) corners.push(node(START + 19, LEVEL + RIDE + 8, z, 2e4));
  for (let i = 0; i < corners.length; i++) for (let j = i + 1; j < corners.length; j++) join(corners[i]!, corners[j]!, 'sled', 0.05, true);

  const nodes = Float64Array.from(at), mass = Float64Array.from(kg);
  const beams: Beam[] = made.map((s, k) => strut(nodes, mass, s.a, s.b, s.area, MODEL, { ...STEEL, weak: 0.85 + 0.3 * scatter(k) }, !inner.has(k)));
  // The sled's faces are skin too: it is one solid thing to whatever it hits.
  for (let k = 0; k < beams.length; k++) if (part[k] === 'sled') beams[k]!.skin = true;
  return { nodes, mass, beams, part, fixed, sled, panel, pylons, rails: [rings.map(r => r[0]!), rings.map(r => r[1]!)] };
}

export class DriverCrash extends MegaCrash {
  declare readonly hull: Driver;
  /** Thrust being asked for, m/s²; zero with the sled parked. */
  thrust = 0;
  /** The sled has run off the tip. */
  away = false;
  /** How fast it left, m/s. */
  launch = 0;
  /** How many of the sled's joints a coil holds now. */
  held = 4;
  /** Where the charge went off, m, and the step it did. */
  charge: [number, number, number] = [0, 0, 0];
  fired = 0;
  #damped = false;
  /** The panel under each sled joint. */
  readonly #under = [0, 0, 0, 0];

  constructor(core: Core) {
    const shape = driver();
    super(core, shape, { model: MODEL, rest: () => 3, armOn: 'break', standing: true, rubble: DRIVER_RUBBLE, collide: true, settle: true, width: k => WIDTH[shape.part[k]!], sail: k => SAIL[shape.part[k]!] });
    this.damp(1);
    for (let i = 0; i < 960; i++) this.step();
    this.tick = 0;
    this.#damp(2);
  }

  /**
   * How fast the track loses its ringing, 1/s; the sled, which only flies, loses nothing. The engine's damping
   * also drags on anything falling, so it is on only while the track is whole.
   */
  #damp(rate: number): void {
    const b = new CommandBatch(), { sled, mass } = this.hull;
    b.setStructDamp(0, sled[0]!, rate * Math.sqrt(MODEL));
    b.setStructDamp(sled[0]!, mass.length - sled[0]!, 0);
    this.world.apply(b);
    this.#damped = rate > 0;
  }

  /** Drives the sled down the track at `thrust`. */
  drop(thrust = THRUST): void { this.thrust = thrust; }

  /** Severs the track just inside both pylons of the span at `x`, so the length between them falls out. */
  cutTrack(x: number): void {
    const first = Math.floor((x - START) / PANEL / SPAN) * SPAN;
    this.cut([...this.hull.panel[first]!, ...this.hull.panel[first + SPAN - 1]!]);
  }

  /** An explosion at the foot of the pylon nearest `x`. */
  blastPylon(x: number): void {
    const n = this.#pylon(x).foot * 3;
    this.charge = [this.pos[n]!, this.pos[n + 1]! + 20, this.pos[n + 2]!];
    this.fired = this.tick + 1;
    this.blast(...this.charge, CHARGE, FELT);
  }

  #pylon(x: number): Driver['pylons'][number] {
    return this.hull.pylons.reduce((best, p) => Math.abs(p.x - x) < Math.abs(best.x - x) ? p : best);
  }

  /** Where the sled is, m. */
  get sledAt(): [number, number, number] {
    const at: [number, number, number] = [0, 0, 0];
    for (const n of this.hull.sled) for (let k = 0; k < 3; k++) at[k]! += this.pos[n * 3 + k]! / 4;
    return at;
  }

  /** The sled's speed, m/s. */
  get speed(): number {
    let sum = 0;
    for (const n of this.hull.sled) {
      let v = 0;
      for (let k = 0; k < 3; k++) v += (this.pos[n * 3 + k]! - this.was[n * 3 + k]!) ** 2;
      sum += Math.sqrt(v) / 4;
    }
    return sum / this.dt;
  }

  protected override drive(): void {
    if (this.#damped && this.brokenCount) this.#damp(0);
    this.#coils();
  }

  /** Each sled joint is held over the rail on its side, and driven along it, while it is within reach of one. */
  #coils(): void {
    const { sled, rails, panel, mass } = this.hull, p = this.pos, q = this.was, dt = this.dt, b = new CommandBatch();
    if (this.away) return;
    let held = 0, nose = false;
    sled.forEach((n, s) => {
      if (this.settled[n]) return;
      const side = s < 2 ? 0 : 1, rail = rails[side]!;
      let i = this.#under[s]!, a = 0, t = 0, len = 0, ux = 0, uy = 0, uz = 0;
      for (;;) {
        a = rail[i]! * 3;
        const c = rail[i + 1]! * 3, dx = p[c]! - p[a]!, dy = p[c + 1]! - p[a + 1]!, dz = p[c + 2]! - p[a + 2]!;
        len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        ux = dx / len; uy = dy / len; uz = dz / len;
        t = ((p[n * 3]! - p[a]!) * ux + (p[n * 3 + 1]! - p[a + 1]!) * uy + (p[n * 3 + 2]! - p[a + 2]!) * uz) / len;
        if (t <= 1 || i === PANELS - 1) break;
        i++;
      }
      this.#under[s] = i;
      if (t > 1) { nose = true; return; }
      t = Math.max(0, t);
      const c = rail[i + 1]! * 3, na = rail[i]!, nc = rail[i + 1]!;
      // A severed rail carries no current.
      if (this.broken[panel[i]![side]!]) return;
      // "Up" from the rail, square to it, in the vertical plane the track curves in.
      const flat = Math.sqrt(ux * ux + uy * uy), vx = -uy / flat, vy = ux / flat;
      const error: number[] = [], drift: number[] = [];
      const to = [p[a]! + (p[c]! - p[a]!) * t + vx * RIDE, p[a + 1]! + (p[c + 1]! - p[a + 1]!) * t + vy * RIDE, p[a + 2]! + (p[c + 2]! - p[a + 2]!) * t];
      for (let k = 0; k < 3; k++) {
        error.push(to[k]! - p[n * 3 + k]!);
        const railV = ((p[a + k]! - q[a + k]!) * (1 - t) + (p[c + k]! - q[c + k]!) * t) / dt;
        drift.push(railV - (p[n * 3 + k]! - q[n * 3 + k]!) / dt);
      }
      // Coils act across the rail; along it, only the drive does.
      const u = [ux, uy, uz];
      for (const w of [error, drift]) {
        const along = w[0]! * ux + w[1]! * uy + w[2]! * uz;
        for (let k = 0; k < 3; k++) w[k]! -= along * u[k]!;
      }
      if (Math.sqrt(error[0]! ** 2 + error[1]! ** 2 + error[2]! ** 2) > REACH) return;
      held++;
      const m = mass[n]!;
      const force = [0, 1, 2].map(k => m * (COIL * COIL * error[k]! + 1.4 * COIL * drift[k]!));
      force[1]! += m * 9.81;
      const size = Math.sqrt(force[0]! ** 2 + force[1]! ** 2 + force[2]! ** 2), limit = Math.min(1, PULL / size);
      // The whole sled is driven by its four coil joints, so each takes a quarter of its weight in thrust.
      const push = this.thrust * 2e5 / 4;
      const total = [0, 1, 2].map(k => force[k]! * limit + push * u[k]!);
      b.addForce(n, total[0]!, total[1]!, total[2]!);
      b.addForce(na, -total[0]! * (1 - t), -total[1]! * (1 - t), -total[2]! * (1 - t));
      b.addForce(nc, -total[0]! * t, -total[1]! * t, -total[2]! * t);
    });
    // The coils switch off together as the nose reaches the tip, or the last pair would wrench the end of the track.
    if (nose) { this.away = true; this.held = 0; this.launch = this.speed; return; }
    this.held = held;
    this.world.apply(b);
  }
}
