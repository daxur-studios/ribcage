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
import { BEAM_BROKEN, EVENT_BREAK, type Core } from './core.ts';
import { hypot3 } from './det-math.ts';
import { AERO_DRAG } from './parts/aero.ts';
import { Water } from './water.ts';
import { World } from './world.ts';

export const G = 9.81;

/** As the engine takes it, at model size. */
export interface Beam { a: number; b: number; rest: number; compliance: number; damping: number; yieldStrain: number; breakStrain: number; /** Other wreckage can land on it. */ skin: boolean }
export interface Structure {
  /** Joint positions as built, m. */
  nodes: Float64Array;
  /** kg per joint. */
  mass: Float64Array;
  beams: Beam[];
  /** Joints that are foundations: they never move. */
  fixed?: number[];
}

/** The steepest rubble lies, as a rise over a run: about 35 degrees. */
const REPOSE = 0.7;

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

export interface MegaOptions {
  /** How many times smaller the model is. */
  model: number;
  /** How high each joint rides above what it lies on, m. */
  rest: (joint: number) => number;
  /** When wreckage starts to matter: at the first ground touch of a falling structure, or at the first break of a standing one. */
  armOn: 'touch' | 'break';
  rubble: Rubble;
  /** Gravity is on from the start. */
  standing?: boolean;
  /** How wide beam `k` is to a blast, m; without it only the joints' own small footprints catch one. */
  width?: (beam: number) => number;
  /** How wide beam `k` is to wind and water, m, drag coefficient included; `width` by default. Leave out what others shelter. */
  sail?: (beam: number) => number;
  /** Panels that hold the wind out and tear off. `sail` is then the bare frame, which catches wind only where they have gone. */
  cladding?: Skin;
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
  readonly totalMass: number;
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
  readonly #beamsOf: number[][];
  readonly #sail: ((beam: number) => number) | undefined;
  /** The panels, for a structure that has any. */
  readonly clad: Cladding | null = null;
  #caught = false;
  /** Wind along x and z, m/s, and its gusts as a share of it. */
  #wind: Ramp | null = null;
  /** Water level, m, and how much of the swell's height has built up. */
  #sea: Ramp | null = null;
  /** The swells the sea carries. */
  swells: readonly Swell[] = [];
  /** Beams that broke during the last step. */
  readonly fresh: number[] = [];
  /** Beams cut since the last step. */
  readonly #cut: number[] = [];

