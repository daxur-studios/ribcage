/**
 * The water surface (plan 007, phase 7.4): a TypeScript mirror of `core/src/water.rs`, so a host can
 * read the sea without crossing into WebAssembly and a test can check the two agree.
 *
 * Value: one still level plus up to four Gerstner waves as a pure function of position and the integer
 * step count. See the Rust module for the maths; this follows it line for line. It uses `Math.sin`,
 * `Math.cos` and `Math.exp`, so it matches the core to about 1e-15 m, not bit for bit.
 */

import { GRAVITY, STEP_SECONDS } from './design.ts';

export const MAX_WAVES = 4;
/** Largest summed steepness * wavenumber * amplitude (`water::MAX_FOLD`). */
export const MAX_FOLD = 0.9;
/** Newton steps used to find the undisplaced point under a place (`water::ITERATIONS`). */
export const ITERATIONS = 3;
export const DEFAULT_DENSITY = 1025;
export const MIN_PERIOD = 2;
export const MAX_PERIOD = 1 << 24;
const TAU = 2 * Math.PI;
/** A wave phase above this many radians is reduced by `wrapPhase` (`water::WRAP_FROM`, plan 015, phase 15.5). */
export const WRAP_FROM = 1e5;
const TAU_HI = 6.283184051513672;
const TAU_LO = 1.2556659146019252e-6;

/** `water::wrap_phase`: a whole-cycle remainder of `theta` past `WRAP_FROM` rad, `theta` itself at or below it. */
export function wrapPhase(theta: number): number {
  if (!(Math.abs(theta) > WRAP_FROM) || !Number.isFinite(theta)) return theta;
  const n = Math.trunc(theta / TAU + (theta < 0 ? -0.5 : 0.5));
  return theta - n * TAU_HI - n * TAU_LO;
}

export interface Wave {
  dx: number;
  dz: number;
  k: number;
  omega: number;
  amp: number;
  q: number;
  period: number;
}

export interface WaterSample {
  height: number;
  normal: [number, number, number];
  velocity: [number, number, number];
}

export class Water {
  ever = false;
  level = 0;
  density = DEFAULT_DENSITY;
  waves: Wave[] = [];

  /** Mirrors `CMD_SET_WATER`: replaces the water and clears the waves; `false` when refused. */
  set(level: number, density = DEFAULT_DENSITY): boolean {
    if (!Number.isFinite(level) || !Number.isFinite(density) || density < 0) return false;
    this.ever = true;
    this.level = level;
    this.density = density;
    this.waves = [];
    return true;
  }

  /** Summed steepness * wavenumber * amplitude of the waves held. */
  fold(): number {
    let s = 0;
    for (const w of this.waves) s += w.q * w.k * w.amp;
    return s;
  }

  /** Mirrors `CMD_ADD_WAVE`: `false`, and nothing changed, when the core would refuse it. */
  addWave(dirX: number, dirZ: number, length: number, amp: number, q: number): boolean {
    if (!this.ever || this.waves.length >= MAX_WAVES) return false;
    if (![dirX, dirZ, length, amp, q].every(Number.isFinite)) return false;
    const norm = Math.sqrt(dirX * dirX + dirZ * dirZ);
    if (!(norm > 0) || !(length > 0) || amp < 0 || q < 0) return false;
    const k = TAU / length;
    const periods = TAU / Math.sqrt(GRAVITY * k) / STEP_SECONDS;
    if (!(periods >= MIN_PERIOD && periods < MAX_PERIOD)) return false;
    const period = Math.floor(periods + 0.5);
    if (!(period >= MIN_PERIOD && period < MAX_PERIOD)) return false;
    if (!(this.fold() + q * k * amp <= MAX_FOLD)) return false;
    this.waves.push({ dx: dirX / norm, dz: dirZ / norm, k, omega: TAU / (period * STEP_SECONDS), amp, q, period });
    return true;
  }

  #phases(step: number): number[] {
    return this.waves.map((w) => w.omega * ((step % w.period) * STEP_SECONDS));
  }

  #locate(x: number, z: number, psi: number[], n: number): [number, number] {
    let x0 = x;
    let z0 = z;
    for (let it = 0; it < n; it++) {
      let px = x0;
      let pz = z0;
      let a = 0;
      let b = 0;
      let c = 0;
      this.waves.forEach((w, i) => {
        const th = wrapPhase(w.k * (w.dx * x0 + w.dz * z0) - psi[i]!);
        const s = Math.sin(th);
        const co = Math.cos(th);
        const qa = w.q * w.amp;
        px -= qa * w.dx * s;
        pz -= qa * w.dz * s;
        const g = w.q * w.k * w.amp * co;
        a += g * w.dx * w.dx;
        b += g * w.dx * w.dz;
        c += g * w.dz * w.dz;
      });
      const rx = x - px;
      const rz = z - pz;
      const jxx = 1 - a;
      const jxz = -b;
      const jzz = 1 - c;
      const det = jxx * jzz - jxz * jxz;
      x0 += (jzz * rx - jxz * rz) / det;
      z0 += (jxx * rz - jxz * rx) / det;
    }
    return [x0, z0];
  }

  /** Height, normal and orbital velocity `depth` below the surface at `(x, z)`, with `n` Newton steps. */
  sampleWith(x: number, z: number, depth: number, step: number, n: number): WaterSample {
    const psi = this.#phases(step);
    const [x0, z0] = this.#locate(x, z, psi, n);
    const d = depth > 0 ? depth : 0;
    let height = this.level;
    let a = 0;
    let b = 0;
    let c = 0;
    let hx = 0;
    let hz = 0;
    let vx = 0;
    let vy = 0;
    let vz = 0;
    this.waves.forEach((w, i) => {
      const th = wrapPhase(w.k * (w.dx * x0 + w.dz * z0) - psi[i]!);
      const s = Math.sin(th);
      const co = Math.cos(th);
      height += w.amp * co;
      const g = w.q * w.k * w.amp * co;
      a += g * w.dx * w.dx;
      b += g * w.dx * w.dz;
      c += g * w.dz * w.dz;
      const ak = w.amp * w.k * s;
      hx += ak * w.dx;
      hz += ak * w.dz;
      const e = d > 0 ? Math.exp(-(w.k * d)) : 1;
      const ao = w.amp * w.omega * e;
      const h = w.q * ao * co;
      vx += h * w.dx;
      vy += ao * s;
      vz += h * w.dz;
    });
    // Pu = (1 - a, -hx, -b), Pv = (-b, -hz, 1 - c); normal = Pv x Pu.
    const ux = 1 - a;
    const uy = -hx;
    const uz = -b;
    const wx = -b;
    const wy = -hz;
    const wz = 1 - c;
    const nx = wy * uz - wz * uy;
    const ny = wz * ux - wx * uz;
    const nz = wx * uy - wy * ux;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    return { height, normal: [nx / len, ny / len, nz / len], velocity: [vx, vy, vz] };
  }

  sample(x: number, z: number, depth: number, step: number): WaterSample {
    return this.sampleWith(x, z, depth, step, ITERATIONS);
  }

  height(x: number, z: number, step: number): number {
    return this.sample(x, z, 0, step).height;
  }

  /** Least common multiple of the periods in steps (1 with no waves). */
  commonPeriod(): number {
    const gcd = (p: number, q: number): number => (q === 0 ? p : gcd(q, p % q));
    let l = 1;
    for (const w of this.waves) l = (l / gcd(l, w.period)) * w.period;
    return l;
  }
}
