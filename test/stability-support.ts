/**
 * Plan 013, phases 13.0 and 13.1: shared helpers for the ringing and stability measurements.
 * Measurement only: nothing here changes the solver, the damping or the core.
 *
 * - the growth-against-decay classifier of the plan (windows of 10 s, a log-amplitude slope);
 * - a window tracker that turns a per-step tip or mid-height displacement and an island's
 *   kinetic energy into those windows;
 * - the scenes: the owner's pinned wing and its variants, a free wing, the terrain page tower
 *   (`STANDARD_TOWER` on rock) and a craft-built stack of five tanks and a truss on rock.
 *
 * Velocities are position differences over one 60 Hz step (the world exposes positions only), so
 * the kinetic energy is an approximation good for classes and slopes, not for ledgers.
 */
import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { prepareDrop, type Spot } from '../src/landing.ts';
import { prepareFlight } from '../src/flight.ts';
import { loadCraft } from '../src/parts/craft-file.ts';
import { compileCraft, type Craft } from '../src/parts/assemble.ts';
import { member, type MaterialId } from '../src/parts/material.ts';
import { buildTower, MEMBER, STANDARD_TOWER, type TowerLayout } from '../src/scenes3d.ts';
import { World } from '../src/world.ts';

export const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
export const DT = 1 / 60;
/** 10 s of simulated time, the classifier's window, in steps. */
export const WINDOW_STEPS = 600;

export async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

/** The long (10 minute) runs only happen with `RIBCAGE_LONG=1`; the default suite runs a short check. */
export const LONG = process.env.RIBCAGE_LONG === '1';

// ------------------------------------------------------------------------------------------
// The classifier

export type Class = 'rest' | 'decay' | 'limit-cycle' | 'growth';

export interface Verdict {
  class: Class;
  /** Slope of ln(amplitude) against time over the windows after `fromS`, 1/s (NaN when too few windows). */
  sigma: number;
  /** Slope of ln(kinetic maximum) over the same windows. */
  sigmaK: number;
  /** The class the kinetic maximum alone gives (same thresholds, doubled). */
  classK: 'rest' | 'decay' | 'flat' | 'growth';
  /** True when the kinetic class disagrees with the amplitude class (the plan says: log it, re-run at 2x and 1/2 the damping). */
  mismatch: boolean;
  /** First window that breaks the "doubles its own minimum" rule, or -1. */
  doubledAt: number;
  /** Amplitudes and kinetic maxima per window, as given. */
  a: number[];
  K: number[];
}

export const REST_AMPLITUDE = 1e-6;
export const SIGMA_BAND = 0.001;
export const GROWTH_FLOOR = 1e-5;
const LN_FLOOR = 1e-12;

/** Least-squares slope of `y` against `x`. */
export function slope(x: readonly number[], y: readonly number[]): number {
  const n = x.length;
  if (n < 2) return NaN;
  const mx = x.reduce((s, v) => s + v, 0) / n;
  const my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i]! - mx) * (y[i]! - my);
    sxx += (x[i]! - mx) * (x[i]! - mx);
  }
  return sxy / sxx;
}

/**
 * The plan's classifier. `a[k]` is the amplitude (half peak-to-peak of the tracked displacement)
 * and `K[k]` the kinetic maximum of window `k` (windows of `windowS` seconds from the start of the
 * run); the fit and the rest test use the windows that start at or after `fromS` (60 s).
 */
