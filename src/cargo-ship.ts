/**
 * Purpose: a 360 m cargo ship that is hit above a world, breaks up on the way down, and leaves its load there:
 * small pieces burn in the air, the rest lands and becomes part of the ground.
 * Value: the same loose materials as the colony spill, now crossing from space to a world, with every kilogram accounted for.
 * Notes: the frame is live beams (mega-crash.ts). Plating and cargo ride on its joints and leave as pieces when a
 * joint's beams break. The world is flat with one gravity at every height, so this is a fall from high up, not an orbit.
 * Air thins evenly with height. Heating is a textbook estimate (Sutton-Graves). Piece sizes and how much heat burns
 * a kilogram are assumed. The frame itself never melts, and pieces never touch each other or the frame.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { hypot3 } from './det-math.ts';
import { LooseGround } from './loose-ground.ts';
import { MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

export const SPAN = 30, BAYS = 12, AROUND = 8, BEAM_RADIUS = 30;
export const LENGTH = SPAN * BAYS;
const RINGS = BAYS + 1;
/** Frame mass per joint, kg, and the metal in each beam, m². */
const FRAME = 25_000, AREA = 0.06;
const MODEL = 4;
/** Most pieces at once. */
export const PIECES = 4096;
/** Air at the ground, kg/m³, and the height over which it thins by 2.7, m. */
export const AIR_DENSITY = 1.2, SCALE_HEIGHT = 8000;

export const MATERIALS = ['water', 'soil', 'metal'] as const;
export type Material = 0 | 1 | 2;
/** Density (kg/m³), heat to burn a kilogram away (J) and the temperature where that starts (K). */
const DENSITY = [1000, 1600, 4000], HEAT = [2.6e6, 6e6, 8e6], MELT = [373, 1800, 1800];
/** What the ship carries, kg of each material: plating and ingots, water tanks and soil. */
export const LOAD: readonly number[] = [6e6, 5e6, 6e6];

/** 'planet' has the Earth's gravity and air; 'moon' has neither air nor much gravity. */
export type World = 'planet' | 'moon';
export interface CargoOptions {
  world?: World;
  /** Height and speed at the start, m and m/s. */
  height?: number;
  forward?: number;
  down?: number;
}

/** Where all of one material is, kg. */
export interface Share { aboard: number; flying: number; ground: number; burnt: number; gone: number }

export const joint = (ring: number, around: number): number => ring * AROUND + ((around % AROUND) + AROUND) % AROUND;

const RUBBLE: Rubble = { points: 257, cell: 2000, bulk: 1500, mound: 30, near: 15, slow: 12, calm: 12, rise: 3, clear: 60, dropped: 100, high: Infinity };

/** The ship along x, its middle at (x, height). */
export function hull(x: number, height: number): Structure {
  const count = RINGS * AROUND;
  const nodes = new Float64Array(count * 3), mass = new Float64Array(count).fill(FRAME);
  const r = BEAM_RADIUS * Math.SQRT1_2;
  const circle = [[BEAM_RADIUS, 0], [r, r], [0, BEAM_RADIUS], [-r, r], [-BEAM_RADIUS, 0], [-r, -r], [0, -BEAM_RADIUS], [r, -r]] as const;
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < AROUND; j++) nodes.set([x + i * SPAN - LENGTH / 2, height + circle[j]![0], circle[j]![1]], joint(i, j) * 3);
  const beams: Beam[] = [];
  const beam = (a: number, b: number, width: number): void => {
    beams.push(strut(nodes, mass, a, b, AREA * width, MODEL, { young: 2e11, yield: 0.005, break: 0.04, weak: 0.7 + 0.6 * scatter(beams.length + 400) }, true));
  };
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < AROUND; j++) {
    beam(joint(i, j), joint(i, j + 1), 1);
    beam(joint(i, j), joint(i, j + 2), 0.5);
    if (j < AROUND / 2) beam(joint(i, j), joint(i, j + AROUND / 2), 0.5);
    if (i === BAYS) continue;
    beam(joint(i, j), joint(i + 1, j), 1);
    beam(joint(i, j), joint(i + 1, j + 1), 0.5);
    beam(joint(i, j + 1), joint(i + 1, j), 0.5);
  }
  return { nodes, mass, beams };
}

