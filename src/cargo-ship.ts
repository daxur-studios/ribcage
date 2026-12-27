/**
 * Purpose: a 360 m cargo ship that is hit above a world, breaks up on the way down, and leaves its load there:
 * small pieces burn in the air, the rest lands and becomes part of the ground.
 * Value: the same loose materials as the colony spill, now crossing from space to a world, with every kilogram accounted for.
 * Notes: the frame is live beams (mega-crash.ts). Its twelve holds are rooms (interior.ts) full of containers, which stay
 * put until their hold is hit, torn or shaken too hard, and leave through the torn side. Plating rides on the joints and
 * leaves as pieces when a joint's beams break. The world is flat with one gravity at every height, so this is a fall from high up, not an orbit.
 * Air thins evenly with height. Heating is a textbook estimate (Sutton-Graves). Piece sizes and how much heat burns
 * a kilogram are assumed. The frame itself never melts, and what is outside never touches the ship again.
 */

import type { Core } from './core.ts';
import { hypot3 } from './det-math.ts';
import { Interior, OUTSIDE, type Gone, type Hull, type RoomPlan, type Thing } from './interior.ts';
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
/** What the ship carries, kg of each material: water tanks, soil, and ingots with the ship's own plating. */
export const LOAD: readonly number[] = [6e6, 5e6, 6e6];
/** The part of the metal that is plating on the joints, kg. */
const PLATING = 2e6;
/** Containers of each material in a hold, and the radius of one, m. */
const EACH = [4, 6, 6] as const;
export const CRATE = 4;
/** Shaking a container's fixing can hold, m/s² (assumed), and the pressure of the wind that breaks one open, Pa (assumed). */
const GRIP = [30, 90] as const, CRUSH = 60_000;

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

/** The holds that are hit, and how hard, N s on each m² 1 m away (assumed). */
export const STRUCK = [5, 6] as const;
const BLAST = 5e6;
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

/** The beams round each wall of each hold: four or so for a side, a ring of them for the end walls. */
function wallBeams(beams: readonly Beam[]): number[][][] {
  const between = new Map<string, number>(), key = (a: number, b: number): string => a < b ? `${a},${b}` : `${b},${a}`;
  beams.forEach((b, k) => between.set(key(b.a, b.b), k));
  const find = (a: number, b: number): number => between.get(key(a, b))!;
  const ring = (i: number): number[] => Array.from({ length: AROUND }, (_, j) => find(joint(i, j), joint(i, j + 1)));
  return Array.from({ length: BAYS }, (_, i) => [
    ...Array.from({ length: AROUND }, (_, j) => [find(joint(i, j), joint(i, j + 1)), find(joint(i + 1, j), joint(i + 1, j + 1)), find(joint(i, j), joint(i + 1, j)),
      find(joint(i, j + 1), joint(i + 1, j + 1)), find(joint(i, j), joint(i + 1, j + 1)), find(joint(i, j + 1), joint(i + 1, j))]),
    ring(i), ring(i + 1),
  ]);
}

/** One room for each bay, with eight sides and a wall at each end, full of air. */
function holds(): RoomPlan[] {
  const ring = (i: number): number[] => Array.from({ length: AROUND }, (_, j) => joint(i, j));
  return Array.from({ length: BAYS }, (_, i) => ({
    joints: [...ring(i), ...ring(i + 1)], pressure: 101_325,
    walls: [
      ...Array.from({ length: AROUND }, (_, j) => ({ joints: [joint(i, j), joint(i, j + 1), joint(i + 1, j + 1), joint(i + 1, j)], to: OUTSIDE })),
      { joints: ring(i), to: i ? i - 1 : OUTSIDE }, { joints: ring(i + 1), to: i < BAYS - 1 ? i + 1 : OUTSIDE },
    ],
  }));
}

