/**
 * Plan 013, phase 13.0: the wing runs. Measurement only. See `stability-support.ts` for the scenes.
 *
 * A pinned wing is plucked with a force pattern that has no net force and no net moment (+F at
 * the tip, -2F mid-span, +F at the root), for three steps. The system is linear to rounding, so
 * the pluck response is the plucked run minus the unplucked twin (which still carries the
 * gravity release), and the pulse is scaled by a probe run so the response peaks at 2 cm (capped in force).
 */
import { CommandBatch } from '../src/commands.ts';
import type { Core } from '../src/core.ts';
import { DT, internalKinetic, kinetic, slope, wingScene, type WingOptions, type WingScene } from './stability-support.ts';

export function median(v: readonly number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s.length === 0 ? NaN : s.length % 2 ? s[(s.length - 1) / 2]! : 0.5 * (s[s.length / 2 - 1]! + s[s.length / 2]!);
}

/** Solves the 3 by 3 system `G x = b` by Cramer's rule. */
function solve3(G: [number[], number[], number[]], b: number[]): number[] {
  const det = (m: number[][]): number => m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) - m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) + m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
  const d = det(G);
  return [0, 1, 2].map((c) => det(G.map((row, r) => row.map((v, k) => (k === c ? b[r]! : v)))) / d);
}

/** Force shares along +y over every wing node, growing as the square of the span fraction, then projected to no net force and no net moment. */
export function pluckPattern(w: WingScene, p0: Float64Array): { node: number; share: number }[] {
  const own = w.wingNodes;
  const d = own.map((i) => Math.hypot(p0[3 * i]!, p0[3 * i + 2]!));
  const lo = Math.min(...d);
  const hi = Math.max(...d);
  const frac = (i: number): number => (d[own.indexOf(i)]! - lo) / (hi - lo);
  // A load spread over every wing node, growing with the square of the span fraction (so no node is overloaded).
  const out: { node: number; share: number }[] = own.map((n) => ({ node: n, share: frac(n) * frac(n) }));
  // Project out the net force and the two moments a +y force can have (rows 1, x, z), so a free wing is given no spin.
  const rows = out.map(({ node }) => [1, p0[3 * node]!, p0[3 * node + 2]!]);
  const A = [0, 1, 2].map((r) => out.map((_, i) => rows[i]![r]!));
  const G = [0, 1, 2].map((r) => [0, 1, 2].map((c) => A[r]!.reduce((s, v, i) => s + v * A[c]![i]!, 0)));
  const b = [0, 1, 2].map((r) => A[r]!.reduce((s, v, i) => s + v * out[i]!.share, 0));
  const lam = solve3(G as [number[], number[], number[]], b);
  for (let i = 0; i < out.length; i++) out[i]!.share -= lam[0]! * A[0]![i]! + lam[1]! * A[1]![i]! + lam[2]! * A[2]![i]!;
  return out;
}

/** The pluck is a half-sine force pulse this long (4 steps, short against the first mode); the wing is "released" when it ends, and times below count from there. */
export const PULSE_STEPS = 4;

export interface WingRun {
  /** Tip height per step (pinned), or tip height minus the centre of mass (free). */
  y: Float64Array;
  /** Spin (rad/s) of the free wing's rigid motion at the end: a sanity number. */
  spin: number;
  /** Internal kinetic energy per step (free runs) or plain kinetic energy (pinned). */
  k: Float64Array;
}

/** Steps a wing `steps` steps; `pluck` newtons (the +F group's total) are held for 3 steps from step 0, 0 for none. */
export function wingRun(core: Core, o: WingOptions, pinned: boolean, steps: number, pluck = 0): WingRun {
  const w = wingScene(core, o, pinned);
  try {
    const p0 = w.world.positions();
    const pat = pluck === 0 ? [] : pluckPattern(w, p0);
    const y = new Float64Array(steps);
    const k = new Float64Array(steps);
    let prev = p0;
    let spin = 0;
    const m = w.mass.map((v) => (Number.isFinite(v) ? v : 0));
    const mt = m.reduce((s, v) => s + v, 0);
    for (let s = 0; s < steps; s++) {
      if (s < PULSE_STEPS && pat.length > 0) {
        const shape = Math.sin((Math.PI * (s + 0.5)) / PULSE_STEPS);
        const b = new CommandBatch();
        for (const { node, share } of pat) b.addForce(node, 0, pluck * share * shape, 0);
        w.world.apply(b);
      }
      w.world.step();
      const p = w.world.positions();
      if (pinned) {
        y[s] = p[3 * w.tip + 1]!;
        k[s] = kinetic(prev, p, w.mass);
      } else {
        let cy = 0;
        for (let i = 0; i < m.length; i++) cy += (m[i]! * p[3 * i + 1]!) / mt;
        y[s] = p[3 * w.tip + 1]! - cy;
        const ik = internalKinetic(prev, p, m);
        k[s] = ik.k;
        spin = ik.spin;
      }
      prev = p;
    }
    return { y, spin, k };
  } finally {
    w.world.free();
  }
}

/** Half peak-to-peak of `v` in the window of `windowSteps` ending at step `end` (exclusive). */
export function halfPtp(v: ArrayLike<number>, end: number, windowSteps = 60): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = Math.max(0, end - windowSteps); i < end; i++) {
    lo = Math.min(lo, v[i]!);
    hi = Math.max(hi, v[i]!);
  }
  return 0.5 * (hi - lo);
}

