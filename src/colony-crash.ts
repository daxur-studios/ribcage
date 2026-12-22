/**
 * Purpose: a spinning space colony, 3.2 km in radius and 32 km long, held together by about 800 joints and
 * beams roughly a kilometre long. Rim motors change its spin, and it can be dropped on flat ground.
 * Value: tests whether one engine can break a megastructure in real time. Spin tension, buckling and tearing
 * all come from the live beams. Nothing here is scripted.
 * Notes: the engine runs a model at 1/16 size. With gravity unchanged, everything in the model happens four times
 * sooner (Froude scaling), forces and strains are the same, and one 60 Hz step covers 1/15 s of the real thing.
 * Big things move slowly enough for that, and it costs a quarter as much. Everything outside is in SI at full size.
 * The skin is lumped: each beam stands for the strip of hull it runs along, so its force is
 * real but detail finer than a cell (about 0.84 by 1 km) is not. No air, and the ground does not dent.
 */

import { CommandBatch, SELF_FORCED } from './commands.ts';
import { BEAM_BROKEN, EVENT_BREAK, type Core } from './core.ts';
import { hypot3 } from './det-math.ts';
import { World } from './world.ts';

export const RADIUS = 3200;
export const LENGTH = 32000;
/** Cells around and rings along. */
export const AROUND = 24;
export const RINGS = 33;
export const CELL = LENGTH / (RINGS - 1);
export const G = 9.81;
/** Spin that gives one g at the hull, rad/s (one turn in 113 s). */
export const ONE_G_SPIN = Math.sqrt(G / RADIUS);
/** Rim motors: one g of spin takes 20 s. */
export const SPIN_RATE = ONE_G_SPIN / 20;

/** Hull, soil and water, kg per m² of shell. */
const AREAL = 10_000;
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
const GROUND_HALF = GROUND_CELL * (GROUND_N - 1) / 2;
export const BULK = 300;
/** Tallest mound one joint leaves, m. */
const MOUND = 120;
/** At rest: this close to the ground (m), this slow (m/s), for this many steps. Four times as many on top of other wreckage. */
const NEAR = 15, SLOW = 12, CALM = 12;
/** Fastest the ground comes up, m a step. */
const RISE = 4;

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
}

/** As the engine takes it, at model size. */
export interface Beam { a: number; b: number; rest: number; compliance: number; damping: number; yieldStrain: number; breakStrain: number; /** Runs along the hull, so other wreckage can land on it. */ skin: boolean }
export interface Hull { nodes: Float64Array; mass: Float64Array; beams: Beam[] }

export const joint = (ring: number, around: number): number => ring * AROUND + ((around % AROUND) + AROUND) % AROUND;
export const HUBS: readonly [number, number] = [RINGS * AROUND, RINGS * AROUND + 1];
/** Three strips of land and three of window, each four cells wide. */
export const isWindow = (around: number): boolean => Math.floor(around / 4) % 2 === 1;

