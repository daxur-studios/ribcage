/**
 * The water surface in 32-bit arithmetic (plan 007, phase 7.10): what the page's vertex shader computes,
 * written so a test can run it in Node and compare it with the core's height.
 *
 * Value: a graphics card works in 32-bit floats, the core in 64-bit. `web/stage3d.ts` builds its water
 * shader from the same steps as `surfaceF32` below (three Newton steps to the undisplaced point, then the
 * sum of the waves), so this file is the shader's CPU copy: if it agrees with the core, the formula the
 * shader holds is right, and the only thing left to the card is its own sin/cos. Every operation is
 * rounded to 32 bits with `Math.fround`; the card may fuse or reorder, so agreement is "within 32-bit
 * rounding", not bit for bit.
 */

import { STEP_SECONDS } from './design.ts';
import { ITERATIONS, MAX_WAVES, type Water } from './water.ts';

const f = Math.fround;
const M = (a: number, b: number): number => f(a * b);
const A = (a: number, b: number): number => f(a + b);
const S = (a: number, b: number): number => f(a - b);
const D = (a: number, b: number): number => f(a / b);

/** Floats per wave in a packed sea: direction x, direction z, wavenumber, amplitude, steepness, phase. */
export const WAVE_FLOATS = 6;

/** The sea as the shader's uniforms hold it: the still level and `MAX_WAVES` slots (unused ones are zero-amplitude). */
export interface PackedSea {
  level: number;
  waves: Float32Array;
}

/**
 * Packs `water` for `step` (fractional steps give the smooth in-between picture; an integer step is exactly
 * the core's phase). Unused slots hold a wave of no height and no steepness, which adds nothing.
 *
 * `origin` is the render origin (`src/render-origin.ts`, plan 015 phase 15.6): the packed sea then describes
 * the surface in coordinates relative to it. A wave's phase at world `x` is `k·(d·x) - ωt`; with
 * `x = r + origin` that is `k·(d·r) - (ωt - k·(d·origin))`, so the origin's own phase `k·(d·origin)` is reduced
 * modulo 2π in 64 bits and taken off the packed phase, and the still level drops by the origin's height. At
 * the world origin both terms are zero and the packed sea is what it always was.
 */
export function packSea(water: Water, step: number, origin: readonly [number, number, number] = [0, 0, 0]): PackedSea {
  const waves = new Float32Array(MAX_WAVES * WAVE_FLOATS);
  for (let i = 0; i < MAX_WAVES; i++) {
    const w = water.waves[i];
    const o = i * WAVE_FLOATS;
    if (!w) {
      waves[o] = 1;
      waves[o + 2] = 1;
      continue;
    }
    waves[o] = w.dx;
    waves[o + 1] = w.dz;
    waves[o + 2] = w.k;
    waves[o + 3] = w.amp;
    waves[o + 4] = w.q;
    const shift = w.k * (w.dx * origin[0] + w.dz * origin[2]);
    waves[o + 5] = w.omega * ((step % w.period) * STEP_SECONDS) - (shift === 0 ? 0 : mod2Pi(shift));
  }
  return { level: f(water.level - origin[1]), waves };
}

const TAU = 2 * Math.PI;

/** `v` reduced to [0, 2π) in 64 bits. */
function mod2Pi(v: number): number {
  const r = v % TAU;
  return r < 0 ? r + TAU : r;
}

export interface SurfaceF32 {
  height: number;
  normal: [number, number, number];
}

/** Height and normal of the surface at `(x, z)`, in 32-bit arithmetic (`Water.sample` with depth 0). */
export function surfaceF32(sea: PackedSea, x: number, z: number): SurfaceF32 {
  const w = sea.waves;
  const xf = f(x);
  const zf = f(z);
  let x0 = xf;
  let z0 = zf;
  for (let it = 0; it < ITERATIONS; it++) {
    let px = x0;
    let pz = z0;
    let a = 0;
    let b = 0;
    let c = 0;
    for (let i = 0; i < MAX_WAVES; i++) {
      const o = i * WAVE_FLOATS;
      const dx = w[o]!;
      const dz = w[o + 1]!;
      const k = w[o + 2]!;
      const amp = w[o + 3]!;
      const q = w[o + 4]!;
      const th = S(M(k, A(M(dx, x0), M(dz, z0))), w[o + 5]!);
      const s = f(Math.sin(th));
      const co = f(Math.cos(th));
      const qa = M(q, amp);
      px = S(px, M(M(qa, dx), s));
      pz = S(pz, M(M(qa, dz), s));
      const g = M(M(M(q, k), amp), co);
      a = A(a, M(g, M(dx, dx)));
      b = A(b, M(g, M(dx, dz)));
      c = A(c, M(g, M(dz, dz)));
    }
    const rx = S(xf, px);
    const rz = S(zf, pz);
    const jxx = S(1, a);
    const jxz = -b;
    const jzz = S(1, c);
    const det = S(M(jxx, jzz), M(jxz, jxz));
    x0 = A(x0, D(S(M(jzz, rx), M(jxz, rz)), det));
    z0 = A(z0, D(S(M(jxx, rz), M(jxz, rx)), det));
  }
  let height = sea.level;
  let a = 0;
  let b = 0;
  let c = 0;
  let hx = 0;
  let hz = 0;
  for (let i = 0; i < MAX_WAVES; i++) {
    const o = i * WAVE_FLOATS;
    const dx = w[o]!;
    const dz = w[o + 1]!;
    const k = w[o + 2]!;
    const amp = w[o + 3]!;
    const q = w[o + 4]!;
    const th = S(M(k, A(M(dx, x0), M(dz, z0))), w[o + 5]!);
    const s = f(Math.sin(th));
    const co = f(Math.cos(th));
    height = A(height, M(amp, co));
    const g = M(M(M(q, k), amp), co);
    a = A(a, M(g, M(dx, dx)));
    b = A(b, M(g, M(dx, dz)));
    c = A(c, M(g, M(dz, dz)));
    const ak = M(M(amp, k), s);
    hx = A(hx, M(ak, dx));
    hz = A(hz, M(ak, dz));
  }
  const ux = S(1, a);
  const uy = -hx;
  const uz = -b;
  const wx = -b;
  const wy = -hz;
  const wz = S(1, c);
  const nx = S(M(wy, uz), M(wz, uy));
  const ny = S(M(wz, ux), M(wx, uz));
  const nz = S(M(wx, uy), M(wy, ux));
  const len = f(Math.sqrt(A(A(M(nx, nx), M(ny, ny)), M(nz, nz))));
  return { height, normal: [D(nx, len), D(ny, len), D(nz, len)] };
}
