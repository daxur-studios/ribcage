/**
 * Purpose: the outer skin of a building as panels that hold wind out until it is too much for them, then tear off.
 * Value: wind loads the building's walls and roof, not just its joints, and what is left once the skin has gone.
 * Notes: SI at full size. Four joints carry each cell of panels, so panels load the frame but do not stiffen it, and their
 * own weight is taken to be part of the joints'. Pressure coefficients follow the usual ones for a tall block; strengths,
 * how fast a storey fills and the frame's own drag are assumed. Panels do not hit each other or anything else.
 */

import { hypot3 } from './det-math.ts';
import { scatter, type Structure } from './mega-crash.ts';

/** Four joints going round, first along the bottom, then the two above them. */
export type Cell = readonly [number, number, number, number];

export interface Skin {
  cells: readonly Cell[];
  /** Panels along each side of a cell. */
  fine: number;
  /** Which closed space lies behind each cell. Air and water let in through one panel press on all the others of that space. */
  rooms: readonly number[];
  /** Cells whose first or last column of panels is at a corner of the building, where the wind sucks hardest: -1 first, 1 last. */
  corners?: readonly (-1 | 0 | 1)[];
  /** Pressure an average panel holds, Pa. They vary by 30% either way. */
  strength: number;
}

/** What the weather does at a point, for `Cladding.press`. */
export interface Around {
  /** Wind, m/s. */
  wind(x: number, y: number, z: number): readonly [number, number, number];
  /** Height of the water, m, or -Infinity without any. */
  sea(x: number, z: number): number;
  push(joint: number, x: number, y: number, z: number): void;
}

const AIR = 1.225, WATER = 1025, G = 9.81;
/** Seconds for the air of a storey to follow the pressure at its openings, and for water to fill it. */
const FILL = 1.5, FLOOD = 20;
/** How much harder the wind sucks at a corner. */
const CORNER = 1.5;
/** A cell drawn out by more than this has lost its panels: glass is not rubber. */
const STRETCH = 1.12;

/** Wind pressure on a face, as a share of the wind's own, from how squarely it faces the wind (1 into it, -1 away). */
export function pressureShare(facing: number): number {
  return facing > 0 ? -0.7 + 1.5 * facing * facing : -0.7 + 0.2 * facing * facing;
}

export class Cladding {
  readonly skin: Skin;
  /** 1 for each panel that has gone. Panels go cell by cell, up each column in turn. */
  readonly gone: Uint8Array;
  goneCount = 0;
  /** Panels that went during the last step. */
  readonly fresh: number[] = [];
  /** Panels left in each cell. */
  readonly #left: Uint16Array;
  readonly #holds: Float64Array;
  readonly #out: Int8Array;
  /** Air pressure, Pa, and water height, m, in each room. */
  readonly #air: Float64Array;
  readonly #wet: Float64Array;
  readonly #cellsOf: number[][];
  readonly #built: Float64Array;
  /** The bare frame's drag area at each joint, m², and how many cells meet there. */
  readonly #bare: Float64Array;
  readonly #meet: Float64Array;
  #seed = 50_000;