export interface Ring {
  /** Pluck response r(t): plucked run minus the unplucked twin, per step. */
  r: Float64Array;
  /** Half peak-to-peak in the 1 s windows ending at 1 s, 3 s and 6 s. */
  a1: number;
  a3: number;
  a6: number;
  /** First-mode frequency from zero crossings (Hz), and zero crossings in the first 2 s. */
  freq: number;
  crossings2s: number;
  /** Envelope decay rate (1/s, positive when decaying) and the damping ratio it implies, decay / omega_m. */
  decay: number;
  zetaM: number;
  /** Peak |r| in the first 2 s. */
  peak: number;
}

export function ringOf(plucked: Float64Array, ref: Float64Array): Ring {
  const n = plucked.length;
  const r = new Float64Array(n);
  for (let i = 0; i < n; i++) r[i] = plucked[i]! - ref[i]!;
  let peak = 0;
  for (let i = PULSE_STEPS; i < PULSE_STEPS + 120 && i < n; i++) peak = Math.max(peak, Math.abs(r[i]!));
  const floor = Math.max(1e-7, peak * 1e-4);
  const cross: number[] = [];
  let last = 0;
  for (let i = PULSE_STEPS; i < n; i++) {
    if (Math.abs(r[i]!) < floor) continue;
    const sgn = Math.sign(r[i]!);
    if (last !== 0 && sgn !== last) cross.push(i);
    last = sgn;
  }
  const crossings2s = cross.filter((i) => i <= PULSE_STEPS + 120).length;
  const useful = cross.filter((i) => i <= PULSE_STEPS + 1200);
  const freq = useful.length >= 2 ? (useful.length - 1) / 2 / ((useful[useful.length - 1]! - useful[0]!) * DT) : NaN;
  const ex: { t: number; v: number }[] = [];
  for (let i = PULSE_STEPS; i < n - 1; i++) {
    const v = Math.abs(r[i]!);
    if (v > Math.abs(r[i - 1]!) && v >= Math.abs(r[i + 1]!) && v > floor) ex.push({ t: (i - PULSE_STEPS) * DT, v });
  }
  const fit = ex.filter((e) => e.t > 2 / (freq || 1) && e.v > 1e-5 && e.v < 0.5 * peak);
  const sigma = fit.length >= 4 ? slope(fit.map((e) => e.t), fit.map((e) => Math.log(e.v))) : NaN;
  return { r, a1: halfPtp(r, PULSE_STEPS + 60), a3: halfPtp(r, PULSE_STEPS + 180), a6: halfPtp(r, PULSE_STEPS + 360), freq, crossings2s, decay: -sigma, zetaM: -sigma / (2 * Math.PI * freq), peak };
}

/** Largest pulse force used; above this the stiff aluminium wings yield and the response stops being linear. */
export const MAX_PLUCK_N = 30000;

/** The pulse force that makes the response peak at `amp` metres: the gain from a small probe (linear), capped at MAX_PLUCK_N. */
function calibrate(core: Core, o: WingOptions, ref: Float64Array, steps: number, amp: number): number {
  const n = Math.min(steps, 300);
  const probe = 2000;
  const gain = ringOf(wingRun(core, o, true, n, probe).y, ref.subarray(0, n)).peak / probe;
  return Math.min(MAX_PLUCK_N, amp / gain);
}

/** Pluck a pinned wing to a response peaking at `amp` metres (a probe pulse sets the scale). */
export function pluckedRing(core: Core, o: WingOptions, steps: number, amp = 0.02): { ring: Ring; force: number } {
  const ref = wingRun(core, o, true, steps).y;
  const force = calibrate(core, o, ref, steps, amp);
  return { ring: ringOf(wingRun(core, o, true, steps, force).y, ref), force };
}

export interface WingRow {
  wing: string;
  material: string;
  zeta: number;
  /** Tip movement (max |y - final|) in the gravity release, cm, over 8 to 25 s and 25 to 50 s (the owner's report: 3.6 cm at zeta 0.05, 8 to 25 s). */
  moving8to25: number;
  moving25to50: number;
  /** The pluck response (2 cm peak, or less where the force cap binds): half peak-to-peak (cm) in the 1 s windows ending 1, 3, 6 s; zero crossings in 2 s; first-mode Hz. */
  a1: number;
  a3: number;
  a6: number;
  crossings2s: number;
  freq: number;
  /** Measured first-mode damping ratio, and the working explanation's zeta * omega_m / omega_b (spars' median, then all beams'). */
  zetaM: number;
  predicted: number;
  predictedAll: number;
  omegaB: number;
}

export function wingRow(core: Core, wing: string, o: WingOptions, steps = 6000): WingRow {
  const ref = wingRun(core, o, true, steps).y;
  const fin = ref[steps - 1]!;
  const dev = (a: number, b: number): number => {
    let m = 0;
    for (let i = a; i < Math.min(b, steps); i++) m = Math.max(m, Math.abs(ref[i]! - fin));
    return m;
  };
  const force = calibrate(core, o, ref, steps, 0.02);
  const ring = ringOf(wingRun(core, o, true, steps, force).y, ref);
  const scene = wingScene(core, o, true);
  const beams = scene.beams;
  scene.world.free();
  const maxArea = Math.max(...beams.map((b) => b.area));
  const omegaB = median(beams.filter((b) => b.area === maxArea).map((b) => b.omega));
  const omegaAll = median(beams.map((b) => b.omega));
  const w = 2 * Math.PI * ring.freq;
  const zeta = o.zeta ?? 0.05;
  return {
    wing,
    material: o.material,
    zeta,
    moving8to25: dev(480, 1500) * 100,
    moving25to50: dev(1500, 3000) * 100,
    a1: ring.a1 * 100,
    a3: ring.a3 * 100,
    a6: ring.a6 * 100,
    crossings2s: ring.crossings2s,
    freq: ring.freq,
    zetaM: ring.zetaM,
    predicted: (zeta * w) / omegaB,
    predictedAll: (zeta * w) / omegaAll,
    omegaB,
  };
}