export class CargoShip {
  readonly crash: MegaCrash;
  readonly ground: LooseGround;
  readonly world: World;
  /** kg of each material still on each joint. */
  readonly held: readonly [Float64Array, Float64Array, Float64Array];
  /** 1 once a joint's hold has burst. */
  readonly burst: Uint8Array;
  /** Pieces in flight, packed at the front: position (m), velocity (m/s), kg, material, heating 0..1 and a fixed look. */
  flying = 0;
  readonly at = new Float64Array(PIECES * 3);
  readonly speed = new Float64Array(PIECES * 3);
  readonly kg = new Float64Array(PIECES);
  readonly stuff = new Uint8Array(PIECES);
  readonly hot = new Float32Array(PIECES);
  readonly seed = new Float32Array(PIECES);
  /** Radius of the fragments a piece is made of, m: spray and dust to whole tanks and ingot stacks. */
  readonly grain = new Float32Array(PIECES);
  /** kg of each material burnt away, and put on the ground. */
  readonly burnt = [0, 0, 0];
  /** Where loads came down, four numbers each: x, z (m), kg and material. */
  readonly landed: number[] = [];
  /** Glow of each joint, 0..1. */
  readonly glow: Float32Array;
  hit = false;
  #born = 0;
  #beams: number[][];

