/**
 * Purpose: a megastructure as a few hundred joints and very long live beams, run as a small model, that breaks
 * on flat ground, lands on itself and settles into rubble ground. A structure supplies only its joints, beams,
 * weights and the thickness each joint keeps when crushed.
 * Value: every big structure destructs the same way, with no code of its own for breaking or wreckage.
 * Notes: the engine runs the model at 1/`model` size. With gravity unchanged, everything in it happens
 * sqrt(`model`) times sooner (Froude scaling) and forces and strains are the same. Everything outside is in SI
 * at full size. Wreckage that has become ground cannot be dug up or knocked loose again.
 */

import { Cladding, type Around, type Skin } from './cladding.ts';
import { CommandBatch, SELF_FORCED } from './commands.ts';
import { BEAM_BROKEN, EVENT_BREAK, EVENT_YIELD, type Core } from './core.ts';
import { hypot3 } from './det-math.ts';
import { GasBags, type Bags } from './gas-bags.ts';
import { AERO_DRAG, AERO_PLATE, AERO_STRIP } from './parts/aero.ts';
import { Water } from './water.ts';
import { World } from './world.ts';

export const G = 9.81;

/** As the engine takes it, at model size. */
export interface Beam { a: number; b: number; rest: number; compliance: number; damping: number; yieldStrain: number; breakStrain: number; /** Other wreckage can land on it. */ skin: boolean; /** It pulls but never pushes: a cable, or fabric. */ rope?: boolean }
export interface Structure {
  /** Joint positions as built, m. */
  nodes: Float64Array;
  /** kg per joint. */
  mass: Float64Array;
  beams: Beam[];
  /** Joints that are foundations: they never move. */
  fixed?: number[];
}

/** A wing, or part of one. `frame`: trailing edge, leading edge, and the two ends of its span, which lift is square to: forward crossed with the span is up. */
export interface Wing {
  frame: [number, number, number, number];
  /** Joints that take its pull, with their shares. */
  joints: (readonly [number, number])[];
  /** m², length over width of the whole wing, drag at no lift, and how much of its flap's angle counts. */
  area: number; aspect: number; drag: number; flap: number;
}

/** The steepest rubble lies, as a rise over a run: about 35 degrees. */
const REPOSE = 0.7;

/** A run of joints and beams that is one building, tied to no other. */
export interface Block { joint: number; joints: number; beam: number; beams: number }

/** How close a moving piece comes to a building left out before it is put in, m. More than a street of standing buildings sway by, and than half the gap between the points looked at along a beam. */
const REACH = 30;
/** Squares the ground is divided into to find the buildings near a point, m. */
const LOT = 50;
/** Seconds a building stands unharmed, with nothing near it, before it is left out again, and how far from its place it may then be, m. */
const QUIET = 8, PLACE = 0.5;

/** Air at sea level. */
const EARTH = { level: 0, density: 1.225, thins: 8500, sound: 340 };

/** Drag of water rubbing along a hull, as a share of the pressure of its speed. */
const SKIN_DRAG = 0.003;

/** How wreckage turns into ground. Lengths in m, speeds in m/s. */
export interface Rubble {
  /** Ground points along a side, and their spacing. */
  points: number; cell: number;
  /** Density of the crushed structure with its voids, kg/m³ (assumed). */
  bulk: number;
  /** Tallest mound one joint leaves. */
  mound: number;
  /** A joint is at rest this close to the ground, this slow, for `calm` steps. Four times as many on top of other wreckage. */
  near: number; slow: number; calm: number;
  /** Fastest the ground comes up, m a step, and the room it leaves under anything live. */
  rise: number; clear: number;
  /** Only what has dropped this far from where it was built is wreckage; the rest is still standing. */
  dropped: number;
  /** A joint higher above the ground than this is hanging on something, and stays live. */
  high: number;
}

/** Watertight compartments, for a structure that floats. */
export interface Floats {
  /** Still water level it starts in, m. */
  level: number;
  /** Volume of each compartment, m³. */
  rooms: number[];
  /**
   * The closed surface round each compartment: joints wound outward, and the beams along a-b, b-c and c-a. One that
   * breaks lets the sea in; without `edges` nothing does. `wet`: it is the outside, which water drags on.
   */
  panels: { a: number; b: number; c: number; room: number; edges?: [number, number, number]; wet: boolean }[];
  /** How wide a broken edge gapes, m. Left out, a torn panel is open all over and water inside has no level. */
  crack?: number;
  /** Openings that are always there: between two rooms, or to the sea with `to` null, `along` of the way from joint `a` to `b`, m². */
  passages?: { from: number; to: number | null; a: number; b: number; along: number; area: number }[];
}

export interface MegaOptions {
  /** How many times smaller the model is. */
  model: number;
  /** How high each joint rides above what it lies on, m. */
  rest: (joint: number) => number;
  /** When wreckage starts to matter: at the first ground touch of a falling structure, or at the first break of a standing one. */
  armOn: 'touch' | 'break';
  rubble: Rubble;
  /** Gravity once it is on, m/s²: the Earth's by default. */
  gravity?: number;
  /** Shape of the ground before anything lands on it, m. Needs `settle`. */
  relief?: (x: number, z: number) => number;
  /** Loose contents riding on each joint, kg, on top of the structure's own mass. See `carry`. */
  cargo?: Float64Array;
  /** Gravity is on from the start. */
  standing?: boolean;
  /** How wide beam `k` is to a blast, m; without it only the joints' own small footprints catch one. */
  width?: (beam: number) => number;
  /** How wide beam `k` is to wind and water, m, drag coefficient included; `width` by default. Leave out what others shelter. */
  sail?: (beam: number) => number;
  /** Panels that hold the wind out and tear off. `sail` is then the bare frame, which catches wind only where they have gone. */
  cladding?: Skin;
  /** Buildings left out of the simulation, standing in `pose`, until something comes near them. They must hold every joint and beam. */
  blocks?: readonly Block[];
  /** Where each joint stands, m, when that is not where it was built. */
  pose?: Float64Array;
  /** It starts afloat on these. Needs `sail`, and no `blocks`. */
  floats?: Floats;
  /** Bags of gas hold it up in the air of their sky. Needs `sail`, and no `blocks` or `floats`. */
  gas?: Bags;
  /** The last joints and beams: a craft that is not there until `enter`, meets nothing by itself, and flies on these wings. Needs `sail`, and no `blocks`. */
  later?: Block & { wings: Wing[] };
  /** Structure stops structure. */
  collide?: boolean;
  /** Wreckage that has come to rest leaves the simulation and raises the ground instead. */
  settle?: boolean;
}

