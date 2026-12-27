/**
 * Purpose: a liner with the Titanic's main proportions, 269 m long, as about 120 joints and live beams, afloat on
 * sixteen watertight compartments.
 * Value: the first megastructure that floats. The sea holds it up plate by plate, so it finds its own draught, and
 * rolls, pitches and bends by itself.
 * Notes: the model is 1/4 size. A compartment runs from the keel to the hull deck, and is closed by a bulkhead at each
 * end. The steel in each part and how the weight is spread are assumed; the lines are simplified to six points a frame.
 */

import type { Core } from './core.ts';
import { hypot3 } from './det-math.ts';
import { iceberg } from './iceberg.ts';
import { MegaCrash, scatter, strut, type Beam, type Floats, type Rubble, type Structure } from './mega-crash.ts';
import { closed, together } from './rooms.ts';

export const LENGTH = 269;
export const WIDTH = 28.2;
/** Keel to waterline as designed, m. */
export const DRAFT = 10.5;
/** Still water level, m above the sea bed. */
export const SEA = 800;
const ROOMS = 16, BAY = LENGTH / ROOMS;
const BILGE = 4, DECK = 20, TOP = 32;
/** Half the width at each frame, bow first, as a share of the widest. */
const LINES = [0.04, 0.18, 0.37, 0.55, 0.73, 0.88, 1, 1, 1, 1, 1, 0.95, 0.85, 0.69, 0.49, 0.28, 0.1];
/** The flat of the bottom, as a share of the width above it. */
const FLOOR = 0.75;
/** Frames with cabins above the hull deck. */
const HOUSE = [4, 12] as const;
/** Where the weight of a frame sits: its keel, bilge, hull deck and top joints. Puts the centre about 9 m up, for a roll of about 24 s. */
const SPREAD = { keel: 0.33, bilge: 0.3, deck: 0.33, top: 0.04 };
const SEAWATER = 1025;
const MODEL = 4;
export const SHIP_DT = Math.sqrt(MODEL) / 60;
const STEEL = { young: 2e11, yield: 0.003, break: 0.015 };
/** Side and bottom plating held by rivets: it gives at about 400 MPa, and parts along its seams soon after (assumed). */
const RIVETED = { yield: 0.002, break: 0.006 };
/** The plates nearest bow and stern had iron rivets instead of steel ones: how many rooms at each end, and their strength against the rest (assumed). */
const IRON = { rooms: 5, strength: 0.55 };
/** The room the great stairs and engine casings leave weakest, and its strength against the rest. Set so that it parts about as the Titanic did. */
const WAIST = { room: 9, strength: 0.4 };
/** How wide a torn seam gapes, m. Wider than the real ones, so that it sinks in minutes instead of hours. */
const CRACK = 0.6;
/** Water passes over each bulkhead through passages this high above the keel, m, and this large, m². Each room has a hatch on deck, m². */
const SILL = 14, SPILL = 16, HATCH = 4;

export const SHIP_RUBBLE: Rubble = { points: 65, cell: 20, bulk: 400, mound: 10, near: 3, slow: 2, calm: 30, rise: 1, clear: 5, dropped: 40, high: 40 };

export type Part = 'keel' | 'side' | 'deck' | 'plate' | 'bulkhead' | 'house';
/** Steel in one beam of each part, m². */
const AREA: Record<Part, number> = { keel: 0.4, side: 0.3, deck: 0.35, plate: 0.1, bulkhead: 0.1, house: 0.03 };
/** Width of a cabin beam to wind and water, m, drag coefficient included. The hull drags panel by panel. */
const CABIN = 2;
/** Full speed, m/s: 22.5 knots. */
export const SPEED = 11.6;
/** Most the propellers push, N. */
const THRUST = 2e7;
/** Clear water between the bow and the ice at the start, m, and how far the ship's side overlaps the ice. */
const GAP = 60, OVERLAP = 15;
const BERG = { long: 110, wide: 90 };

/** `side`: the ice catches the starboard bow. `strong`: the same, with a hull equally strong all over. `ram`: straight into it. */
export type Trial = 'sail' | 'side' | 'strong' | 'ram';

export interface Ship extends Structure {
  part: Part[];
  floats: Floats;
  /** The six joints round frame `i`, from the port keel up over the deck and down to starboard. */
  frames: number[][];
  /** The two joints on top of the cabins at each frame that has them, port first. */
  cabins: number[][];
}