/** Fixed scatter in 0..1: no two welds are equally good, so tears do not run in perfect rings. */
export function scatter(n: number): number {
  let h = Math.imul(n + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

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
    const rest = hypot3(nodes[a * 3]! - nodes[b * 3]!, nodes[a * 3 + 1]! - nodes[b * 3 + 1]!, nodes[a * 3 + 2]! - nodes[b * 3 + 2]!);
    const stiffness = YOUNG * SKIN * width / rest * MODEL;
    const weak = 0.8 + 0.4 * scatter(beams.length);
    beams.push({ a, b, rest: rest / MODEL, compliance: 1 / stiffness, damping: 0.04 * Math.sqrt(stiffness * Math.min(mass[a]!, mass[b]!)),
      yieldStrain: YIELD * weak, breakStrain: BREAK * weak, skin });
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

export class ColonyCrash {
  readonly world: World;
  readonly hull: Hull;
  readonly totalMass: number;
  /** Joint positions now and one step ago, m. */
  pos: Float64Array;
  was: Float64Array;
  /** What to draw, between the two. */
  readonly shown: Float64Array;
  readonly broken: Uint8Array;
  brokenCount = 0;
  tick = 0;
  /** The spin the motors work towards, rad/s, or null when off. */
  target: number | null = null;
  falling = false;
  /** Step of the first ground touch, and the speed and energy (J) just before it. */
  impact: { tick: number; speed: number; energy: number } | null = null;
  /** How high each joint rides above what it lies on, m. */
  readonly rest: Float64Array;
  /** Joints that have become ground. */
  readonly settled: Uint8Array;
  settledCount = 0;
  /** Rubble ground heights, m, or null without rubble; `groundTick` is the last step they changed. */
  readonly ground: Float64Array | null;
  groundTick = 0;
  readonly #collide: boolean;
  readonly #due = new Map<number, number>();
  readonly #calm: Float64Array;
  /** Settled joints still holding a live one: fixed in place, not yet deleted. */
  readonly #anchors = new Set<number>();
  readonly #beamsOf: number[][];
  /** Beams that broke during the last step. */
  readonly fresh: number[] = [];

  constructor(core: Core, options: CrashOptions = {}) {
    const { height = 9000, tilt = 0.14, spin = 0, collide = false, rubble = false } = options;
    this.hull = hull(height, tilt);
    this.world = new World(core);
    const b = new CommandBatch();
    if (rubble) b.setTerrain(GROUND_N, GROUND_N, -GROUND_HALF / MODEL, -GROUND_HALF / MODEL, GROUND_CELL / MODEL, 0.7);
    else b.setTerrain(65, 65, -256_000 / MODEL, -256_000 / MODEL, 8000 / MODEL, 0.7);
    this.ground = rubble ? new Float64Array(GROUND_N * GROUND_N) : null;
    b.setMaxSpeed(20_000 / FASTER);
    const { nodes, mass, beams } = this.hull;
    this.rest = Float64Array.from(mass, (_, n) => collide || rubble ? thin(n) : depth(n));
    this.settled = new Uint8Array(mass.length);
    this.#collide = collide;
    this.#calm = new Float64Array(mass.length);
    this.#beamsOf = Array.from(mass, () => []);
    beams.forEach((s, k) => { this.#beamsOf[s.a]!.push(k); this.#beamsOf[s.b]!.push(k); });
    for (let n = 0; n < mass.length; n++) b.addNode(nodes[n * 3]! / MODEL, nodes[n * 3 + 1]! / MODEL, nodes[n * 3 + 2]! / MODEL, 1 / mass[n]!, this.rest[n]! / MODEL);
    for (const s of beams) b.addBeam(s.a, s.b, s);
    if (collide) {
      b.allCollide('beams', beams.map(s => s.skin));
      for (let n = 0; n < mass.length; n++) b.setPartTags(n, 1, n);
      b.setContact(0.6, 40 / FASTER);
    }
    const { rejected } = this.world.apply(b);
    if (rejected) throw new Error(`the colony was refused: ${rejected} commands`);
    this.totalMass = mass.reduce((a, m) => a + m, 0);
    this.pos = nodes.slice();
    this.was = nodes.slice();
    this.broken = new Uint8Array(beams.length);
    this.shown = nodes.slice();
    // Starting at speed stretches the hull at once. Let that ringing die before anyone looks.
    this.#damp(3);
    if (spin) {
      this.#turn(spin / DT);
      for (let i = 0; i < 90; i++) this.step();
      this.tick = 0;
    }
    this.#damp(0.03);
  }

  /** Flex lost to the structure, 1/s. */
  #damp(rate: number): void {
    const b = new CommandBatch();
    b.setStructDamp(0, this.hull.mass.length, rate * FASTER);
    this.world.apply(b);
  }

  /** Fills `shown` with the joints `part` (0 to 1) of the way from the last step to this one. */
  blend(part: number): void {
    for (let i = 0; i < this.pos.length; i++) this.shown[i] = this.was[i]! + (this.pos[i]! - this.was[i]!) * part;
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
      const r = [0, 1, 2].map(k => p[n * 3 + k]! - centre[k]!), v = [0, 1, 2].map(k => (p[n * 3 + k]! - q[n * 3 + k]!) / DT);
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
    const b = new CommandBatch(), { mass } = this.hull;
    for (let n = 0; n < mass.length; n++) b.addForce(n, mass[n]! * forward / DT, -mass[n]! * down / DT, 0);
    this.world.apply(b);
  }

  step(): void {
    if (this.target !== null && !this.falling) {
      const gap = this.target - this.spin;
      if (Math.abs(gap) > 1e-6) this.#turn(Math.max(-SPIN_RATE, Math.min(SPIN_RATE, gap / DT)));
    }
    if (this.falling) this.world.step();
    else this.world.stepInFrame({ pivot: [0, 0, 0], residual: [0, 0, 0], omega: [0, 0, 0], alpha: [0, 0, 0] });
    this.tick++;
    this.was.set(this.pos);
    const p = this.world.positions();
    for (let i = 0; i < p.length; i++) if (!this.settled[(i / 3) | 0]) this.pos[i] = p[i]! * MODEL;
    this.fresh.length = 0;
    for (const e of this.world.events()) if (e.kind === EVENT_BREAK && !this.broken[e.index]) {
      this.broken[e.index] = 1;
      this.brokenCount++;
      this.fresh.push(e.index);
    }
    if (this.falling && !this.impact) {
      let low = Infinity;
      for (let n = 0; n < this.hull.mass.length; n++) low = Math.min(low, this.pos[n * 3 + 1]! - this.rest[n]!);
      if (low < 1) {
        this.impact = { tick: this.tick, ...this.#motion() };
        // An unbroken hull cannot reach itself, so the search starts here.
        if (this.#collide) { const b = new CommandBatch(); b.setSelfCollide(SELF_FORCED); this.world.apply(b); }
      }
    }
    if (this.ground && this.impact) this.#settle(this.ground);
  }

  /** Height of the rubble ground, m. */
  groundAt(x: number, z: number): number {
    const g = this.ground;
    if (!g) return 0;
    const u = Math.max(0, Math.min(GROUND_N - 1.001, (x + GROUND_HALF) / GROUND_CELL)), v = Math.max(0, Math.min(GROUND_N - 1.001, (z + GROUND_HALF) / GROUND_CELL));
    const i = Math.floor(u), j = Math.floor(v), a = u - i, c = v - j, k = i + j * GROUND_N;
    // The engine's own two triangles.
    return a >= c ? g[k]! + a * (g[k + 1]! - g[k]!) + c * (g[k + GROUND_N + 1]! - g[k + 1]!)
      : g[k]! + a * (g[k + GROUND_N + 1]! - g[k + GROUND_N]!) + c * (g[k + GROUND_N]! - g[k]!);
  }

  /**
   * Joints lying still, among others lying still, are fixed in place, and their hull becomes ground of the same mass.
   * They leave the simulation once nothing live is tied to them. Sooner, and falling hull squirts their neighbours into the air.
   */
  #settle(ground: Float64Array): void {
    const { mass, beams } = this.hull, p = this.pos, q = this.was, slow = SLOW * DT, b = new CommandBatch();
    for (let n = 0; n < mass.length; n++) {
      if (this.settled[n]) continue;
      const i = n * 3, moved = hypot3(p[i]! - q[i]!, p[i + 1]! - q[i + 1]!, p[i + 2]! - q[i + 2]!);
      // On the ground, or still for so long that it must be lying on other wreckage.
      const low = p[i + 1]! - this.rest[n]! - this.groundAt(p[i]!, p[i + 2]!) < NEAR;
      this.#calm[n] = moved >= slow ? 0 : Math.min(CALM, this.#calm[n]! + (low ? 1 : 0.25));
    }
    let sent = 0;
    for (let n = 0; n < mass.length; n++) {
      if (this.settled[n] || this.#calm[n]! < CALM) continue;
      if (this.#beamsOf[n]!.some(k => !this.broken[k] && this.#calm[beams[k]!.a === n ? beams[k]!.b : beams[k]!.a]! < CALM)) continue;
      this.settled[n] = 1;
      this.settledCount++;
      this.#deposit(p[n * 3]!, p[n * 3 + 2]!, mass[n]! / BULK);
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
      if (y - this.groundAt(x, z) > 60 + 3 * fall) return;
      const k = Math.floor((x + GROUND_HALF) / GROUND_CELL) + Math.floor((z + GROUND_HALF) / GROUND_CELL) * GROUND_N;
      for (const at of [k, k + 1, k + GROUND_N, k + GROUND_N + 1]) under.add(at);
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
    for (const [k, left] of this.#due) {
      if (under.has(k)) continue;
      const up = Math.min(RISE, left);
      ground[k]! += up;
      if (left > up) this.#due.set(k, left - up); else this.#due.delete(k);
      b.terrainHeights(k, [ground[k]! / MODEL]);
      this.groundTick = this.tick;
      sent++;
    }
    if (sent) this.world.apply(b);
  }

  /** Adds `volume` m³ to the ground as a low mound about (x, z), wide enough to stay under `MOUND` m high. */
  #deposit(x: number, z: number, volume: number): void {
    const u = (x + GROUND_HALF) / GROUND_CELL, v = (z + GROUND_HALF) / GROUND_CELL;
    // A cone holds a third of its base times its height.
    const reach = Math.max(1.5, Math.sqrt(3 * volume / (Math.PI * MOUND)) / GROUND_CELL);
    const at: [number, number][] = [];
    let total = 0;
    for (let j = Math.max(0, Math.ceil(v - reach)); j <= Math.min(GROUND_N - 1, v + reach); j++) {
      for (let i = Math.max(0, Math.ceil(u - reach)); i <= Math.min(GROUND_N - 1, u + reach); i++) {
        const w = 1 - Math.sqrt((i - u) * (i - u) + (j - v) * (j - v)) / reach;
        if (w <= 0) continue;
        at.push([i + j * GROUND_N, w]);
        total += w;
      }
    }
    for (const [k, w] of at) this.#due.set(k, (this.#due.get(k) ?? 0) + volume / (GROUND_CELL * GROUND_CELL) * w / total);
  }

  #motion(): { speed: number; energy: number } {
    const { mass } = this.hull;
    let energy = 0;
    const v = [0, 0, 0];
    for (let n = 0; n < mass.length; n++) for (let k = 0; k < 3; k++) {
      const u = (this.pos[n * 3 + k]! - this.was[n * 3 + k]!) / DT;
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