/** A swell: the way it travels, its length and its height from trough to crest, m, and how peaked it is (0 to 1). */
export interface Swell { x: number; z: number; length: number; height: number; steepness: number }

/** Moving from one setting to another, over so many steps. */
interface Ramp { from: number[]; to: number[]; start: number; steps: number }
const along = (r: Ramp, tick: number): number[] => {
  const t = Math.min(1, (tick - r.start) / r.steps);
  return r.to.map((v, i) => r.from[i]! + (v - r.from[i]!) * t);
};

/** Fixed scatter in 0..1: no two welds are equally good, so tears do not run in perfect rings. */
export function scatter(n: number): number {
  let h = Math.imul(n + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** A beam of `area` m² of metal between two joints of a structure, for an engine running 1/`model` size. */
export function strut(nodes: Float64Array, mass: Float64Array, a: number, b: number, area: number, model: number,
  steel: { young: number; yield: number; break: number; weak: number }, skin = false): Beam {
  const rest = hypot3(nodes[a * 3]! - nodes[b * 3]!, nodes[a * 3 + 1]! - nodes[b * 3 + 1]!, nodes[a * 3 + 2]! - nodes[b * 3 + 2]!);
  const stiffness = steel.young * area / rest * model;
  return { a, b, rest: rest / model, compliance: 1 / stiffness, damping: 0.04 * Math.sqrt(stiffness * Math.min(mass[a]!, mass[b]!)),
    yieldStrain: steel.yield * steel.weak, breakStrain: steel.break * steel.weak, skin };
}

export class MegaCrash {
  readonly world: World;
  readonly hull: Structure;
  readonly gravity: number;
  /** Everything the joints weigh now, contents included, kg. */
  totalMass: number;
  /** The part of each joint's mass that is loose contents, kg. It never becomes rubble here: whoever loads it says where it goes. */
  readonly cargo: Float64Array;
  /** Time one step covers, s. */
  readonly dt: number;
  /** Joint positions now and one step ago, m. */
  pos: Float64Array;
  was: Float64Array;
  /** What to draw, between the two. */
  readonly shown: Float64Array;
  readonly broken: Uint8Array;
  brokenCount = 0;
  tick = 0;
  /** Gravity is on. */
  falling: boolean;
  /** Step wreckage started to matter, and the speed and energy (J) just before it. */
  impact: { tick: number; speed: number; energy: number } | null = null;
  /** How high each joint rides above what it lies on, m. */
  readonly rest: Float64Array;
  /** Joints that have become ground. */
  readonly settled: Uint8Array;
  settledCount = 0;
  /** Rubble ground heights, m, or null without rubble; `groundTick` is the last step they changed. */
  readonly ground: Float64Array | null;
  groundTick = 0;
  /** The ground before anything landed, m, or null where it was flat. */
  readonly relief: Float64Array | null = null;
  readonly #model: number;
  /** How wreckage turns into ground. */
  readonly heap: Rubble;
  readonly #half: number;
  readonly #armOn: 'touch' | 'break';
  readonly #collide: boolean;
  readonly #fixed: Set<number>;
  readonly #due = new Map<number, number>();
  readonly #calm: Float64Array;
  /** Settled joints still holding a live one: fixed in place, not yet deleted. */
  readonly #anchors = new Set<number>();
  /** Joints in the simulation that are not ground yet, and beams in it that hold. */
  live: number[] = [];
  bars: number[] = [];
  /** The engine's slot for each joint and beam, -1 when it is not in there, and the beam in each of its beam slots. */
  readonly #slot: Int32Array;
  readonly #bar: Int32Array;
  readonly #beamIn: number[] = [];
  /** The engine's slots of ropes: slack, one carries nothing. */
  readonly #ropes = new Set<number>();
  readonly blocks: readonly Block[];
  /** 1 for each building left out for now. */
  readonly out: Uint8Array;
  readonly #blockOf: Int32Array;
  /** Per building: steps since something was near, 0 once it is hurt for good. */
  readonly #left: Float64Array;
  readonly #hurt: Uint8Array;
  readonly #lots = new Map<number, number[]>();
  readonly #tops: Float64Array;
  /** Ground points under buildings left out: rubble does not rise there. */
  readonly #kept: Uint8Array | null;
  readonly #home: Float64Array;
  readonly #width: ((beam: number) => number) | undefined;
  #damping = 0;
  readonly #beamsOf: number[][];
  readonly #sail: ((beam: number) => number) | undefined;
  /** The panels, for a structure that has any. */
  readonly clad: Cladding | null = null;
  #caught = false;
  readonly #floats: Floats | undefined;
  /** The bags of gas, for a structure that hangs from any. */
  readonly bags: GasBags | null = null;
  /** Wind along x and z, m/s, and its gusts as a share of it. */
  #wind: Ramp | null = null;
  /** Water level, m, and how much of the swell's height has built up. */
  #sea: Ramp | null = null;
  /** The swells the sea carries. */
  swells: readonly Swell[] = [];
  readonly #later: (Block & { wings: Wing[] }) | undefined;
  /** Drag and wing elements in the engine so far, and the first wing's. */
  #elements = 0;
  #wing = -1;
  /** Beams that broke during the last step. */
  readonly fresh: number[] = [];
  /** Beams cut since the last step. */
  readonly #cut: number[] = [];

  constructor(core: Core, structure: Structure, options: MegaOptions) {
    const { model, armOn, rubble: heap, collide = false, settle = false } = options;
    this.gravity = options.gravity ?? G;
    this.cargo = options.cargo?.slice() ?? new Float64Array(structure.mass.length);
    if (options.cargo) structure = { ...structure, mass: structure.mass.map((m, n) => m + this.cargo[n]!) };
    this.hull = structure;
    this.#model = model;
    this.dt = Math.sqrt(model) / 60;
    this.heap = heap;
    this.#half = heap.cell * (heap.points - 1) / 2;
    this.#armOn = armOn;
    this.falling = options.standing ?? false;
    this.#fixed = new Set(structure.fixed);
    this.world = new World(core);
    this.#width = options.width;
    const b = new CommandBatch();
    if (settle) b.setTerrain(heap.points, heap.points, -this.#half / model, -this.#half / model, heap.cell / model, 0.7);
    else b.setTerrain(65, 65, -256_000 / model, -256_000 / model, 8000 / model, 0.7);
    this.ground = settle ? new Float64Array(heap.points * heap.points) : null;
    if (this.ground && options.relief) {
      for (let k = 0; k < this.ground.length; k++) this.ground[k] = options.relief((k % heap.points) * heap.cell - this.#half, Math.floor(k / heap.points) * heap.cell - this.#half);
      this.relief = this.ground.slice();
      b.allTerrainHeights(this.ground.map(h => h / model));
    }
    b.setMaxSpeed(20_000 / Math.sqrt(model));
    const { nodes, mass, beams } = structure;
    this.rest = Float64Array.from(mass, (_, n) => options.rest(n));
    this.settled = new Uint8Array(mass.length);
    this.#collide = collide;
    this.#sail = options.sail ?? options.width;
    this.#calm = new Float64Array(mass.length);
    this.#beamsOf = Array.from(mass, () => []);
    beams.forEach((s, k) => { this.#beamsOf[s.a]!.push(k); this.#beamsOf[s.b]!.push(k); });
    if (options.cladding) this.clad = new Cladding(options.cladding, structure, this.#areas());
    if (collide) b.setContact(0.6, 40 / Math.sqrt(model));
    this.#apply(b);
    this.broken = new Uint8Array(beams.length);
    this.#slot = new Int32Array(mass.length).fill(-1);
    this.#bar = new Int32Array(beams.length).fill(-1);
    const all: Block = { joint: 0, joints: mass.length, beam: 0, beams: beams.length }, blocks = options.blocks ?? [];
    this.blocks = blocks;
    this.out = new Uint8Array(blocks.length);
    this.#left = new Float64Array(blocks.length);
    this.#hurt = new Uint8Array(blocks.length);
    this.#tops = new Float64Array(blocks.length);
    this.#blockOf = new Int32Array(mass.length).fill(-1);
    this.#home = options.pose ?? nodes;
    this.#kept = settle && blocks.length ? new Uint8Array(heap.points * heap.points) : null;
    this.pos = this.#home.slice();
    this.was = this.#home.slice();
    this.shown = this.#home.slice();
    const later = this.#later = options.later;
    if (!blocks.length) this.#insert(later ? { joint: 0, joints: later.joint, beam: 0, beams: later.beam } : all);
    blocks.forEach((_, i) => { this.#survey(i); this.#leave(i); });
    this.totalMass = mass.reduce((a, m, n) => a + (later && n >= later.joint ? 0 : m), 0);
    this.#floats = options.floats;
    if (options.floats) this.#launch(options.floats);
    if (options.gas) {
      this.bags = new GasBags(options.gas, this.pos, this.gravity);
      this.#fill(this.bags);
      this.#catch();
    }
  }

  /** Closes the compartments and puts the sea round them. */
  #launch({ level, rooms, panels, crack, passages = [] }: Floats): void {
    const b = new CommandBatch(), slot = this.#slot;
    for (const volume of rooms) b.addCompartment(volume / this.#model ** 3);
    for (const { a, b: second, c, room, edges } of panels) b.addHullTri(slot[a]!, slot[second]!, slot[c]!, room, edges?.map(k => this.#bar[k]!) as [number, number, number] | undefined);
    if (crack) b.setCrack(crack / this.#model);
    for (const { from, to, a, b: second, along, area } of passages) b.addPassage(from, to, slot[a]!, slot[second]!, along, area / this.#model ** 2);
    this.#apply(b);
    this.#catch();
    this.#sea = { from: [level, 1], to: [level, 1], start: 0, steps: 1 };
  }

  /** Loads the bags' joints with the gas in them and the air they drag along. */
  #fill(bags: GasBags): void {
    let cargo: Float64Array | null = null;
    bags.of.bags.forEach(({ joints }, i) => { if (this.cargo[joints[0]!] !== bags.carried[i]) for (const n of joints) (cargo ??= this.cargo.slice())[n] = bags.carried[i]!; });
    if (cargo) this.carry(cargo);
  }

  /** The craft left out so far arrives: its joints as placed in `nodes` (its own only), m, moving at `velocity`, m/s. */
  enter(nodes: Float64Array, velocity: readonly [number, number, number]): void {
    const { joint, joints, wings } = this.#later!, end = joint + joints;
    if (this.present) throw new Error('it is already here');
    this.pos.set(nodes, joint * 3);
    for (let n = joint; n < end; n++) for (let k = 0; k < 3; k++) this.was[n * 3 + k] = this.pos[n * 3 + k]! - velocity[k]! * this.dt;
    this.shown.set(nodes, joint * 3);
    this.#insert(this.#later!);
    this.#catch();
    const b = new CommandBatch(), slot = this.#slot;
    for (let n = joint; n < end; n++) { const kg = this.hull.mass[n]!; b.addForce(slot[n]!, ...velocity.map(v => kg * v / this.dt) as [number, number, number]); this.totalMass += kg; }
    this.#drag(b, joint, end);
    this.#wing = this.#elements;
    for (const { frame, joints: on, area, aspect, drag, flap } of wings) {
      b.addAeroElement(AERO_STRIP, [area * this.#model, aspect, drag, flap, 0.008]);
      for (const [n, share] of on) b.addAeroNode(this.#elements, slot[joint + n]!, share);
      b.setAeroFrame(this.#elements++, frame.map(n => slot[joint + n]!));
    }
    this.#apply(b);
  }

  /** The craft that came later is here. */
  get present(): boolean { return this.#later !== undefined && this.#slot[this.#later.joint]! >= 0; }

  /** Sets the flap of each of its wings, radians: positive lifts more. */
  protected flaps(angles: ArrayLike<number>): void {
    const b = new CommandBatch();
    for (let i = 0; i < angles.length; i++) b.setAeroDeflection(this.#wing + i, angles[i]!);
    this.#apply(b);
  }

  #apply(b: CommandBatch): Uint32Array {
    const { rejected, results } = this.world.apply(b);
    if (rejected) throw new Error(`the structure was refused: ${rejected} commands`);
    return results;
  }

  /** Puts joints and beams into the engine, where they stand now. */
  #insert(part: Block): void {
    const m = this.#model, { mass, beams } = this.hull, p = this.pos, a = new CommandBatch(), b = new CommandBatch(), c = new CommandBatch();
    const joints = Array.from({ length: part.joints }, (_, i) => part.joint + i), bars = Array.from({ length: part.beams }, (_, i) => part.beam + i);
    for (const n of joints) a.addNode(p[n * 3]! / m, p[n * 3 + 1]! / m, p[n * 3 + 2]! / m, this.#fixed.has(n) ? 0 : 1 / mass[n]!, this.rest[n]! / m);
    // The engine uses the slots of what has gone again.
    this.#apply(a).forEach((slot, i) => { this.#slot[joints[i]!] = slot; });
    for (const k of bars) b.addBeam(this.#slot[beams[k]!.a]!, this.#slot[beams[k]!.b]!, beams[k]!);
    this.#apply(b).forEach((slot, i) => { this.#bar[bars[i]!] = slot; this.#beamIn[slot] = bars[i]!; });
    this.live.push(...joints);
    this.bars.push(...bars);
    // The engine's blast is scaled down with the model (yield by model cubed), which leaves each impulse model^1.5 short.
    if (this.#width) for (const k of bars) c.setBeamBlastWidth(this.#bar[k]!, this.#width(k) * m ** 1.5);
    if (this.#collide) {
      c.allCollide('beams', this.#beamIn.map((k, slot) => this.#bar[k] === slot && !this.broken[k] && beams[k]!.skin));
      for (const n of joints) c.setPartTags(this.#slot[n]!, 1, n);
    }
    for (const k of bars) if (beams[k]!.rope) { c.setBeamRope(this.#bar[k]!, true); this.#ropes.add(this.#bar[k]!); }
    if (this.#damping) for (const n of joints) c.setStructDamp(this.#slot[n]!, 1, this.#damping);
    this.#apply(c);
  }

  /** Finds the ground a building takes up, once. */
  #survey(i: number): void {
    const { joint, joints } = this.blocks[i]!, p = this.#home;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, top = 0;
    for (let n = joint; n < joint + joints; n++) {
      this.#blockOf[n] = i;
      x0 = Math.min(x0, p[n * 3]!); x1 = Math.max(x1, p[n * 3]!); top = Math.max(top, p[n * 3 + 1]!);
      z0 = Math.min(z0, p[n * 3 + 2]!); z1 = Math.max(z1, p[n * 3 + 2]!);
    }
    this.#boxes.push([x0, x1, z0, z1]);
    this.#tops[i] = top + REACH;
    for (let u = Math.floor((x0 - REACH) / LOT); u * LOT <= x1 + REACH; u++) for (let v = Math.floor((z0 - REACH) / LOT); v * LOT <= z1 + REACH; v++) {
      const k = lot(u, v), there = this.#lots.get(k);
      if (there) there.push(i); else this.#lots.set(k, [i]);
    }
  }
  readonly #boxes: [number, number, number, number][] = [];

  /** Marks the ground under a building as taken (1) or free (-1). */
  #claim(i: number, by: 1 | -1): void {
    if (!this.#kept) return;
    const [x0, x1, z0, z1] = this.#boxes[i]!, { cell, points } = this.heap, at = (v: number): number => (v + this.#half) / cell;
    for (let v = Math.max(0, Math.floor(at(z0))); v <= Math.min(points - 1, Math.ceil(at(z1))); v++) for (let u = Math.max(0, Math.floor(at(x0))); u <= Math.min(points - 1, Math.ceil(at(x1))); u++) this.#kept[u + v * points]! += by;
  }

  #leave(i: number): void {
    this.out[i] = 1;
    this.#claim(i, 1);
  }

  /** Puts building `i` into the simulation, if it is left out. */
  wake(i: number): void {
    if (!this.out[i]) return;
    this.out[i] = 0;
    this.#left[i] = 0;
    this.#claim(i, -1);
    this.#insert(this.blocks[i]!);
  }

  /** Wakes the buildings something comes near, and leaves out again those that came to no harm. */
  #look(): void {
    if (!this.blocks.length || !this.live.length) return;
    const p = this.pos, q = this.was, { beams } = this.hull, near = new Uint8Array(this.blocks.length);
    const point = (from: number, x: number, y: number, z: number): void => {
      for (const i of this.#lots.get(lot(Math.floor(x / LOT), Math.floor(z / LOT))) ?? []) {
        if (i === from || near[i] || y > this.#tops[i]!) continue;
        const [x0, x1, z0, z1] = this.#boxes[i]!;
        if (x > x0 - REACH && x < x1 + REACH && z > z0 - REACH && z < z1 + REACH) near[i] = 1;
      }
    };
    /** Here, and where it will be in three steps. */
    const both = (from: number, x: number, y: number, z: number, u: number, v: number, w: number): void => {
      point(from, x, y, z);
      if (Math.abs(u) + Math.abs(v) + Math.abs(w) > 1) point(from, x + 3 * u, y + 3 * v, z + 3 * w);
    };
    for (const n of this.live) both(this.#blockOf[n]!, p[n * 3]!, p[n * 3 + 1]!, p[n * 3 + 2]!, p[n * 3]! - q[n * 3]!, p[n * 3 + 1]! - q[n * 3 + 1]!, p[n * 3 + 2]! - q[n * 3 + 2]!);
    for (const k of this.bars) {
      const { a, b, skin } = beams[k]!;
      if (!skin || this.broken[k]) continue;
      const m = (o: Float64Array, d: number): number => (o[a * 3 + d]! + o[b * 3 + d]!) / 2, x = m(p, 0), y = m(p, 1), z = m(p, 2);
      both(this.#blockOf[a]!, x, y, z, x - m(q, 0), y - m(q, 1), z - m(q, 2));
    }
    for (let i = 0; i < near.length; i++) {
      if (this.out[i]) { if (near[i]) this.wake(i); continue; }
      this.#left[i] = near[i] ? 0 : this.#left[i]! + 1;
      if (this.#hurt[i] || this.#left[i]! * this.dt < QUIET) continue;
      const { joint, joints, beam, beams: count } = this.blocks[i]!;
      let still = true;
      for (let k = joint * 3; still && k < (joint + joints) * 3; k++) still = Math.abs(p[k]! - this.#home[k]!) < PLACE;
      if (!still) continue;
      const b = new CommandBatch();
      b.retireVessel(this.#slot[joint]!);
      this.#apply(b);
      this.#slot.fill(-1, joint, joint + joints);
      this.#bar.fill(-1, beam, beam + count);
      this.live = this.live.filter(n => this.#blockOf[n] !== i);
      this.bars = this.bars.filter(k => k < beam || k >= beam + count);
      for (const o of [this.pos, this.was, this.shown]) o.set(this.#home.subarray(joint * 3, (joint + joints) * 3), joint * 3);
      this.#leave(i);
    }
  }

  /** The engine's slot for beam `k`, or -1: where to find it in a snapshot. */
  slotOf(k: number): number { return this.#bar[k]!; }

  /** How many times smaller the engine's model is. */
  get scale(): number { return this.#model; }
  /** It floats, so water holds it up instead of drowning it. */
  get floating(): boolean { return this.#floats !== undefined; }
  /** It hangs in the air, far above any ground. */
  get airborne(): boolean { return this.bags !== null; }
  /** Wind and water have something to push on. */
  get exposed(): boolean { return this.#sail !== undefined; }

  /** Flex lost to the structure, 1/s. */
  protected damp(rate: number): void {
    const b = new CommandBatch();
    this.#damping = rate * Math.sqrt(this.#model);
    if (this.blocks.length || this.#later) for (const n of this.live) b.setStructDamp(this.#slot[n]!, 1, this.#damping);
    else b.setStructDamp(0, this.hull.mass.length, this.#damping);
    this.world.apply(b);
  }

  /** Fills `shown` with the joints `part` (0 to 1) of the way from the last step to this one. */
  blend(part: number): void {
    for (let i = 0; i < this.pos.length; i++) this.shown[i] = this.was[i]! + (this.pos[i]! - this.was[i]!) * part;
  }

  /** Severs these beams, as charges or a blow would. What follows is up to the physics. */
  cut(beams: readonly number[]): void {
    const b = new CommandBatch();
    if (this.blocks.length) for (const k of beams) this.wake(this.#blockOf[this.hull.beams[k]!.a]!);
    for (const k of beams) if (!this.broken[k]) {
      if (this.#bar[k]! >= 0) b.breakBeam(this.#bar[k]!);
      if (this.blocks.length) this.#hurt[this.#blockOf[this.hull.beams[k]!.a]!] = 1;
      this.broken[k] = 1;
      this.brokenCount++;
      this.#cut.push(k);
    }
    this.world.apply(b);
  }

  /**
   * An explosion of `kg` of TNT: the engine's own blast, felt out to `radius` m. Beams with a `width` catch it
   * with the momentum they would at full size; the front arrives a little early.
   */
  blast(x: number, y: number, z: number, kg: number, radius: number): void {
    this.#boxes.forEach(([x0, x1, z0, z1], i) => {
      if (Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(0, y - this.#tops[i]!), Math.max(z0 - z, 0, z - z1)) < radius) this.wake(i);
    });
    const m = this.#model, b = new CommandBatch();
    b.blast(x / m, y / m, z / m, kg / m ** 3, radius / m);
    this.world.apply(b);
  }

  /**
   * Sets the loose contents riding on each joint, kg. They weigh on it and move with it. Mass comes and goes at the
   * joint's own speed; a caller that lands something moving differently adds the push itself.
   */
  carry(cargo: Float64Array): void {
    const b = new CommandBatch(), { mass } = this.hull;
    for (let n = 0; n < mass.length; n++) {
      const more = cargo[n]! - this.cargo[n]!;
      if (more === 0) continue;
      this.cargo[n] = cargo[n]!;
      mass[n]! += more;
      this.totalMass += more;
      if (!this.settled[n] && !this.#fixed.has(n) && this.#slot[n]! >= 0) b.setInvMass(this.#slot[n]!, 1 / mass[n]!);
    }
    this.#apply(b);
  }

  /** Raises the ground about (x, z) by `volume` m³ of something loose, once nothing live is in its way. */
  bury(x: number, z: number, volume: number): void { this.#deposit(x, z, volume); }

  /** Two bodies built apart can hit each other from the start, not only once something has broken. */
  protected meet(): void { const b = new CommandBatch(); b.setSelfCollide(SELF_FORCED); this.#apply(b); }

  /** Changes the speed of these joints (all of them by default) by this much, m/s. */
  push(x: number, y: number, z: number, joints?: readonly number[]): void {
    const b = new CommandBatch(), { mass } = this.hull;
    for (const n of joints ?? this.live) if (!this.settled[n] && this.#slot[n]! >= 0) b.addForce(this.#slot[n]!, mass[n]! * x / this.dt, mass[n]! * y / this.dt, mass[n]! * z / this.dt);
    this.world.apply(b);
  }

  /**
   * A wind along (x, z), m/s, the same at every height, with gusts of this share of it, building up over `over` seconds. It pushes on every joint for the beams that meet there.
   */
  wind(x: number, z: number, gust = 0, over = 10): void {
    this.#catch();
    this.#wind = { from: this.#wind ? along(this.#wind, this.tick) : [0, 0, 0], to: [x, z, gust], start: this.tick, steps: Math.max(1, over / this.dt) };
  }

  /**
   * Water up to `level` m with these swells (four at most) on it, rising over `over` seconds from the ground. It drags
   * on what is under it. Only a structure with `floats` floats, and nothing holds water back.
   */
  flood(level: number, swells: readonly Swell[] = [], over = 20): void {
    this.#catch();
    this.swells = swells;
    this.#sea = { from: this.#sea ? [this.seaLevel!, 0] : [0, 0], to: [level, 1], start: this.tick, steps: Math.max(1, over / this.dt) };
  }

  /** Still water level now, m, or null without water. */
  get seaLevel(): number | null { return this.#sea && along(this.#sea, this.tick)[0]!; }
  /** How much of the swells' height has built up, 0 to 1. */
  get swelling(): number { return this.#sea ? along(this.#sea, this.tick)[1]! : 0; }
  /** Wind now, without its gusts, m/s along x and z. */
  get windNow(): [number, number] { const [x, z] = this.#wind ? along(this.#wind, this.tick) : [0, 0]; return [x!, z!]; }

  /** Drag area at each joint, m²: half of every beam that meets there. */
  #areas(): Float64Array {
    const { beams, mass } = this.hull, area = new Float64Array(mass.length);
    beams.forEach((s, k) => { if (!this.broken?.[k]) for (const n of [s.a, s.b]) area[n]! += this.#sail!(k) * s.rest * this.#model / 2; });
    return area;
  }

  /** Gives each joint the drag of half of every beam that meets there. Only once asked, so a calm structure costs and does what it always did. */
  #catch(): void {
    if (this.#caught) return;
    this.#caught = true;
    if (!this.#sail) throw new Error('this structure has no surfaces for wind or water');
    // Force is as at full size and speeds are sqrt(model) lower, so areas are `model` times larger than at full size.
    // To float, the model must displace its full weight: air and water are model cubed denser, and areas truly to scale.
    const m = this.#model, size = this.#floats ? m ** -2 : m;
    const b = new CommandBatch();
    this.#drag(b, 0, this.#later?.joint ?? this.hull.mass.length);
    let element = this.#elements;
    // A hull slips along and resists being pushed sideways, so its outside drags panel by panel.
    for (const { a, b: second, c, wet } of this.#floats?.panels ?? []) if (wet) {
      const [i, j, k] = [a, second, c].map(n => this.#slot[n]!) as [number, number, number], p = this.pos;
      const [u, v] = [second, c].map(n => [0, 1, 2].map(d => p[n * 3 + d]! - p[a * 3 + d]!)) as [number[], number[]];
      const face = hypot3(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
      b.addAeroElement(AERO_PLATE, [face * size, SKIN_DRAG]);
      for (const n of [i, j, k]) b.addAeroNode(element, n, 1);
      b.setAeroFrame(element, [i, j, i, k]);
      b.setAeroDeflection(element++, 1);
    }
    // With cladding, the engine's elements feel only water: the air's push is worked out panel by panel.
    const sky = this.bags?.of.sky ?? EARTH;
    b.setAir(this.clad ? 0 : sky.density * Math.exp(sky.level / sky.thins) * this.#dense, sky.thins / this.#model, [0, 0, 0], sky.sound / Math.sqrt(this.#model));
    if (this.world.apply(b).rejected) throw new Error('the drag surfaces were refused');
  }

  /** Drag at these joints, each its own element. */
  #drag(b: CommandBatch, from: number, to: number): void {
    const area = this.#areas(), size = this.#floats ? this.#model ** -2 : this.#model;
    for (let n = from; n < to; n++) if (area[n]! > 0 && !this.settled[n] && !this.#fixed.has(n)) {
      b.addAeroElement(AERO_DRAG, [area[n]! * size]);
      b.addAeroNode(this.#elements++, this.#slot[n]!, 1);
    }
  }

  /** How many times denser than at full size air and water are in the model. */
  get #dense(): number { return this.#floats ? this.#model ** 3 : 1; }

  /** Sends the engine this step's wind and water, while they change. */
  #weather(): void {
    const m = this.#model, slow = Math.sqrt(m), b = new CommandBatch(), { tick } = this;
    let sent = false;
    if (this.#wind && tick <= this.#wind.start + this.#wind.steps + 1) {
      const [x, z, gust] = along(this.#wind, tick);
      b.setWeather({ east: x! / slow, north: -z! / slow, gust: gust! });
      sent = true;
    }
    if (this.#sea && tick <= this.#sea.start + this.#sea.steps + 1) {
      const [level, share] = along(this.#sea, tick);
      b.setWater(level! / m, 1025 * this.#dense);
      for (const s of this.swells) b.addWave(s.x, s.z, s.length / m, s.height * share! / 2 / m, s.steepness);
      sent = true;
    }
    if (sent && this.world.apply(b).rejected) throw new Error('the weather was refused');
  }

  /** Presses this step's weather on the cladding, and on the frame where that has gone. */
  #press(clad: Cladding): void {
    const m = this.#model, slow = Math.sqrt(m), b = new CommandBatch(), level = this.seaLevel;
    const water = new Water(), step = Number(this.world.stepCount);
    water.set((level ?? 0) / m);
    for (const s of this.swells) water.addWave(s.x, s.z, s.length / m, s.height * this.swelling / 2 / m, s.steepness);
    const around: Around = {
      wind: (x, y, z) => { const [u, v, w] = this.world.windAt(x / m, y / m, z / m); return [u * slow, v * slow, w * slow]; },
      sea: (x, z) => level === null ? -Infinity : water.height(x / m, z / m, step) * m,
      push: (n, x, y, z) => { if (!this.settled[n] && !this.#fixed.has(n)) b.addForce(this.#slot[n]!, x, y, z); },
    };
    clad.press(this.pos, this.was, this.dt, around);
    this.world.apply(b);
  }

  /** Weight piled on by `pile` so far, N. */
  extra = 0;
  #share = 0;

  /**
   * Weight piling on these joints: `ramp` of each one's own weight more every second until something breaks.
   * What is there stays until its joint has dropped away. Call from `drive`.
   */
  protected pile(joints: readonly number[], ramp: number): void {
    const b = new CommandBatch(), { mass } = this.hull;
    const share = this.#share = this.#share + (this.brokenCount ? 0 : ramp * this.dt);
    this.extra = 0;
    for (const n of joints) {
      if (!this.carries(n)) continue;
      const force = share * mass[n]! * G;
      this.extra += force;
      b.addForce(this.#slot[n]!, 0, -force, 0);
    }
    this.world.apply(b);
  }

  /** Whether piled weight still rides joint `n`: it is let go once the joint has dropped away. */
  carries(n: number): boolean { return !this.settled[n] && this.hull.nodes[n * 3 + 1]! - this.pos[n * 3 + 1]! <= 80; }

  /**
   * Lets a structure take up its own weight before the clock starts. Joints from `waiting` on (something that
   * will be dropped on it) weigh nothing until it has, and are then another body from the start.
   */
  protected standUp(waiting: number): void {
    const hold = (on: boolean): void => {
      const b = new CommandBatch(), { mass } = this.hull;
      for (let n = waiting; n < mass.length; n++) b.setInvMass(this.#slot[n]!, on ? 0 : 1 / mass[n]!);
      this.world.apply(b);
    };
    hold(true);
    this.damp(1);
    for (let i = 0; i < 450; i++) this.step();
    this.tick = 0;
    this.damp(0.05);
    hold(false);
    // Another body from the start, not wreckage that appears at the first break.
    if (waiting < this.hull.mass.length && this.#collide) { const b = new CommandBatch(); b.setSelfCollide(SELF_FORCED); this.world.apply(b); }
  }

  /** What a structure does to itself before each step (motors and the like). */
  protected drive(): void {}

  step(): void {
    this.#look();
    this.drive();
    this.#weather();
    if (this.clad) {
      this.clad.fresh.length = 0;
      if (this.#caught) this.#press(this.clad);
    }
    if (this.bags) {
      const b = new CommandBatch();
      this.bags.press(this.pos, this.broken, this.dt, (n, x, y, z) => b.addForce(this.#slot[n]!, x, y, z));
      this.#apply(b);
      this.#fill(this.bags);
    }
    if (this.falling && this.gravity === G) this.world.step();
    else this.world.stepInFrame({ pivot: [0, 0, 0], residual: [0, this.falling ? -this.gravity : 0, 0], omega: [0, 0, 0], alpha: [0, 0, 0] });
    this.tick++;
    this.was.set(this.pos);
    const p = this.world.positions();
    for (const n of this.live) for (let k = 0, s = this.#slot[n]! * 3; k < 3; k++) this.pos[n * 3 + k] = p[s + k]! * this.#model;
    this.fresh.length = 0;
    this.fresh.push(...this.#cut.splice(0));
    for (const e of this.world.events()) if (e.kind === EVENT_BREAK || e.kind === EVENT_YIELD) {
      const k = this.#beamIn[e.index]!;
      if (this.blocks.length) this.#hurt[this.#blockOf[this.hull.beams[k]!.a]!] = 1;
      if (e.kind === EVENT_YIELD || this.broken[k]) continue;
      this.broken[k] = 1;
      this.brokenCount++;
      this.fresh.push(k);
    }
    this.clad?.shake(this.pos, this.fresh);
    if (this.falling && !this.impact) {
      let hit = this.#armOn === 'break' && this.brokenCount > 0;
      if (this.#armOn === 'touch') for (let n = 0; n < this.hull.mass.length; n++) hit ||= this.pos[n * 3 + 1]! - this.rest[n]! - this.groundAt(this.pos[n * 3]!, this.pos[n * 3 + 2]!) < 1;
      if (hit) {
        this.impact = { tick: this.tick, ...this.#motion() };
        // An unbroken structure cannot reach itself, so the search starts here.
        if (this.#collide) { const b = new CommandBatch(); b.setSelfCollide(SELF_FORCED); this.world.apply(b); }
      }
    }
    if (this.ground && this.impact) this.#settle(this.ground);
  }

  /** Settled volume still held back because something live lies over it, m³. */
  get waiting(): number {
    let height = 0;
    for (const left of this.#due.values()) height += left;
    return height * this.heap.cell * this.heap.cell;
  }

  /** Height of the rubble ground, m. */
  groundAt(x: number, z: number): number {
    const g = this.ground;
    if (!g) return 0;
    const u = Math.max(0, Math.min(this.heap.points - 1.001, (x + this.#half) / this.heap.cell)), v = Math.max(0, Math.min(this.heap.points - 1.001, (z + this.#half) / this.heap.cell));
    const i = Math.floor(u), j = Math.floor(v), a = u - i, c = v - j, k = i + j * this.heap.points;
    // The engine's own two triangles.
    return a >= c ? g[k]! + a * (g[k + 1]! - g[k]!) + c * (g[k + this.heap.points + 1]! - g[k + 1]!)
      : g[k]! + a * (g[k + this.heap.points + 1]! - g[k + this.heap.points]!) + c * (g[k + this.heap.points]! - g[k]!);
  }

  /**
   * Joints lying still, among others lying still, are fixed in place, and their hull becomes ground of the same mass.
   * They leave the simulation once nothing live is tied to them. Sooner, and falling hull squirts their neighbours into the air.
   */
  #settle(ground: Float64Array): void {
    const { mass, beams } = this.hull, p = this.pos, q = this.was, slow = this.heap.slow * this.dt, b = new CommandBatch();
    for (const n of this.live) {
      if (this.settled[n] || this.#fixed.has(n)) continue;
      const i = n * 3, moved = hypot3(p[i]! - q[i]!, p[i + 1]! - q[i + 1]!, p[i + 2]! - q[i + 2]!);
      // On the ground, or still for so long that it must be lying on other wreckage.
      const low = p[i + 1]! - this.rest[n]! - this.groundAt(p[i]!, p[i + 2]!) < this.heap.near;
      this.#calm[n] = moved >= slow ? 0 : Math.min(this.heap.calm, this.#calm[n]! + (low ? 1 : 0.25));
    }
    let sent = 0;
    for (const n of this.live) {
      if (this.settled[n] || this.#calm[n]! < this.heap.calm) continue;
      // What still stands is structure, not rubble, even when it leans.
      const i = n * 3;
      if (this.hull.nodes[i + 1]! - p[i + 1]! < this.heap.dropped || p[i + 1]! - this.groundAt(p[i]!, p[i + 2]!) > this.heap.high) continue;
      if (this.#beamsOf[n]!.some(k => !this.broken[k] && this.#calm[beams[k]!.a === n ? beams[k]!.b : beams[k]!.a]! < this.heap.calm)) continue;
      this.settled[n] = 1;
      this.settledCount++;
      this.#deposit(p[n * 3]!, p[n * 3 + 2]!, (mass[n]! - this.cargo[n]!) / this.heap.bulk);
      b.setInvMass(this.#slot[n]!, 0);
      this.#anchors.add(n);
      sent++;
    }
    for (const n of this.#anchors) {
      if (this.#beamsOf[n]!.some(k => !this.broken[k] && !this.settled[beams[k]!.a === n ? beams[k]!.b : beams[k]!.a])) continue;
      this.#anchors.delete(n);
      b.deleteNode(this.#slot[n]!);
      this.#slot[n] = -1;
      for (const k of this.#beamsOf[n]!) this.#bar[k] = -1;
      sent++;
    }
    // Ground that rises under a live joint, or under the middle of a live beam (which also rests on it), throws it into the air. So there it waits.
    const under = new Set<number>();
    const guard = (x: number, y: number, z: number, fall: number): void => {
      if (y - this.groundAt(x, z) > this.heap.clear + 3 * fall) return;
      const k = Math.floor((x + this.#half) / this.heap.cell) + Math.floor((z + this.#half) / this.heap.cell) * this.heap.points;
      for (const at of [k, k + 1, k + this.heap.points, k + this.heap.points + 1]) under.add(at);
    };
    if (this.#due.size) {
      for (const n of this.live) if (!this.settled[n]) guard(p[n * 3]!, p[n * 3 + 1]! - this.rest[n]!, p[n * 3 + 2]!, Math.abs(p[n * 3 + 1]! - q[n * 3 + 1]!));
      for (const k of this.bars) {
        const { a, b: e } = beams[k]!;
        if (this.broken[k] || (this.settled[a] && this.settled[e])) continue;
        guard((p[a * 3]! + p[e * 3]!) / 2, (p[a * 3 + 1]! + p[e * 3 + 1]!) / 2 - Math.min(this.rest[a]!, this.rest[e]!), (p[a * 3 + 2]! + p[e * 3 + 2]!) / 2,
          Math.abs(p[a * 3 + 1]! + p[e * 3 + 1]! - q[a * 3 + 1]! - q[e * 3 + 1]!) / 2);
      }
    }
    this.#slump(ground);
    const n = this.heap.points, step = REPOSE * this.heap.cell;
    for (const [k, left] of this.#due) {
      if (under.has(k) || this.#kept?.[k]) continue;
      // No higher than rubble can lie against its neighbours, some of which may still be held back.
      let low = Infinity;
      for (const at of neighbours(k, n)) low = Math.min(low, ground[at]!);
      const up = Math.min(this.heap.rise, left, low + step - ground[k]!);
      if (up <= 0) continue;
      ground[k]! += up;
      if (left > up) this.#due.set(k, left - up); else this.#due.delete(k);
      b.terrainHeights(k, [ground[k]! / this.#model]);
      this.groundTick = this.tick;
      sent++;
    }
    if (!sent) return;
    this.world.apply(b);
    this.live = this.live.filter(n => !this.settled[n]);
    this.bars = this.bars.filter(k => !this.broken[k] && !(this.settled[beams[k]!.a] && this.settled[beams[k]!.b]));
  }

  /** Rubble still to come up slides off any pile too steep to hold it, so a heap spreads instead of growing a spike. */
  #slump(ground: Float64Array): void {
    const due = this.#due, step = REPOSE * this.heap.cell;
    const top = (k: number): number => ground[k]! + (due.get(k) ?? 0);
    for (const [k, left] of due) {
      let to = -1, low = Infinity;
      for (const at of neighbours(k, this.heap.points)) if (top(at) < low) { low = top(at); to = at; }
      const move = Math.min(left, (ground[k]! + left - low - step) / 2);
      if (move <= 1e-6) continue;
      if (left > move) due.set(k, left - move); else due.delete(k);
      due.set(to, (due.get(to) ?? 0) + move);
    }
  }

  /** Adds `volume` m³ to the ground as a low mound about (x, z), wide enough to stay under `this.heap.mound` m high. */
  #deposit(x: number, z: number, volume: number): void {
    const u = (x + this.#half) / this.heap.cell, v = (z + this.#half) / this.heap.cell;
    // A cone holds a third of its base times its height.
    const reach = Math.max(1.5, Math.sqrt(3 * volume / (Math.PI * this.heap.mound)) / this.heap.cell);
    const at: [number, number][] = [];
    let total = 0;
    for (let j = Math.max(0, Math.ceil(v - reach)); j <= Math.min(this.heap.points - 1, v + reach); j++) {
      for (let i = Math.max(0, Math.ceil(u - reach)); i <= Math.min(this.heap.points - 1, u + reach); i++) {
        const w = 1 - Math.sqrt((i - u) * (i - u) + (j - v) * (j - v)) / reach;
        if (w <= 0) continue;
        at.push([i + j * this.heap.points, w]);
        total += w;
      }
    }
    for (const [k, w] of at) this.#due.set(k, (this.#due.get(k) ?? 0) + volume / (this.heap.cell * this.heap.cell) * w / total);
  }

  #motion(): { speed: number; energy: number } {
    const { mass } = this.hull;
    let energy = 0;
    const v = [0, 0, 0];
    for (let n = 0; n < mass.length; n++) for (let k = 0; k < 3; k++) {
      const u = (this.pos[n * 3 + k]! - this.was[n * 3 + k]!) / this.dt;
      v[k]! += mass[n]! * u / this.totalMass;
      energy += 0.5 * mass[n]! * u * u;
    }
    return { speed: Math.hypot(...v), energy };
  }

  /** The most loaded unbroken beam, as a share of its yield force. */
  get load(): number {
    const { ratio, flags } = this.world.snapshot().beams;
    let most = 0;
    for (let k = 0; k < ratio.length; k++) if (!(flags[k]! & BEAM_BROKEN)) most = Math.max(most, this.#ropes.has(k) ? ratio[k]! : Math.abs(ratio[k]!));
    return most;
  }

  dispose(): void { this.world.free(); }
}

/** One number for a square of ground. */
function lot(u: number, v: number): number { return (u + 4096) * 8192 + v + 4096; }

/** The grid points beside `k` on an `n` by `n` grid. */
function neighbours(k: number, n: number): number[] {
  const i = k % n, at: number[] = [];
  if (i > 0) at.push(k - 1);
  if (i < n - 1) at.push(k + 1);
  if (k >= n) at.push(k - n);
  if (k < n * (n - 1)) at.push(k + n);
  return at;
}