  constructor(core: Core, structure: Structure, options: MegaOptions) {
    const { model, armOn, rubble: heap, collide = false, settle = false } = options;
    this.hull = structure;
    this.#model = model;
    this.dt = Math.sqrt(model) / 60;
    this.heap = heap;
    this.#half = heap.cell * (heap.points - 1) / 2;
    this.#armOn = armOn;
    this.falling = options.standing ?? false;
    this.#fixed = new Set(structure.fixed);
    this.world = new World(core);
    const b = new CommandBatch();
    if (settle) b.setTerrain(heap.points, heap.points, -this.#half / model, -this.#half / model, heap.cell / model, 0.7);
    else b.setTerrain(65, 65, -256_000 / model, -256_000 / model, 8000 / model, 0.7);
    this.ground = settle ? new Float64Array(heap.points * heap.points) : null;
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
    for (let n = 0; n < mass.length; n++) b.addNode(nodes[n * 3]! / model, nodes[n * 3 + 1]! / model, nodes[n * 3 + 2]! / model, this.#fixed.has(n) ? 0 : 1 / mass[n]!, this.rest[n]! / model);
    for (const s of beams) b.addBeam(s.a, s.b, s);
    // The engine's blast is scaled down with the model (yield by model cubed), which leaves each impulse model^1.5 short.
    if (options.width) for (let k = 0; k < beams.length; k++) b.setBeamBlastWidth(k, options.width(k) * model ** 1.5);
    if (collide) {
      b.allCollide('beams', beams.map(s => s.skin));
      for (let n = 0; n < mass.length; n++) b.setPartTags(n, 1, n);
      b.setContact(0.6, 40 / Math.sqrt(model));
    }
    const { rejected } = this.world.apply(b);
    if (rejected) throw new Error(`the structure was refused: ${rejected} commands`);
    this.totalMass = mass.reduce((a, m) => a + m, 0);
    this.pos = nodes.slice();
    this.was = nodes.slice();
    this.broken = new Uint8Array(beams.length);
    this.shown = nodes.slice();
  }

  /** How many times smaller the engine's model is. */
  get scale(): number { return this.#model; }
  /** Wind and water have something to push on. */
  get exposed(): boolean { return this.#sail !== undefined; }

  /** Flex lost to the structure, 1/s. */
  protected damp(rate: number): void {
    const b = new CommandBatch();
    b.setStructDamp(0, this.hull.mass.length, rate * Math.sqrt(this.#model));
    this.world.apply(b);
  }

  /** Fills `shown` with the joints `part` (0 to 1) of the way from the last step to this one. */
  blend(part: number): void {
    for (let i = 0; i < this.pos.length; i++) this.shown[i] = this.was[i]! + (this.pos[i]! - this.was[i]!) * part;
  }

  /** Severs these beams, as charges or a blow would. What follows is up to the physics. */
  cut(beams: readonly number[]): void {
    const b = new CommandBatch();
    for (const k of beams) if (!this.broken[k]) {
      b.breakBeam(k);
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
    const m = this.#model, b = new CommandBatch();
    b.blast(x / m, y / m, z / m, kg / m ** 3, radius / m);
    this.world.apply(b);
  }

  /** Changes the speed of these joints (all of them by default) by this much, m/s. */
  push(x: number, y: number, z: number, joints?: readonly number[]): void {
    const b = new CommandBatch(), { mass } = this.hull;
    for (const n of joints ?? mass.keys()) if (!this.settled[n]) b.addForce(n, mass[n]! * x / this.dt, mass[n]! * y / this.dt, mass[n]! * z / this.dt);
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
   * on what is under it. Nothing floats, and nothing holds water back.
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
    const { mass } = this.hull, area = this.#areas();
    const b = new CommandBatch();
    let element = 0;
    for (let n = 0; n < mass.length; n++) if (area[n]! > 0 && !this.settled[n] && !this.#fixed.has(n)) {
      b.addAeroElement(AERO_DRAG, [area[n]! * this.#model]);
      b.addAeroNode(element++, n, 1);
    }
    // With cladding, the engine's elements feel only water: the air's push is worked out panel by panel.
    b.setAir(this.clad ? 0 : 1.225, 8500 / this.#model, [0, 0, 0], 340 / Math.sqrt(this.#model));
    if (this.world.apply(b).rejected) throw new Error('the drag surfaces were refused');
  }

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
      b.setWater(level! / m);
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
      push: (n, x, y, z) => { if (!this.settled[n] && !this.#fixed.has(n)) b.addForce(n, x, y, z); },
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
      b.addForce(n, 0, -force, 0);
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
      for (let n = waiting; n < mass.length; n++) b.setInvMass(n, on ? 0 : 1 / mass[n]!);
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
    this.drive();
    this.#weather();
    if (this.clad) {
      this.clad.fresh.length = 0;
      if (this.#caught) this.#press(this.clad);
    }
    if (this.falling) this.world.step();
    else this.world.stepInFrame({ pivot: [0, 0, 0], residual: [0, 0, 0], omega: [0, 0, 0], alpha: [0, 0, 0] });
    this.tick++;
    this.was.set(this.pos);
    const p = this.world.positions();
    for (let i = 0; i < p.length; i++) if (!this.settled[(i / 3) | 0]) this.pos[i] = p[i]! * this.#model;
    this.fresh.length = 0;
    this.fresh.push(...this.#cut.splice(0));
    for (const e of this.world.events()) if (e.kind === EVENT_BREAK && !this.broken[e.index]) {
      this.broken[e.index] = 1;
      this.brokenCount++;
      this.fresh.push(e.index);
    }
    this.clad?.shake(this.pos, this.fresh);
    if (this.falling && !this.impact) {
      let hit = this.#armOn === 'break' && this.brokenCount > 0;
      if (this.#armOn === 'touch') for (let n = 0; n < this.hull.mass.length; n++) hit ||= this.pos[n * 3 + 1]! - this.rest[n]! < 1;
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
    for (let n = 0; n < mass.length; n++) {
      if (this.settled[n] || this.#fixed.has(n)) continue;
      const i = n * 3, moved = hypot3(p[i]! - q[i]!, p[i + 1]! - q[i + 1]!, p[i + 2]! - q[i + 2]!);
      // On the ground, or still for so long that it must be lying on other wreckage.
      const low = p[i + 1]! - this.rest[n]! - this.groundAt(p[i]!, p[i + 2]!) < this.heap.near;
      this.#calm[n] = moved >= slow ? 0 : Math.min(this.heap.calm, this.#calm[n]! + (low ? 1 : 0.25));
    }
    let sent = 0;
    for (let n = 0; n < mass.length; n++) {
      if (this.settled[n] || this.#calm[n]! < this.heap.calm) continue;
      // What still stands is structure, not rubble, even when it leans.
      const i = n * 3;
      if (this.hull.nodes[i + 1]! - p[i + 1]! < this.heap.dropped || p[i + 1]! - this.groundAt(p[i]!, p[i + 2]!) > this.heap.high) continue;
      if (this.#beamsOf[n]!.some(k => !this.broken[k] && this.#calm[beams[k]!.a === n ? beams[k]!.b : beams[k]!.a]! < this.heap.calm)) continue;
      this.settled[n] = 1;
      this.settledCount++;
      this.#deposit(p[n * 3]!, p[n * 3 + 2]!, mass[n]! / this.heap.bulk);
      b.setInvMass(n, 0);
      this.#anchors.add(n);
      sent++;
    }
    for (const n of this.#anchors) {
      if (this.#beamsOf[n]!.some(k => !this.broken[k] && !this.settled[beams[k]!.a === n ? beams[k]!.b : beams[k]!.a])) continue;
      this.#anchors.delete(n);
      b.deleteNode(n);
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
      for (let n = 0; n < mass.length; n++) if (!this.settled[n]) guard(p[n * 3]!, p[n * 3 + 1]! - this.rest[n]!, p[n * 3 + 2]!, Math.abs(p[n * 3 + 1]! - q[n * 3 + 1]!));
      for (let k = 0; k < beams.length; k++) {
        const { a, b: e } = beams[k]!;
        if (this.broken[k] || (this.settled[a] && this.settled[e])) continue;
        guard((p[a * 3]! + p[e * 3]!) / 2, (p[a * 3 + 1]! + p[e * 3 + 1]!) / 2 - Math.min(this.rest[a]!, this.rest[e]!), (p[a * 3 + 2]! + p[e * 3 + 2]!) / 2,
          Math.abs(p[a * 3 + 1]! + p[e * 3 + 1]! - q[a * 3 + 1]! - q[e * 3 + 1]!) / 2);
      }
    }
    this.#slump(ground);
    const n = this.heap.points, step = REPOSE * this.heap.cell;
    for (const [k, left] of this.#due) {
      if (under.has(k)) continue;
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
    if (sent) this.world.apply(b);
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
    for (let k = 0; k < ratio.length; k++) if (!(flags[k]! & BEAM_BROKEN)) most = Math.max(most, Math.abs(ratio[k]!));
    return most;
  }

  dispose(): void { this.world.free(); }
}

/** The grid points beside `k` on an `n` by `n` grid. */
function neighbours(k: number, n: number): number[] {
  const i = k % n, at: number[] = [];
  if (i > 0) at.push(k - 1);
  if (i < n - 1) at.push(k + 1);
  if (k >= n) at.push(k - n);
  if (k < n * (n - 1)) at.push(k + n);
  return at;
}
