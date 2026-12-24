/**
 * Purpose: a lattice dome 1.2 km across and 400 m high over a small city, as a few hundred joints and long live
 * beams. It stands until it is overloaded, something lands on it or a charge goes off, and then comes down on
 * the buildings.
 * Value: a shell on mega-crash.ts: what holds it up is its shape, so losing a part lets the rest fold.
 * Notes: the model is 1/4 size. The dome's foot ring and the buildings' feet are fixed. Nothing here breaks a
 * beam. Figures for mass, steel and charge are assumed.
 */

import { hypot3 } from './det-math.ts';
import type { Core } from './core.ts';
import { MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

const MODEL = 4;
export const DOME_DT = Math.sqrt(MODEL) / 60;
export const RADIUS = 600, RISE = 400;
/** Radius of the sphere the dome is cut from, and how far its centre lies under the ground. */
const SPHERE = (RADIUS * RADIUS + RISE * RISE) / (2 * RISE), DEPTH = SPHERE - RISE;
/** Joints on each ring, from the foot up; one more stands at the crown. */
const RINGS = [24, 24, 24, 24, 24, 12, 12, 6];
const FOOT = 3;
const STEEL = { young: 2e11, yield: 0.005, break: 0.03 };
/** kg for each m² of roof: steel and glass. */
const ROOF = 400;
/** The block that lands on it, kg, and the height of its underside, m. */
export const BLOCK_MASS = 30e6;
const BLOCK_HEIGHT = RISE + 260;
/** The charges, kg of TNT: under the middle of the dome, and at its foot on one side. */
export const CHARGE = { blast: 20e6, wall: 30e6 };
const REACH = 900;
/** The overload grows by this much of the loaded roof's own weight each second. */
const RAMP = 0.08;
/** City plots are this far apart, m, and buildings this wide. */
const PLOT = 130, WIDE = 56, STOREY = 55;

export const DOME_RUBBLE: Rubble = { points: 257, cell: 8, bulk: 300, mound: 9, near: 3, slow: 4, calm: 12, rise: 1.5, clear: 8, dropped: 30, high: 60 };

/** What happens to it. */
export type Trial = 'stand' | 'overload' | 'drop' | 'blast' | 'wall';

export type Part = 'rib' | 'ring' | 'frame' | 'block';
/** Width each part shows a blast, m. A dome beam carries the glass beside it. */
const WIDTH: Record<Part, number> = { rib: 12, ring: 12, frame: 6, block: 8 };
/** Width each part shows wind and water, m, drag coefficient included: about its outline from the side, shared among its beams. */
const SAIL: Record<Part, number> = { rib: 3, ring: 3, frame: 3, block: 8 };

export interface Dome extends Structure {
  part: Part[];
  /** Cells the roof glass hangs in, and the cells of the buildings' walls, each four joints round. */
  roof: [number, number, number, number][];
  walls: [number, number, number, number][];
  /** Joints near the crown. */
  crown: number[];
  /** First joint of the falling block, or the joint count without one. */
  block: number;
}

export function dome(withBlock = false): Dome {
  const at: number[] = [], kg: number[] = [], fixed: number[] = [], part: Part[] = [];
  const made: { a: number; b: number; kind: Part; area: number; skin: boolean }[] = [];
  const node = (x: number, y: number, z: number, mass: number, held = false): number => {
    const n = kg.length;
    at.push(x, y, z);
    kg.push(mass);
    if (held) fixed.push(n);
    return n;
  };
  const joined = new Set<number>();
  const beam = (a: number, b: number, kind: Part, area: number, skin = false): void => {
    const key = Math.min(a, b) * 65536 + Math.max(a, b);
    if (joined.has(key)) return;
    joined.add(key);
    made.push({ a, b, kind, area, skin });
  };

  // The shell: rings of joints on a sphere, zipped to each other into triangles.
  const top = Math.asin(RADIUS / SPHERE);
  const rings = RINGS.map((count, r) => {
    const phi = top * (1 - r / RINGS.length), out = SPHERE * Math.sin(phi), y = Math.max(FOOT, SPHERE * Math.cos(phi) - DEPTH);
    return Array.from({ length: count }, (_, i) => {
      const a = i / count * 2 * Math.PI;
      return node(out * Math.cos(a), y, out * Math.sin(a), 0, r === 0);
    });
  });
  rings.push([node(0, RISE, 0, 0)]);
  const roof: Dome['roof'] = [];
  const panel = (a: number, b: number, c: number): void => {
    // Its weight goes a third to each corner.
    const u = [0, 1, 2].map(k => at[b * 3 + k]! - at[a * 3 + k]!), v = [0, 1, 2].map(k => at[c * 3 + k]! - at[a * 3 + k]!);
    const area = hypot3(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    for (const n of [a, b, c]) kg[n]! += area * ROOF / 3;
    roof.push([a, b, c, c]);
  };
  for (let r = 0; r + 1 < rings.length; r++) {
    const low = rings[r]!, high = rings[r + 1]!, m = low.length, n = high.length;
    for (let i = 0; i < m && r > 0; i++) beam(low[i]!, low[(i + 1) % m]!, 'ring', 0.7, true);
    if (n === 1) {
      for (let i = 0; i < m; i++) { beam(low[i]!, high[0]!, 'rib', 1, true); panel(low[i]!, low[(i + 1) % m]!, high[0]!); }
      continue;
    }
    let i = 0, j = 0;
    while (i < m || j < n) {
      const a = low[i % m]!, b = high[j % n]!;
      beam(a, b, 'rib', 1, true);
      if (j >= n || (i < m && (i + 1) / m <= (j + 1) / n)) { panel(a, low[(i + 1) % m]!, b); beam(low[(i + 1) % m]!, b, 'rib', 1, true); i++; }
      else { panel(a, high[(j + 1) % n]!, b); beam(a, high[(j + 1) % n]!, 'rib', 1, true); j++; }
    }
  }
  const crown = [...rings[6]!, ...rings[7]!, ...rings[8]!];

  // The city: a braced frame on each plot the roof leaves room over.
  const walls: Dome['walls'] = [];
  let plot = 0;
  for (let p = -3; p <= 3; p++) for (let q = -3; q <= 3; q++) {
    const cx = p * PLOT, cz = q * PLOT, out = Math.hypot(Math.abs(cx) + WIDE / 2, Math.abs(cz) + WIDE / 2);
    plot++;
    if (out > RADIUS - 110) continue;
    const room = Math.sqrt(SPHERE * SPHERE - out * out) - DEPTH - 70;
    const storeys = Math.max(1, Math.min(Math.floor(room / STOREY), 1 + Math.floor(4 * scatter(plot + 500) ** 1.5)));
    const floors = Array.from({ length: storeys + 1 }, (_, s) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dz]) =>
      node(cx + dx! * WIDE / 2, FOOT + s * STOREY, cz + dz! * WIDE / 2, s === storeys ? 3e6 : 6e6, s === 0)));
    for (let s = 1; s <= storeys; s++) {
      const under = floors[s - 1]!, over = floors[s]!;
      for (let c = 0; c < 4; c++) {
        const d = (c + 1) % 4;
        beam(under[c]!, over[c]!, 'frame', 3, true);
        beam(over[c]!, over[d]!, 'frame', 0.8, true);
        beam(under[c]!, over[d]!, 'frame', 0.3);
        beam(under[d]!, over[c]!, 'frame', 0.3);
        walls.push([under[c]!, under[d]!, over[d]!, over[c]!]);
      }
      beam(over[0]!, over[2]!, 'frame', 0.5);
      beam(over[1]!, over[3]!, 'frame', 0.5);
    }
    walls.push(floors[storeys]!.slice() as [number, number, number, number]);
  }

  const block = kg.length;
  const corner: number[] = [];
  if (withBlock) {
    for (let i = 0; i < 3; i++) for (let low = 0; low < 2; low++) for (let side = 0; side < 2; side++) {
      corner.push(node((i - 1) * 60 + 70, BLOCK_HEIGHT + (low ? 0 : 40), side ? 45 : -5, BLOCK_MASS / 12));
    }
    for (let a = 0; a < corner.length; a++) for (let b = a + 1; b < corner.length; b++) {
      if (Math.abs((a >> 2) - (b >> 2)) <= 1) beam(corner[a]!, corner[b]!, 'block', 1.5, true);
    }
  }
  const nodes = Float64Array.from(at), mass = Float64Array.from(kg);
  const beams: Beam[] = made.map((s, k) => {
    part.push(s.kind);
    return strut(nodes, mass, s.a, s.b, s.area, MODEL, { ...STEEL, weak: 0.85 + 0.3 * scatter(k) }, s.skin);
  });
  return { nodes, mass, beams, fixed, part, roof, walls, crown, block };
}