/** `strong`: the plating is as strong as the frame, from end to end. */
export function ship(strong = false): Ship {
  const at: number[] = [], kg: number[] = [], beams: Beam[] = [], part: Part[] = [];
  const node = (x: number, y: number, z: number, mass: number): number => { at.push(x, SEA - DRAFT + y, z); return kg.push(mass) - 1; };
  // What each frame displaces is what it weighs, so the ship floats level and still water hardly bends it.
  const under = LINES.map(l => l * WIDTH * ((1 + FLOOR) / 2 * BILGE + DRAFT - BILGE));
  const houses: number[][] = [];
  const frames = LINES.map((l, i) => {
    const x = (i - ROOMS / 2) * BAY, half = l * WIDTH / 2, house = i >= HOUSE[0] && i <= HOUSE[1];
    const mass = SEAWATER * BAY * ((under[i - 1] ?? 0) + (under[i + 1] ?? 0) + (i % ROOMS ? 4 : 2) * under[i]!) / 6;
    const deck = SPREAD.deck + (house ? 0 : SPREAD.top);
    const ring = ([[-half * FLOOR, 0, SPREAD.keel], [-half, BILGE, SPREAD.bilge], [-half, DECK, deck], [half, DECK, deck], [half, BILGE, SPREAD.bilge], [half * FLOOR, 0, SPREAD.keel]] as const)
      .map(([z, y, share]) => node(x, y, z, mass * share / 2));
    if (house) houses[i] = [-1, 1].map(side => node(x, TOP, side * 0.8 * half, mass * SPREAD.top / 2));
    return ring;
  });
  const nodes = Float64Array.from(at), mass = Float64Array.from(kg), known = new Map<string, number>();
  const beam = (a: number, b: number, kind: Part): number => {
    const key = a < b ? `${a} ${b}` : `${b} ${a}`, there = known.get(key);
    if (there !== undefined) return there;
    const room = (nodes[a * 3]! + nodes[b * 3]!) / 2 / BAY + ROOMS / 2, plate = kind === 'plate' || kind === 'side';
    let weak = 0.85 + 0.3 * scatter(beams.length);
    if (!strong && kind === 'plate' && Math.min(room, ROOMS - room) < IRON.rooms) weak *= IRON.strength;
    if (!strong && kind !== 'bulkhead' && room > WAIST.room && room < WAIST.room + 1) weak *= WAIST.strength;
    known.set(key, beams.length);
    beams.push(strut(nodes, mass, a, b, AREA[kind], MODEL, { ...STEEL, ...(!strong && plate && RIVETED), weak }, kind !== 'bulkhead'));
    return part.push(kind) - 1;
  };
  const along: Part[] = ['keel', 'side', 'deck', 'deck', 'side', 'keel'];
  frames.forEach((ring, i) => {
    ring.forEach((n, c) => { if (frames[i + 1]) beam(n, frames[i + 1]![c]!, along[c]!); });
    ring.forEach((n, c) => beam(n, ring[(c + 1) % 6]!, 'plate'));
    for (const [a, b] of [[1, 3], [2, 4], [1, 4], [2, 5]] as const) beam(ring[a]!, ring[b]!, 'bulkhead');
    const house = houses[i], next = houses[i + 1];
    if (!house) return;
    beam(house[0]!, house[1]!, 'house');
    house.forEach((n, side) => {
      beam(n, ring[2 + side]!, 'house');
      beam(n, ring[3 - side]!, 'house');
      if (!next) return;
      beam(n, next[side]!, 'house');
      beam(n, frames[i + 1]![2 + side]!, 'house');
      beam(next[side]!, ring[2 + side]!, 'house');
    });
    if (next) beam(house[i & 1]!, next[1 - (i & 1)]!, 'house');
  });
  // A plate resists shear both ways, so a panel keeps its shape with one seam gone.
  frames.slice(1).forEach((aft, room) => aft.forEach((n, c) => {
    const fore = frames[room]!, d = (c + 1) % 6;
    if ((room + c) & 1) beam(fore[d]!, n, 'plate'); else beam(fore[c]!, aft[d]!, 'plate');
  }));
  const rooms: number[] = [], panels: Floats['panels'] = [], passages: NonNullable<Floats['passages']> = [];
  for (let room = 0; room < ROOMS; room++) {
    const fore = frames[room]!, aft = frames[room + 1]!, tris: [number, number, number, Part][] = [];
    fore.forEach((n, c) => {
      const d = (c + 1) % 6, [a, b, e, f] = [n, fore[d]!, aft[d]!, aft[c]!];
      if ((room + c) & 1) tris.push([a, b, e, 'plate'], [a, e, f, 'plate']); else tris.push([a, b, f, 'plate'], [b, e, f, 'plate']);
    });
    for (const ring of [fore, aft]) for (let c = 1; c < 5; c++) tris.push([ring[0]!, ring[c]!, ring[c + 1]!, 'bulkhead']);
    const { volume, wound } = closed(nodes, [...fore, ...aft], tris.map(([a, b, c]) => [a, b, c]));
    wound.forEach(([a, b, c], t) => {
      const kind = tris[t]![3];
      panels.push({ a, b, c, room, edges: [beam(a, b, kind), beam(b, c, kind), beam(c, a, kind)], wet: kind === 'plate' });
    });
    rooms.push(volume);
    for (const [low, high] of [[1, 2], [4, 3]] as const) {
      if (room + 1 < ROOMS) passages.push({ from: room, to: room + 1, a: aft[low]!, b: aft[high]!, along: (SILL - BILGE) / (DECK - BILGE), area: SPILL / 2 });
    }
    passages.push({ from: room, to: null, a: fore[2]!, b: aft[3]!, along: 0.5, area: HATCH });
  }
  return { nodes, mass, beams, part, frames, cabins: houses, floats: { level: SEA, rooms, panels, crack: CRACK, passages } };
}