  constructor(core: Core, options: CargoOptions = {}) {
    const world = options.world ?? 'planet', air = world === 'planet';
    const { height = air ? 90_000 : 9000, forward = air ? 7500 : 250, down = air ? 700 : 60 } = options;
    this.world = world;
    const structure = hull(air ? -310_000 : -20_000, height), count = structure.mass.length;
    this.held = [0, 1, 2].map(m => new Float64Array(count).fill(LOAD[m]! / count)) as [Float64Array, Float64Array, Float64Array];
    this.burst = new Uint8Array(count);
    this.glow = new Float32Array(count);
    this.#beams = Array.from({ length: count }, () => []);
    structure.beams.forEach((b, k) => { this.#beams[b.a]!.push(k); this.#beams[b.b]!.push(k); });
    this.crash = new MegaCrash(core, structure, {
      model: MODEL, rest: () => 8, armOn: 'touch', rubble: RUBBLE, collide: false, settle: true, standing: true,
      gravity: air ? 9.81 : 1.62, cargo: this.#load(),
    });
    this.ground = new LooseGround(this.crash);
    this.crash.push(forward, -down, 0);
  }

  get dt(): number { return this.crash.dt; }
  get time(): number { return this.crash.tick * this.crash.dt; }

  #load(): Float64Array { return Float64Array.from(this.held[0], (w, n) => w + this.held[1][n]! + this.held[2][n]!); }

  /** Something explodes against the middle of the ship: the beams there part and the holds beside them burst. */
  strike(): void {
    if (this.hit) return;
    this.hit = true;
    const cut: number[] = [];
    for (const i of [6, 7]) for (let j = 0; j < AROUND; j++) if (j < 5) cut.push(...this.#beams[joint(i, j)]!.filter(k => scatter(k + 31) < 0.8));
    this.crash.cut(cut);
    for (const i of [6, 7]) for (let j = 0; j < 4; j++) this.#open(joint(i, j), 90);
  }

  step(): void {
    this.#drag();
    this.crash.step();
    const { broken } = this.crash;
    if (this.crash.brokenCount) for (let n = 0; n < this.burst.length; n++) {
      if (this.burst[n]) continue;
      const beams = this.#beams[n]!;
      let gone = 0;
      for (const k of beams) gone += broken[k]!;
      if (gone * 3 >= beams.length || this.crash.settled[n]) this.#open(n, 0);
    }
    this.#fly();
    this.ground.step();
    this.crash.carry(this.#load());
  }

  /** Lets a joint's load go as pieces of very uneven size, pushed outwards at up to `kick` m/s. */
  #open(n: number, kick: number): void {
    if (this.burst[n]) return;
    this.burst[n] = 1;
    const { pos: p, was: w, dt, settled } = this.crash, o = n * 3;
    const v = [0, 1, 2].map(k => (p[o + k]! - w[o + k]!) / dt);
    for (let m = 0; m < 3; m++) {
      const total = this.held[m]![n]!;
      if (total <= 0) continue;
      this.held[m]![n] = 0;
      // Already on the ground: it stays where the joint lies.
      if (settled[n]) { this.#land(p[o]!, p[o + 2]!, m as Material, total); continue; }
      const count = Math.min(10, PIECES - this.flying);
      if (count < 1) { this.held[m]![n] = total; continue; }
      const weight = Array.from({ length: count }, (_, i) => 0.002 + scatter(this.#born + i * 7 + 5) ** 6);
      const sum = weight.reduce((a, b) => a + b, 0);
      for (const share of weight) {
        const i = this.flying++, seed = this.#born++;
        for (let k = 0; k < 3; k++) {
          const way = scatter(seed * 3 + k + 11) - 0.5;
          this.at[i * 3 + k] = p[o + k]! + way * 20;
          this.speed[i * 3 + k] = v[k]! + way * (12 + 2 * kick);
        }
        this.kg[i] = total * share / sum;
        this.stuff[i] = m;
        this.seed[i] = scatter(seed);
        this.grain[i] = 0.01 * 300 ** scatter(seed + 9100);
        this.hot[i] = 0;
      }
    }
  }

  /** The air pushes back on every joint, and may burn its plating away. */
  #drag(): void {
    if (this.world !== 'planet') return;
    const { pos: p, was: w, dt, settled, hull: shape } = this.crash, b: [number, number, number] = [0, 0, 0];
    for (let n = 0; n < shape.mass.length; n++) {
      this.glow[n] = 0;
      if (settled[n] || this.crash.tick === 0) continue;
      const o = n * 3, rho = AIR_DENSITY * Math.exp(-Math.max(0, p[o + 1]!) / SCALE_HEIGHT);
      for (let k = 0; k < 3; k++) b[k] = (p[o + k]! - w[o + k]!) / dt;
      const v = hypot3(b[0], b[1], b[2]);
      // Each joint faces the wind with its share of the hull: about 150 m², drag coefficient 1.
      const slow = 0.5 * rho * v * 150 / shape.mass[n]!, keep = 1 / (1 + slow * dt);
      this.crash.push(b[0] * (keep - 1), b[1] * (keep - 1), b[2] * (keep - 1), [n]);
      const flux = 1.74e-4 * Math.sqrt(rho / 5) * v ** 3;
      this.glow[n] = Math.min(1, flux / 1.5e6);
      const spare = flux - radiated(MELT[2]!);
      if (spare <= 0 || this.held[2][n]! <= 0) continue;
      const lost = Math.min(this.held[2][n]!, spare * 150 * dt / HEAT[2]!);
      this.held[2][n]! -= lost;
      this.burnt[2]! += lost;
    }
  }

  #land(x: number, z: number, m: Material, kg: number): void {
    this.landed.push(x, z, kg, m);
    this.ground.land(x, z, m === 0 ? kg : 0, 0, m === 1 ? kg : 0, m === 2 ? kg : 0);
  }

  #remove(i: number): void {
    const last = --this.flying;
    if (i === last) return;
    for (const o of [this.at, this.speed]) o.copyWithin(i * 3, last * 3, last * 3 + 3);
    for (const o of [this.kg, this.stuff, this.hot, this.seed, this.grain]) o[i] = o[last]!;
  }

  #fly(): void {
    const { at, speed: v, kg, crash } = this, dt = crash.dt, air = this.world === 'planet';
    for (let i = this.flying - 1; i >= 0; i--) {
      const o = i * 3, m = this.stuff[i]! as Material;
      v[o + 1]! -= crash.gravity * dt;
      if (air) {
        const rho = AIR_DENSITY * Math.exp(-Math.max(0, at[o + 1]!) / SCALE_HEIGHT);
        const speed = hypot3(v[o]!, v[o + 1]!, v[o + 2]!);
        // A piece is one lump, or many fragments of its grain size flying together.
        const r = Math.min(this.grain[i]!, Math.cbrt(3 * kg[i]! / (4 * Math.PI * DENSITY[m]!))), face = 3 * kg[i]! / (4 * DENSITY[m]! * r);
        const keep = 1 / (1 + 0.5 * rho * speed * face / kg[i]! * dt);
        for (let k = 0; k < 3; k++) v[o + k]! *= keep;
        const flux = 1.74e-4 * Math.sqrt(rho / r) * speed ** 3;
        this.hot[i] = Math.min(1, flux / 1.5e6);
        const spare = flux - radiated(MELT[m]!);
        if (spare > 0) {
          // The whole face turns to the wind as it tumbles.
          const lost = Math.min(kg[i]!, spare * face * dt / HEAT[m]!);
          kg[i]! -= lost;
          this.burnt[m]! += lost;
          if (kg[i]! < 1) { this.burnt[m]! += kg[i]!; this.#remove(i); continue; }
        }
      }
      for (let k = 0; k < 3; k++) at[o + k]! += v[o + k]! * dt;
      if (at[o + 1]! > crash.groundAt(at[o]!, at[o + 2]!)) continue;
      this.#land(at[o]!, at[o + 2]!, m, kg[i]!);
      this.#remove(i);
    }
  }

  /** Where all of one material is. */
  share(m: Material): Share {
    let aboard = 0, flying = 0;
    for (const x of this.held[m]) aboard += x;
    for (let i = 0; i < this.flying; i++) if (this.stuff[i] === m) flying += this.kg[i]!;
    const g = this.ground;
    const ground = m === 0 ? g.waterKg : (m === 1 ? g.heapSoil : g.heapMetal).reduce((a, x) => a + x, 0);
    return { aboard, flying, ground, burnt: this.burnt[m]!, gone: g.gone[MATERIALS[m]!] };
  }

  dispose(): void { this.crash.dispose(); }
}

/** What a hot surface sends away as light, W/m². */
function radiated(kelvin: number): number { return 0.8 * 5.67e-8 * kelvin ** 4; }