/** Two rows of containers fixed round the inside of every hold. */
function containers(nodes: Float64Array): Thing[] {
  const metal = [LOAD[0]!, LOAD[1]!, LOAD[2]! - PLATING], all = EACH[0] + EACH[1] + EACH[2], things: Thing[] = [];
  for (let i = 0; i < BAYS; i++) for (let k = 0; k < all; k++) {
    // Materials alternate round the hold.
    const m = (k * 3 + i) % all, tag = m < EACH[0] ? 0 : m < EACH[0] + EACH[1] ? 1 : 2;
    // In front of the middle of a side, a quarter of the way in.
    const a = joint(i, k >> 1) * 3, b = joint(i, (k >> 1) + 1) * 3, c = joint(i, (k >> 1) + 4) * 3, d = joint(i, (k >> 1) + 5) * 3;
    const place = (o: number): number => 0.43 * (nodes[a + o]! + nodes[b + o]!) + 0.07 * (nodes[c + o]! + nodes[d + o]!);
    things.push({ room: i, x: nodes[a]! + SPAN / 2 + (k % 2 ? 6 : -6), y: place(1), z: place(2), kg: metal[tag]! / BAYS / EACH[tag]!, radius: CRATE, kind: tag ? 'solid' : 'liquid', tag, grip: GRIP[0] + (GRIP[1] - GRIP[0]) * scatter(i * all + k + 900) });
  }
  return things;
}

export class CargoShip {
  readonly crash: MegaCrash;
  readonly ground: LooseGround;
  readonly world: World;
  /** What is in the holds. */
  readonly inside: Interior;
  /** kg of plating still on each joint. */
  readonly plating: Float64Array;
  /** 1 once a joint's plating has gone. */
  readonly bare: Uint8Array;
  /** Pieces in flight, packed at the front: position (m), velocity (m/s), kg, material, heating 0..1 and a fixed look. */
  flying = 0;
  readonly at = new Float64Array(PIECES * 3);
  readonly speed = new Float64Array(PIECES * 3);
  readonly kg = new Float64Array(PIECES);
  readonly stuff = new Uint8Array(PIECES);
  readonly hot = new Float32Array(PIECES);
  readonly seed = new Float32Array(PIECES);
  /** Radius of the fragments a piece is made of, m: spray and dust to whole ingot stacks. */
  readonly grain = new Float32Array(PIECES);
  /** 1 for a container that is still closed. */
  readonly closed = new Uint8Array(PIECES);
  /** kg of each material burnt away, and put on the ground. */
  readonly burnt = [0, 0, 0];
  /** Where loads came down, four numbers each: x, z (m), kg and material. */
  readonly landed: number[] = [];
  /** Glow of each joint, 0..1. */
  readonly glow: Float32Array;
  hit = false;
  #born = 0;
  readonly #beams: number[][];
  readonly #walls: number[][][];
  /** Speed each joint gains from what hits it inside, m/s. */
  readonly #shove: Float64Array;
  readonly #hull: Hull;
  readonly #cargo: Float64Array;