export function classify(a: readonly number[], K: readonly number[], windowS = 10, fromS = 60): Verdict {
  const first = Math.ceil(fromS / windowS);
  const ks: number[] = [];
  for (let k = first; k < a.length; k++) ks.push(k);
  const t = ks.map((k) => (k + 0.5) * windowS);
  const sigma = slope(t, ks.map((k) => Math.log(Math.max(a[k]!, LN_FLOOR))));
  const sigmaK = slope(t, ks.map((k) => Math.log(Math.max(K[k]!, LN_FLOOR))));
  let doubledAt = -1;
  let min = Infinity;
  for (let k = 0; k < a.length; k++) {
    if (doubledAt < 0 && k > 0 && a[k]! >= GROWTH_FLOOR && a[k]! > 2 * min) doubledAt = k;
    min = Math.min(min, a[k]!);
  }
  let cls: Class;
  if (ks.length > 0 && ks.every((k) => a[k]! < REST_AMPLITUDE)) cls = 'rest';
  else if (sigma > SIGMA_BAND || doubledAt >= 0) cls = 'growth';
  else if (sigma < -SIGMA_BAND) cls = 'decay';
  else cls = 'limit-cycle';
  // K is an energy: it moves at twice the amplitude's rate.
  const kRest = ks.length > 0 && ks.every((k) => K[k]! < 1e-12);
  const classK = cls === 'rest' && kRest ? 'rest' : sigmaK > 2 * SIGMA_BAND ? 'growth' : sigmaK < -2 * SIGMA_BAND ? 'decay' : 'flat';
  const expectK = cls === 'growth' ? 'growth' : cls === 'decay' ? 'decay' : cls === 'limit-cycle' ? 'flat' : 'rest';
  const mismatch = cls === 'rest' ? false : classK !== expectK;
  return { class: cls, sigma, sigmaK, classK, mismatch, doubledAt, a: [...a], K: [...K] };
}

/** Feeds per-step samples, closes a window every `windowSteps`, keeps the amplitude and kinetic maximum of each. */
export class WindowTracker {
  readonly a: number[] = [];
  readonly K: number[] = [];
  readonly #steps: number;
  #n = 0;
  #lo: number[] = [Infinity, Infinity, Infinity];
  #hi: number[] = [-Infinity, -Infinity, -Infinity];
  #kmax = 0;

  constructor(windowSteps = WINDOW_STEPS) {
    this.#steps = windowSteps;
  }