export class DomeCrash extends MegaCrash {
  /** May be changed while it stands, except to 'drop': the block is built with the dome. */
  trial: Trial;
  declare readonly hull: Dome;
  /** The charge has gone off, at this step, here (m). */
  fired = 0;
  readonly charge = [0, 0, 0];

  constructor(core: Core, trial: Trial = 'stand', options: { collide?: boolean; rubble?: boolean } = {}) {
    const { collide = true, rubble = true } = options;
    const shape = dome(trial === 'drop');
    const held = new Set(shape.fixed);
    super(core, shape, {
      model: MODEL, rest: n => held.has(n) ? FOOT : FOOT + 1 + 5 * scatter(n + 9000) ** 2,
      armOn: 'break', standing: true, rubble: DOME_RUBBLE, collide, settle: rubble, width: k => WIDTH[shape.part[k]!], sail: k => SAIL[shape.part[k]!],
    });
    this.trial = 'stand';
    this.standUp(shape.block);
    this.trial = trial;
  }

  /** Sets off a charge: in the city under the middle of the dome, or at its foot on one side. */
  fire(wall: boolean): void {
    const at = [wall ? RADIUS - 30 : 65, 30, wall ? 0 : 65] as const;
    this.blast(...at, wall ? CHARGE.wall : CHARGE.blast, REACH);
    this.charge.splice(0, 3, ...at);
    this.fired = this.tick + 1;
  }

  protected override drive(): void {
    if (this.trial === 'overload') this.pile(this.hull.crown, RAMP);
    else if ((this.trial === 'blast' || this.trial === 'wall') && !this.fired && this.tick * this.dt >= 3) this.fire(this.trial === 'wall');
  }

  /** How far the crown has come down, m. */
  get sag(): number {
    const n = this.hull.crown.at(-1)! * 3 + 1;
    return this.hull.nodes[n]! - this.pos[n]!;
  }
}