  constructor(core: Core, options: CargoOptions = {}) {
    const world = options.world ?? 'planet', air = world === 'planet';
    const { height = air ? 90_000 : 9000, forward = air ? 7500 : 250, down = air ? 700 : 60 } = options;
    this.world = world;
    const x = air ? -380_000 : -20_000, structure = hull(x, height), count = structure.mass.length;
    this.plating = new Float64Array(count).fill(PLATING / count);
    this.bare = new Uint8Array(count);
    this.glow = new Float32Array(count);
    this.#shove = new Float64Array(count * 3);
    this.#cargo = new Float64Array(count);
    this.#beams = Array.from({ length: count }, () => []);
    structure.beams.forEach((b, k) => { this.#beams[b.a]!.push(k); this.#beams[b.b]!.push(k); });
    this.#walls = wallBeams(structure.beams);
    this.inside = new Interior(structure.nodes, holds(), containers(structure.nodes), t => this.#left(t));
    this.crash = new MegaCrash(core, structure, {
      model: MODEL, rest: () => 8, armOn: 'touch', rubble: RUBBLE, collide: false, settle: true, standing: true,
      gravity: air ? 9.81 : 1.62, cargo: this.#load(),
    });
    this.#hull = {
      pos: this.crash.pos, was: this.crash.was, dt: this.crash.dt, gravity: this.crash.gravity, outsidePa: 0,
      push: (n, px, py, pz) => { const kg = this.crash.hull.mass[n]!; this.#shove[n * 3]! += px / kg; this.#shove[n * 3 + 1]! += py / kg; this.#shove[n * 3 + 2]! += pz / kg; },
    };
    this.ground = new LooseGround(this.crash);
    this.crash.push(forward, -down, 0);
  }

  get dt(): number { return this.crash.dt; }
  get time(): number { return this.crash.tick * this.crash.dt; }

  /** What rides on each joint, kg. The holds are only weighed again when something in them has moved. */
  #load(): Float64Array {
    if (this.inside.changed) { this.#cargo.fill(0); this.inside.weigh(this.#cargo); }
    return this.#cargo.map((kg, n) => kg + this.plating[n]!);
  }

  /** Something hits the middle of the ship from the side and goes off deep in two holds: that side opens. */
  strike(): void {
    if (this.hit) return;
    this.hit = true;
    const { pos: p } = this.crash, cut = new Set<number>();
    for (const i of STRUCK) for (const j of [0, 1, 2]) for (const k of this.#walls[i]![j]!) cut.add(k);
    this.crash.cut([...cut]);
    this.#tear();
    for (const i of STRUCK) {
      const far = joint(i, 5) * 3, next = joint(i + 1, 5) * 3;
      this.inside.blast(i, (p[far]! + p[next]!) / 2, (p[far + 1]! + p[next + 1]!) / 2, (p[far + 2]! + p[next + 2]!) / 2, BLAST, this.#now());
    }
    for (const i of [STRUCK[0], STRUCK[0] + 1, STRUCK[0] + 2]) for (const j of [1, 2]) this.#shed(joint(i, j), 60);
  }

  #now(): Hull {
    const { crash } = this, h = this.#hull;
    h.pos = crash.pos; h.was = crash.was;
    h.outsidePa = this.world === 'planet' ? 101_325 * Math.exp(-Math.max(0, crash.pos[(crash.live[0] ?? 0) * 3 + 1]!) / SCALE_HEIGHT) : 0;
    return h;
  }

  /** Opens the walls that have lost half the beams round them. */
  #tear(): void {
    const { broken, settled } = this.crash;
    this.#walls.forEach((walls, i) => {
      if (this.inside.isLost(i)) return;
      let down = 0;
      for (const r of [i, i + 1]) for (let j = 0; j < AROUND; j++) down += settled[joint(r, j)]!;
      if (down >= AROUND) { this.inside.lose(i, this.#now()); return; }
      walls.forEach((beams, w) => {
        let gone = 0;
        for (const k of beams) gone += broken[k]!;
        if (gone * 2 >= beams.length) this.inside.tear(i, w);
      });
    });
  }

  step(): void {
    this.#drag();
    const shove = this.#shove;
    for (let n = 0; n < this.bare.length; n++) if (shove[n * 3] || shove[n * 3 + 1] || shove[n * 3 + 2]) this.crash.push(shove[n * 3]!, shove[n * 3 + 1]!, shove[n * 3 + 2]!, [n]);
    shove.fill(0);
    const was = this.crash.brokenCount + this.crash.settledCount;
    this.crash.step();
    const { broken } = this.crash;
    if (this.crash.brokenCount + this.crash.settledCount > was) {
      this.#tear();
      for (let n = 0; n < this.bare.length; n++) {
        if (this.bare[n]) continue;
        const beams = this.#beams[n]!;
        let gone = 0;
        for (const k of beams) gone += broken[k]!;
        if (gone * 3 >= beams.length || this.crash.settled[n]) this.#shed(n, 0);
      }
    }
    // The first steps only bring the ship up to speed.
    if (this.crash.tick > 3) this.inside.step(this.#now());
    this.#fly();
    this.ground.step();
    this.crash.carry(this.#load());
  }

  /** A joint's plating flies off, outwards at up to `kick` m/s. */
  #shed(n: number, kick: number): void {
    if (this.bare[n]) return;
    const { pos: p, was: w, dt, settled } = this.crash, o = n * 3, kg = this.plating[n]!;
    if (settled[n]) { this.#land(p[o]!, p[o + 2]!, 2, kg); }
    else {
      let y = 0, z = 0;
      const ring = n - n % AROUND;
      for (let j = 0; j < AROUND; j++) { y += p[(ring + j) * 3 + 1]! / AROUND; z += p[(ring + j) * 3 + 2]! / AROUND; }
      const out = [0, p[o + 1]! - y, p[o + 2]! - z], far = hypot3(0, out[1]!, out[2]!) || 1;
      if (!this.#scatter([p[o]!, p[o + 1]!, p[o + 2]!], [0, 1, 2].map(k => (p[o + k]! - w[o + k]!) / dt + out[k]! / far * kick * 0.7), kg, 2, 5, 3 + kick * 0.4)) return;
    }
    this.bare[n] = 1;
    this.plating[n] = 0;
  }

  /** Turns a load into pieces of very uneven size, up to `wide` m apart and `spread` m/s different. False if there is no room for more. */
  #scatter(at: readonly number[], speed: readonly number[], kg: number, m: Material, wide: number, spread: number): boolean {
    const count = Math.min(10, PIECES - this.flying);
    if (count < 1) return false;
    const weight = Array.from({ length: count }, (_, i) => 0.002 + scatter(this.#born + i * 7 + 5) ** 6);
    const sum = weight.reduce((a, b) => a + b, 0);
    for (const share of weight) {
      const seed = this.#born++, way = [0, 1, 2].map(k => 2 * scatter(seed * 3 + k + 11) - 1);
      this.#add(at.map((v, k) => v + way[k]! * wide), speed.map((v, k) => v + way[k]! * spread), kg * share / sum, m, 0.01 * 300 ** scatter(seed + 9100), seed);
    }
    return true;
  }

  #add(at: readonly number[], speed: readonly number[], kg: number, m: number, grain: number, seed: number): number {
    const i = this.flying++;
    this.at.set(at, i * 3);
    this.speed.set(speed, i * 3);
    this.kg[i] = kg;
    this.stuff[i] = m;
    this.seed[i] = scatter(seed);
    this.grain[i] = grain;
    this.hot[i] = 0;
    this.closed[i] = 0;
    return i;
  }

  /** Something has come out of a hold. */
  #left(t: Gone): void {
    // Never more than the containers and the plating can make.
    if (this.flying >= PIECES) throw new Error('Too many pieces');
    const i = this.#add(t.at, t.speed, t.kg, t.tag, t.kind === 'liquid' ? 0.1 : t.radius, this.#born++);
    this.closed[i] = Number(t.kind === 'solid' || t.radius === CRATE);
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
      if (spare <= 0 || this.plating[n]! <= 0) continue;
      const lost = Math.min(this.plating[n]!, spare * 150 * dt / HEAT[2]!);
      this.plating[n]! -= lost;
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
    for (const o of [this.kg, this.stuff, this.hot, this.seed, this.grain, this.closed]) o[i] = o[last]!;
  }

  #fly(): void {
    const { at, speed: v, kg, crash } = this, dt = crash.dt, air = this.world === 'planet';
    for (let i = this.flying - 1; i >= 0; i--) {
      const o = i * 3, m = this.stuff[i]! as Material;
      v[o + 1]! -= crash.gravity * dt;
      if (air) {
        const rho = AIR_DENSITY * Math.exp(-Math.max(0, at[o + 1]!) / SCALE_HEIGHT);
        const speed = hypot3(v[o]!, v[o + 1]!, v[o + 2]!);
        const box = this.closed[i];
        if (box && 0.5 * rho * speed * speed > CRUSH) {
          const load = kg[i]!, place = [at[o]!, at[o + 1]!, at[o + 2]!], going = [v[o]!, v[o + 1]!, v[o + 2]!];
          this.#remove(i);
          if (!this.#scatter(place, going, load, m, CRATE, 15)) throw new Error('Too many pieces');
          continue;
        }
        // A piece is a closed container, one lump, or many fragments of its grain size flying together.
        const r = box ? CRATE : Math.min(this.grain[i]!, Math.cbrt(3 * kg[i]! / (4 * Math.PI * DENSITY[m]!))), face = box ? Math.PI * r * r : 3 * kg[i]! / (4 * DENSITY[m]! * r);
        const keep = 1 / (1 + 0.5 * rho * speed * face / kg[i]! * dt);
        for (let k = 0; k < 3; k++) v[o + k]! *= keep;
        const flux = 1.74e-4 * Math.sqrt(rho / r) * speed ** 3;
        this.hot[i] = Math.min(1, flux / 1.5e6);
        const spare = flux - radiated(MELT[m]!);
        if (spare > 0 && !box) {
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
    if (m === 2) for (const x of this.plating) aboard += x;
    for (const t of this.inside.things) if (t.tag === m) aboard += t.kg;
    for (let i = 0; i < this.flying; i++) if (this.stuff[i] === m) flying += this.kg[i]!;
    const g = this.ground;
    const ground = m === 0 ? g.waterKg : (m === 1 ? g.heapSoil : g.heapMetal).reduce((a, x) => a + x, 0);
    return { aboard, flying, ground, burnt: this.burnt[m]!, gone: g.gone[MATERIALS[m]!] };
  }

  dispose(): void { this.crash.dispose(); }
}

/** What a hot surface sends away as light, W/m². */
function radiated(kelvin: number): number { return 0.8 * 5.67e-8 * kelvin ** 4; }