  /** `d` is the tracked displacement (x, y, z); `axes` which of them count; `k` the kinetic energy now. */
  push(d: readonly [number, number, number], axes: readonly number[], k: number): void {
    for (const ax of axes) {
      this.#lo[ax] = Math.min(this.#lo[ax]!, d[ax]!);
      this.#hi[ax] = Math.max(this.#hi[ax]!, d[ax]!);
    }
    this.#kmax = Math.max(this.#kmax, k);
    if (++this.#n === this.#steps) {
      let amp = 0;
      for (const ax of axes) amp = Math.max(amp, 0.5 * (this.#hi[ax]! - this.#lo[ax]!));
      this.a.push(amp);
      this.K.push(this.#kmax);
      this.#n = 0;
      this.#lo = [Infinity, Infinity, Infinity];
      this.#hi = [-Infinity, -Infinity, -Infinity];
      this.#kmax = 0;
    }
  }
}

/** Kinetic energy of the free nodes from two successive position arrays (velocity = difference / dt). */
export function kinetic(prev: Float64Array, now: Float64Array, mass: readonly number[]): number {
  let k = 0;
  for (let i = 0; i < mass.length; i++) {
    const m = mass[i]!;
    if (!(m > 0) || !Number.isFinite(m)) continue;
    const dx = (now[3 * i]! - prev[3 * i]!) / DT;
    const dy = (now[3 * i + 1]! - prev[3 * i + 1]!) / DT;
    const dz = (now[3 * i + 2]! - prev[3 * i + 2]!) / DT;
    k += 0.5 * m * (dx * dx + dy * dy + dz * dz);
  }
  return k;
}

/** Kinetic energy about the rigid motion: the centre-of-mass velocity and the spin from the angular momentum removed. */
export function internalKinetic(prev: Float64Array, now: Float64Array, mass: readonly number[]): { k: number; spin: number } {
  const n = mass.length;
  let mt = 0;
  const c = [0, 0, 0];
  const v = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const m = mass[i]!;
    mt += m;
    for (let a = 0; a < 3; a++) {
      c[a]! += m * now[3 * i + a]!;
      v[a]! += (m * (now[3 * i + a]! - prev[3 * i + a]!)) / DT;
    }
  }
  for (let a = 0; a < 3; a++) {
    c[a]! /= mt;
    v[a]! /= mt;
  }
  const L = [0, 0, 0];
  const I = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const m = mass[i]!;
    const r = [now[3 * i]! - c[0]!, now[3 * i + 1]! - c[1]!, now[3 * i + 2]! - c[2]!];
    const u = [(now[3 * i]! - prev[3 * i]!) / DT - v[0]!, (now[3 * i + 1]! - prev[3 * i + 1]!) / DT - v[1]!, (now[3 * i + 2]! - prev[3 * i + 2]!) / DT - v[2]!];
    L[0]! += m * (r[1]! * u[2]! - r[2]! * u[1]!);
    L[1]! += m * (r[2]! * u[0]! - r[0]! * u[2]!);
    L[2]! += m * (r[0]! * u[1]! - r[1]! * u[0]!);
    const r2 = r[0]! * r[0]! + r[1]! * r[1]! + r[2]! * r[2]!;
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) I[3 * a + b]! += m * ((a === b ? r2 : 0) - r[a]! * r[b]!);
    }
  }
  // Solve I w = L (3x3 by Cramer).
  const [a, b, cc, d, e, f, g, h, i2] = I as [number, number, number, number, number, number, number, number, number];
  const det = a * (e * i2 - f * h) - b * (d * i2 - f * g) + cc * (d * h - e * g);
  let w = [0, 0, 0];
  if (Math.abs(det) > 0) {
    w = [
      (L[0]! * (e * i2 - f * h) - b * (L[1]! * i2 - f * L[2]!) + cc * (L[1]! * h - e * L[2]!)) / det,
      (a * (L[1]! * i2 - f * L[2]!) - L[0]! * (d * i2 - f * g) + cc * (d * L[2]! - L[1]! * g)) / det,
      (a * (e * L[2]! - L[1]! * h) - b * (d * L[2]! - L[1]! * g) + L[0]! * (d * h - e * g)) / det,
    ];
  }
  let k = 0;
  for (let i = 0; i < n; i++) {
    const m = mass[i]!;
    const r = [now[3 * i]! - c[0]!, now[3 * i + 1]! - c[1]!, now[3 * i + 2]! - c[2]!];
    const rot = [w[1]! * r[2]! - w[2]! * r[1]!, w[2]! * r[0]! - w[0]! * r[2]!, w[0]! * r[1]! - w[1]! * r[0]!];
    const u = [(now[3 * i]! - prev[3 * i]!) / DT - v[0]! - rot[0]!, (now[3 * i + 1]! - prev[3 * i + 1]!) / DT - v[1]! - rot[1]!, (now[3 * i + 2]! - prev[3 * i + 2]!) / DT - v[2]! - rot[2]!];
    k += 0.5 * m * (u[0]! * u[0]! + u[1]! * u[1]!  + u[2]! * u[2]!);
  }
  return { k, spin: Math.hypot(w[0]!, w[1]!, w[2]!) };
}

// ------------------------------------------------------------------------------------------
// Wings

export interface WingOptions {
  material: MaterialId;
  /** Spar area in m^2; undefined is the generator's default (4e-4). */
  sparArea?: number;
  mass?: number;
  zeta?: number;
  /** Structural damping rate (1/s) sent for every craft node; undefined is the assembler's default (`STRUCT_DAMP_DEFAULT`), 0 sends none. */
  structDamp?: number;
}

/** The owner's wing: span 5 m, 5 bays, mass 600 kg, spar 3e-5 m^2. */
export const OWNER_SPAR = 3e-5;