  /** `bare` is the drag area of each joint of the frame with no skin on it, m². */
  constructor(skin: Skin, hull: Structure, bare: Float64Array) {
    const { cells, fine, rooms, strength } = skin, { nodes } = hull;
    this.skin = skin;
    this.#built = nodes;
    this.#bare = bare;
    this.gone = new Uint8Array(cells.length * fine * fine);
    this.#left = new Uint16Array(cells.length).fill(fine * fine);
    this.#holds = Float64Array.from(this.gone, (_, p) => strength * (0.7 + 0.6 * scatter(p + 20_000)));
    const spaces = rooms.reduce((a, r) => Math.max(a, r + 1), 0);
    this.#air = new Float64Array(spaces);
    this.#wet = new Float64Array(spaces).fill(-Infinity);
    this.#meet = new Float64Array(bare.length);
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < nodes.length; i += 3) { cx += nodes[i]!; cy += nodes[i + 1]!; cz += nodes[i + 2]!; }
    const count = nodes.length / 3;
    this.#out = Int8Array.from(cells, cell => {
      for (const n of cell) this.#meet[n]!++;
      const [x, y, z, a, b, c] = face(nodes, cell);
      return (x - cx / count) * a + (y - cy / count) * b + (z - cz / count) * c < 0 ? -1 : 1;
    });
    this.#cellsOf = hull.beams.map(() => []);
    const byPair = new Map(hull.beams.map((b, k) => [b.a < b.b ? `${b.a},${b.b}` : `${b.b},${b.a}`, k]));
    cells.forEach((cell, c) => {
      for (const [p, q] of pairs(cell)) {
        const k = byPair.get(p < q ? `${p},${q}` : `${q},${p}`);
        if (k !== undefined) this.#cellsOf[k]!.push(c);
      }
    });
  }

  #tear(panel: number): void {
    if (this.gone[panel]) return;
    this.gone[panel] = 1;
    this.goneCount++;
    this.#left[Math.floor(panel / this.skin.fine ** 2)]!--;
    this.fresh.push(panel);
  }

  /** Lets go of a third of the panels beside each beam that broke, and all of a cell drawn out of shape. Call after a step. */
  shake(pos: Float64Array, broke: readonly number[]): void {
    const { cells, fine } = this.skin, each = fine * fine;
    for (const k of broke) for (const c of this.#cellsOf[k]!) for (let p = c * each; p < (c + 1) * each; p++) if (!this.gone[p] && scatter(this.#seed++) < 0.35) this.#tear(p);
    cells.forEach((cell, c) => {
      if (!this.#left[c] || !pairs(cell).some(([a, b]) => apart(pos, a, b) > STRETCH * apart(this.#built, a, b))) return;
      for (let p = c * each; p < (c + 1) * each; p++) this.#tear(p);
    });
  }

  /**
   * One step of `dt` s of weather: presses on the frame through the panels that are left, tears off those it is
   * too much for, and drags on the bare frame behind the ones that have gone.
   */
  press(pos: Float64Array, was: Float64Array, dt: number, around: Around): void {
    const { cells, fine, rooms, corners } = this.skin, each = fine * fine, air = this.#air, wet = this.#wet;
    const open = new Float64Array(air.length), entering = new Float64Array(air.length), square = new Float64Array(air.length), gale = new Float64Array(air.length), flooded = new Float64Array(air.length).fill(-Infinity);
    cells.forEach((cell, c) => {
      const [x, y, z, a, b, d] = face(pos, cell), size = hypot3(a, b, d);
      if (!size) return;
      const out = this.#out[c]!, w = around.wind(x, y, z), sea = around.sea(x, z), room = rooms[c]!;
      let u = w[0], v = w[1], s = w[2];
      for (const n of cell) { u -= (pos[n * 3]! - was[n * 3]!) / dt / 4; v -= (pos[n * 3 + 1]! - was[n * 3 + 1]!) / dt / 4; s -= (pos[n * 3 + 2]! - was[n * 3 + 2]!) / dt / 4; }
      const speed = hypot3(u, v, s), facing = speed > 0.1 ? -out * (u * a + v * b + s * d) / (speed * size) : 0;
      const outside = 0.5 * AIR * speed * speed * pressureShare(facing);
      gale[room] = Math.max(gale[room]!, 0.5 * AIR * speed * speed);
      const low = Math.min(pos[cell[0] * 3 + 1]!, pos[cell[1] * 3 + 1]!), tall = Math.max(pos[cell[2] * 3 + 1]!, pos[cell[3] * 3 + 1]!) - low;
      let dry = 0;
      if (this.#left[c]! < each || outside || sea > low) for (let k = 0; k < each; k++) {
        const p = c * each + k, foot = low + tall * (k % fine) / fine, under = sea > foot + tall / fine / 2;
        if (this.gone[p]) {
          if (sea > foot) flooded[room] = Math.max(flooded[room]!, sea);
          if (!under) { open[room]!++; entering[room]! += outside; square[room]! += outside * outside; }
          continue;
        }
        const column = Math.floor(k / fine), edge = corners?.[c] === -1 ? column === 0 : corners?.[c] === 1 && column === fine - 1;
        let net = outside * (edge && outside < 0 ? CORNER : 1) - air[room]!;
        // Water held out by the panel, from its foot up.
        if (sea > foot) net = WATER * G * Math.max(0, sea - Math.max(foot, wet[room]!));
        if (Math.abs(net) > this.#holds[p]!) this.#tear(p);
        else if (!under) dry++;
      }
      if (!dry) return;
      const press = -(outside - air[room]!) * out * dry / each / 4;
      for (const n of cell) around.push(n, press * a, press * b, press * d);
    });
    // Wind blows through a room only as far as its openings feel different pressures: with a way in and no way out it stands still.
    const through = open.map((n, r) => n && gale[r] ? Math.min(1, 2 * Math.sqrt(Math.max(0, square[r]! / n - (entering[r]! / n) ** 2)) / (1.3 * gale[r]!)) : 0);
    for (let r = 0; r < air.length; r++) {
      air[r]! += ((open[r] ? entering[r]! / open[r]! : 0) - air[r]!) * Math.min(1, dt / FILL);
      if (flooded[r]! > -Infinity) wet[r] = Math.max(0, wet[r]!) + (flooded[r]! - Math.max(0, wet[r]!)) * Math.min(1, dt / FLOOD);
    }
    const lost = new Float64Array(this.#bare.length);
    cells.forEach((cell, c) => { for (const n of cell) lost[n]! += (1 - this.#left[c]! / each) * through[rooms[c]!]! / this.#meet[n]!; });
    for (let n = 0; n < lost.length; n++) {
      const area = lost[n]! * this.#bare[n]!, i = n * 3;
      if (!area || around.sea(pos[i]!, pos[i + 2]!) > pos[i + 1]!) continue;
      const w = around.wind(pos[i]!, pos[i + 1]!, pos[i + 2]!);
      const u = w[0] - (pos[i]! - was[i]!) / dt, v = w[1] - (pos[i + 1]! - was[i + 1]!) / dt, s = w[2] - (pos[i + 2]! - was[i + 2]!) / dt;
      const drag = 0.5 * AIR * area * hypot3(u, v, s);
      around.push(n, drag * u, drag * v, drag * s);
    }
  }
}

function pairs([a, b, c, d]: Cell): [number, number][] { return [[a, b], [b, c], [c, d], [d, a], [a, c], [b, d]]; }

function apart(at: Float64Array, a: number, b: number): number {
  return hypot3(at[a * 3]! - at[b * 3]!, at[a * 3 + 1]! - at[b * 3 + 1]!, at[a * 3 + 2]! - at[b * 3 + 2]!);
}

/** The middle of a cell, and its area as a vector square to it. */
function face(at: Float64Array, [a, b, c, d]: Cell): [number, number, number, number, number, number] {
  const m = (k: number): number => (at[a * 3 + k]! + at[b * 3 + k]! + at[c * 3 + k]! + at[d * 3 + k]!) / 4;
  const p = (k: number): number => at[c * 3 + k]! - at[a * 3 + k]!, q = (k: number): number => at[d * 3 + k]! - at[b * 3 + k]!;
  return [m(0), m(1), m(2), (p(1) * q(2) - p(2) * q(1)) / 2, (p(2) * q(0) - p(0) * q(2)) / 2, (p(0) * q(1) - p(1) * q(0)) / 2];
}