export class ShipCrash extends MegaCrash {
  declare readonly hull: Ship;

  readonly trial: Trial;
  /** Joints, beams and rooms from these on are the iceberg's. */
  readonly ice: { joint: number; beam: number; room: number };
  readonly speed: number;
  /** The propellers are turning. They stop at the first break. */
  steaming: boolean;

  constructor(core: Core, options: { trial?: Trial; collide?: boolean; settle?: boolean; speed?: number } = {}) {
    const { trial = 'sail', collide = true, settle = false, speed = trial === 'sail' ? 0 : SPEED } = options, liner = ship(trial === 'strong');
    const ice = { joint: liner.mass.length, beam: liner.beams.length, room: liner.floats.rooms.length };
    const berg = trial === 'sail' ? null : iceberg(-LENGTH / 2 - GAP - BERG.long / 2, trial === 'ram' ? 0 : WIDTH / 2 + BERG.wide / 2 - OVERLAP, SEA, MODEL, BERG.long, BERG.wide);
    const shape: Ship = berg ? { ...liner, ...together(liner, berg) } : liner;
    super(core, shape, {
      model: MODEL, rest: () => 1, armOn: 'break', standing: true, rubble: SHIP_RUBBLE, collide, settle,
      sail: k => shape.part[k] === 'house' ? CABIN : 0, floats: shape.floats,
    });
    this.trial = trial;
    this.ice = ice;
    this.speed = speed;
    this.steaming = speed > 0;
    this.damp(0.05);
    if (berg) this.meet();
    if (speed) this.push(-speed, 0, 0, Array.from({ length: ice.joint }, (_, n) => n));
  }

  /** Speed ahead now, m/s: how fast the middle of the ship moves towards where the bow points. */
  get ahead(): number {
    const { frames } = this.hull, p = this.pos, q = this.was, mean = (o: Float64Array, i: number, k: number): number => frames[i]!.reduce((s, n) => s + o[n * 3 + k]!, 0) / 6;
    const way = [0, 1, 2].map(k => mean(p, 0, k) - mean(p, ROOMS, k)) as [number, number, number], long = hypot3(...way);
    return way.reduce((s, d, k) => s + d / long * (mean(p, ROOMS / 2, k) - mean(q, ROOMS / 2, k)), 0) / this.dt;
  }

  /** Beams of the ship that broke, without the ice. */
  get torn(): number { let n = 0; for (let k = 0; k < this.ice.beam; k++) n += this.broken[k]!; return n; }

  protected override drive(): void {
    if (this.brokenCount) this.steaming = false;
    if (!this.steaming || this.tick < 2) return;
    // The screws push at the stern, along the ship.
    const { frames, mass } = this.hull, p = this.pos, [a, b] = [frames[ROOMS - 1]![0]!, frames[ROOMS - 1]![5]!], [c, d] = [frames[ROOMS - 3]![0]!, frames[ROOMS - 3]![5]!];
    const way = [0, 1, 2].map(k => p[c * 3 + k]! + p[d * 3 + k]! - p[a * 3 + k]! - p[b * 3 + k]!) as [number, number, number];
    const force = Math.max(0, Math.min(THRUST, (this.speed - this.ahead) * 4e7)), dv = force * this.dt / (mass[a]! + mass[b]!) / hypot3(...way);
    this.push(way[0] * dv, way[1] * dv, way[2] * dv, [a, b]);
  }

  #height(joints: readonly number[]): number { return joints.reduce((s, n) => s + this.pos[n * 3 + 1]!, 0) / joints.length; }

  /** How deep the keel is under still water at frame `i`, m. */
  draft(i: number): number { return this.seaLevel! - this.#height([this.hull.frames[i]![0]!, this.hull.frames[i]![5]!]); }

  /** Lean to one side, degrees: positive with starboard down. */
  get heel(): number {
    const [, , port, starboard] = this.hull.frames[ROOMS / 2]!, p = this.pos;
    return Math.atan2(p[port! * 3 + 1]! - p[starboard! * 3 + 1]!, p[starboard! * 3 + 2]! - p[port! * 3 + 2]!) * 180 / Math.PI;
  }

  /** Lean along its length, degrees: positive with the bow down. */
  get trim(): number { return Math.asin((this.draft(0) - this.draft(ROOMS)) / LENGTH) * 180 / Math.PI; }

  /** How much of compartment `room` is under water it let in, 0 to 1. */
  flooded(room: number): number { return this.world.compartmentFlooded(room); }
}