function wingCraft(o: WingOptions, withFuselage: boolean, y: number): string {
  const wing = { id: 'wing', type: 'wing', params: { span: 5, chord: 1.5, taper: 0.7, thickness: 0.5, bays: 5, material: o.material, ...(o.sparArea === undefined ? {} : { sparArea: o.sparArea }), skinArea: 0.00004, mass: o.mass ?? 600 } };
  const fuselage = { id: 'fuselage', type: 'truss', params: { section: 'square', length: 4.5, width: 0.5, bays: 3, material: 'aluminium', memberArea: 0.0014, mass: 500 } };
  const file = withFuselage
    ? { format: 'ribcage-craft', version: 1, root: 'fuselage', place: { x: 0, y, z: 0, yaw: 0, pitch: 0 }, parts: [fuselage, wing], joins: [{ child: 'wing', childPort: 'mount', parent: 'fuselage', parentPort: 'side-2-3', clock: 0 }] }
    : { format: 'ribcage-craft', version: 1, root: 'wing', place: { x: 0, y, z: 0, yaw: 0, pitch: 0 }, parts: [wing], joins: [] };
  return JSON.stringify(file);
}

export interface WingScene {
  world: World;
  craft: Craft;
  /** Tip node: the free node farthest from the pinned fuselage (or from the root). */
  tip: number;
  /** The wing's own nodes that are not on the fuselage. */
  wingNodes: number[];
  pinned: number[];
  /** Mass of each node (Infinity for pinned). */
  mass: number[];
  /** Nodes within the outermost bay, where a pluck acts. */
  tipNodes: number[];
  /** Node masses and beam ω_b of the wing's own beams (rad/s). */
  beams: { area: number; omega: number }[];
}

/** Which of the craft's nodes the wing brought (not merged into the fuselage). */
function wingOwn(craft: Craft): number[] {
  const wingEntry = craft.tree.find((t) => t.id === 'wing')!;
  const fus = new Set(craft.tree.find((t) => t.id === 'fuselage')?.nodeOf ?? []);
  return [...new Set(wingEntry.nodeOf)].filter((n) => !fus.has(n));
}

/**
 * The pinned wing of the owner's report (fuselage nodes pinned), or a free wing alone.
 * `zeta` overrides every beam's damping ratio; leave it out for the generators' own.
 */
export function wingScene(core: Core, o: WingOptions, pinned: boolean): WingScene {
  const loaded = loadCraft(wingCraft(o, pinned, pinned ? 6 : 1000));
  if (o.zeta !== undefined) for (const b of loaded.craft.beams) b.zeta = o.zeta;
  const batch = new CommandBatch();
  compileCraft(batch, loaded.craft, { segments: false, aero: false, structDamp: o.structDamp });
  const pin: number[] = pinned ? [...new Set(loaded.craft.tree.find((t) => t.id === 'fuselage')!.nodeOf)] : [];
  for (const n of pin) batch.setInvMass(n, 0);
  const world = new World(core);
  world.apply(batch);
  const craft = loaded.craft;
  const p0 = world.positions();
  const own = wingOwn(craft);
  let tip = own[0]!;
  let far = -1;
  for (const i of own) {
    const d = Math.hypot(p0[3 * i]!, p0[3 * i + 2]!);
    if (d > far) {
      far = d;
      tip = i;
    }
  }
  const mass = craft.nodes.map((n, i) => (pin.includes(i) ? Infinity : n.mass));
  const tipNodes = own.filter((i) => Math.hypot(p0[3 * i]!, p0[3 * i + 2]!) > far - 0.6);
  // omega_b of each beam: sqrt(k / mu), the beam's own axial frequency.
  const beams: { area: number; omega: number }[] = [];
  for (const b of craft.beams) {
    if (!own.includes(b.a) && !own.includes(b.b)) continue;
    const len = Math.hypot(p0[3 * b.a]! - p0[3 * b.b]!, p0[3 * b.a + 1]! - p0[3 * b.b + 1]!, p0[3 * b.a + 2]! - p0[3 * b.b + 2]!);
    const k = member(b.material, b.area).ea / len;
    const ma = mass[b.a]!;
    const mb = mass[b.b]!;
    const mu = ma === Infinity ? mb : mb === Infinity ? ma : (ma * mb) / (ma + mb);
    beams.push({ area: b.area, omega: Math.sqrt(k / mu) });
  }
  return { world, craft, tip, wingNodes: own, pinned: pin, mass, tipNodes, beams };
}

// ------------------------------------------------------------------------------------------
// Towers

export interface TowerScene {
  world: World;
  mass: number[];
  /** Node whose displacement is tracked: mid-height, one corner. */
  mid: number;
  top: number[];
  /** Commands for step `s` (a small knock at step `KNOCK_AT`). */
  knock: (s: number) => CommandBatch | null;
}

export const SETTLE_STEPS = 300;
export const KNOCK_STEPS = 6;
/** Newtons on the tower roof (total) and on the stack's middle ring, for `KNOCK_STEPS` steps along +x. */
export const TOWER_KNOCK_N = 3e3;
export const STACK_KNOCK_N = 1e3;

/** The terrain page tower on rock, in the core's default (sleeping off), as `scenes3d.ts` builds it. */
export function towerScene(core: Core): TowerScene {
  const world = new World(core);
  const b = new CommandBatch();
  const layout: TowerLayout = buildTower(b, STANDARD_TOWER);
  world.apply(b);
  const roof = [0, 1, 2, 3].map((c) => layout.node(STANDARD_TOWER.storeys, c));
  return {
    world,
    mass: Array.from({ length: layout.nodeCount }, () => MEMBER.nodeMass),
    mid: layout.node(Math.floor(STANDARD_TOWER.storeys / 2), 0),
    top: roof,
    knock: (s) => {
      if (s < SETTLE_STEPS || s >= SETTLE_STEPS + KNOCK_STEPS) return null;
      const k = new CommandBatch();
      for (const n of roof) k.addForce(n, TOWER_KNOCK_N / 4, 0, 0);
      return k;
    },
  };
}

/** Five tanks on a truss, one stack, placed on the landing pad on rock; sleeping at the flight default (on). */
export const STACK_CRAFT = JSON.stringify({
  format: 'ribcage-craft',
  version: 1,
  root: 'truss',
  place: { x: 0, y: 2, z: 0, yaw: 0 },
  parts: [
    { id: 'truss', type: 'truss', params: { section: 'square', length: 2, width: 1.7678, bays: 2, material: 'aluminium', memberArea: 0.0014, mass: 400 } },
    ...[0, 1, 2, 3, 4].map((i) => ({ id: `tank${i}`, type: 'tank', params: { radius: 1.25, length: 2.5, ringNodes: 4, rings: 4, material: 'aluminium', wallArea: 0.0008, mass: 1000 } })),
  ],
  joins: [
    { child: 'tank0', childPort: 'bottom', parent: 'truss', parentPort: 'top', clock: 0 },
    ...[1, 2, 3, 4].map((i) => ({ child: `tank${i}`, childPort: 'bottom', parent: `tank${i - 1}`, parentPort: 'top', clock: 0 })),
  ],
});

/** Sleeping is the flight default; `sleeping: false` is the all-live comparison. */
export function stackScene(core: Core, options: { sleeping?: boolean } = {}): TowerScene {
  const spot: Spot = { name: 'pad', x: 0, z: 0, yaw: 0 };
  const flight = prepareDrop(STACK_CRAFT, spot, 0, undefined, options);
  const world = new World(core);
  world.apply(flight.setup);
  const craft = flight.loaded.craft;
  const p0 = world.positions();
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < craft.nodes.length; i++) {
    lo = Math.min(lo, p0[3 * i + 1]!);
    hi = Math.max(hi, p0[3 * i + 1]!);
  }
  const midY = (lo + hi) / 2;
  let mid = 0;
  let best = Infinity;
  for (let i = 0; i < craft.nodes.length; i++) {
    const d = Math.abs(p0[3 * i + 1]! - midY) + 1e-3 * (p0[3 * i]! < 0 ? 1 : 0);
    if (d < best) {
      best = d;
      mid = i;
    }
  }
  const ring = [...Array(craft.nodes.length).keys()].filter((i) => Math.abs(p0[3 * i + 1]! - p0[3 * mid + 1]!) < 1e-3);
  const topY = hi - 1e-3;
  return {
    world,
    mass: craft.nodes.map((n) => n.mass),
    mid,
    top: [...Array(craft.nodes.length).keys()].filter((i) => p0[3 * i + 1]! > topY),
    knock: (s) => {
      if (s < SETTLE_STEPS || s >= SETTLE_STEPS + KNOCK_STEPS) return null;
      const k = new CommandBatch();
      for (const n of ring) k.addForce(n, STACK_KNOCK_N / ring.length, 0, 0);
      return k;
    },
  };
}

export { prepareFlight };

export interface RunResult {
  a: number[];
  K: number[];
  verdict: Verdict;
  maxSubsteps: number;
  /** Mean position of the tracked node over the last window, and its drift between 60 s and 600 s windows. */
  endMean: [number, number, number];
  /** Tracked horizontal positions of the top, first knock-time and last window mean, for the drift number. */
  topDrift: number;
  events: number;
  /** Wall time, ms. */
  ms: number;
}

/**
 * Runs `seconds` of simulated time after the settle and the knock (`SETTLE_STEPS` steps first, windows
 * counted from the knock) and classifies the tracked node `mid` (horizontal x, z).
 */
export function runScene(scene: TowerScene, seconds: number, progress?: (s: number) => void): RunResult {
  const t0 = Date.now();
  const tracker = new WindowTracker();
  const total = SETTLE_STEPS + Math.round(seconds * 60);
  let prev = scene.world.positions();
  let maxSub = 0;
  let events = 0;
  let sumTop0 = [0, 0, 0];
  let sumTopEnd = [0, 0, 0];
  const topMean = (p: Float64Array): number[] => {
    const m = [0, 0, 0];
    for (const n of scene.top) for (let a = 0; a < 3; a++) m[a]! += p[3 * n + a]! / scene.top.length;
    return m;
  };
  const winMeanTop: number[][] = [];
  let acc = [0, 0, 0];
  let cnt = 0;
  for (let s = 0; s < total; s++) {
    const cmds = scene.knock(s);
    if (cmds) scene.world.apply(cmds);
    maxSub = Math.max(maxSub, scene.world.step());
    events += scene.world.events().length;
    const p = scene.world.positions();
    if (s >= SETTLE_STEPS) {
      tracker.push([p[3 * scene.mid]!, p[3 * scene.mid + 1]!, p[3 * scene.mid + 2]!], [0, 2], kinetic(prev, p, scene.mass));
      const tm = topMean(p);
      for (let a = 0; a < 3; a++) acc[a]! += tm[a]!;
      if (++cnt === WINDOW_STEPS) {
        winMeanTop.push(acc.map((v) => v / cnt));
        acc = [0, 0, 0];
        cnt = 0;
      }
      if (progress && (s - SETTLE_STEPS) % 3600 === 3599) progress((s - SETTLE_STEPS + 1) / 60);
    }
    prev = p;
  }
  const verdict = classify(tracker.a, tracker.K);
  const w60 = winMeanTop[Math.min(5, winMeanTop.length - 1)]!;
  const wEnd = winMeanTop[winMeanTop.length - 1]!;
  sumTop0 = w60;
  sumTopEnd = wEnd;
  const topDrift = Math.hypot(sumTopEnd[0]! - sumTop0[0]!, sumTopEnd[2]! - sumTop0[2]!);
  return { a: tracker.a, K: tracker.K, verdict, maxSubsteps: maxSub, endMean: [wEnd[0]!, wEnd[1]!, wEnd[2]!], topDrift, events, ms: Date.now() - t0 };
}
