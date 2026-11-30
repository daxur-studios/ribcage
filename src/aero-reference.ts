/**
 * Purpose: the reference model of a whole craft in the air (plan 006, phase 6.9): the core's strip
 * and station formulas, written again in plain floating point and summed over the undeformed
 * geometry as one rigid craft, giving lift, drag, pitching moment and the trim of a plane.
 * Value: the second opinion. The core's air is checked against it, and a game with its own
 * aerodynamics model can be compared with it through the same numbers. It shares no code with the
 * core, so an error in either one shows as a disagreement.
 *
 * Conventions (the craft flies towards +z, lift is +y, the right wing is +x):
 * - The air velocity the craft sees at angle of attack `α` and speed `V` is `V (0, sin α, −cos α)`:
 *   the craft is at rest and the air comes at it, from below the nose when `α` is positive.
 * - Lift is the force along `(0, cos α, sin α)`, drag the force along the air velocity's direction
 *   (the craft's wind-axis drag), side force the rest, along `x`.
 * - The pitching moment is about the centre of mass, positive nose up: `−τ_x`.
 *
 * This file may use the library's `Math.sin`, `Math.exp` and the like: only the core and the part
 * generators must avoid them, to stay bit-identical everywhere. Plates are not covered (a plane has
 * none), and a craft with one is refused.
 */

import { AERO_PLATE, AERO_STATION, AERO_STRIP, AIR_RHO0, AIR_SCALE_HEIGHT, AIR_SOUND_SPEED, aeroElementsFor, stripLiftSlope } from './parts/aero.ts';
import type { Part } from './parts/part.ts';

export type Vec = [number, number, number];

/** Gravity used for the weight in a trim, m/s². */
export const G = 9.81;

/** Control deflections in radians. */
export interface Controls {
  aileron: number;
  elevator: number;
  rudder: number;
  /** A flap strip's deflection (absent is zero); the plane's flight controls never move it. */
  flap?: number;
}

export const NO_CONTROLS: Controls = { aileron: 0, elevator: 0, rudder: 0 };

/** The force and the torque about the centre of mass, in newtons and newton-metres, on the craft's axes. */
export interface Wrench {
  force: Vec;
  torque: Vec;
}

/** A wrench resolved onto the wind axes. */
export interface Loads {
  lift: number;
  drag: number;
  side: number;
  /** Pitching moment about the centre of mass, positive nose up. */
  moment: number;
}

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: readonly number[], b: readonly number[]): Vec => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const sub = (a: readonly number[], b: readonly number[]): Vec => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const scale = (a: readonly number[], k: number): Vec => [a[0]! * k, a[1]! * k, a[2]! * k];
const add = (a: readonly number[], b: readonly number[]): Vec => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const unit = (a: readonly number[]): Vec => scale(a, 1 / Math.sqrt(dot(a, a)));

/** The air velocity a craft at rest sees at angle of attack `alpha` and speed `speed`. */
export function airVelocity(alpha: number, speed: number): Vec {
  return [0, speed * Math.sin(alpha), -speed * Math.cos(alpha)];
}

/** The craft's total mass and centre of mass. */
export function centreOfMass(craft: Part): { mass: number; centre: Vec } {
  let mass = 0;
  const c: Vec = [0, 0, 0];
  for (const n of craft.nodes) {
    mass += n.mass;
    c[0] += n.mass * n.x;
    c[1] += n.mass * n.y;
    c[2] += n.mass * n.z;
  }
  return { mass, centre: scale(c, 1 / mass) };
}

/** The inertia tensor about the centre of mass, row-major 3 × 3. */
export function inertiaTensor(craft: Part): number[] {
  const { centre } = centreOfMass(craft);
  const I = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const n of craft.nodes) {
    const x = n.x - centre[0];
    const y = n.y - centre[1];
    const z = n.z - centre[2];
    I[0]! += n.mass * (y * y + z * z);
    I[4]! += n.mass * (x * x + z * z);
    I[8]! += n.mass * (x * x + y * y);
    I[1]! -= n.mass * x * y;
    I[2]! -= n.mass * x * z;
    I[5]! -= n.mass * y * z;
  }
  I[3] = I[1]!;
  I[6] = I[2]!;
  I[7] = I[5]!;
  return I;
}

/** Solves the 3 × 3 system `I x = b`. */
export function solve3(I: readonly number[], b: readonly number[]): Vec {
  const [a, bb, c, d, e, f, g, h, i] = I as [number, number, number, number, number, number, number, number, number];
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
  const x = (b[0]! * (e * i - f * h) - bb * (b[1]! * i - f * b[2]!) + c * (b[1]! * h - e * b[2]!)) / det;
  const y = (a * (b[1]! * i - f * b[2]!) - b[0]! * (d * i - f * g) + c * (d * b[2]! - b[1]! * g)) / det;
  const z = (a * (e * b[2]! - b[1]! * h) - bb * (d * b[2]! - b[1]! * g) + b[0]! * (d * h - e * g)) / det;
  return [x, y, z];
}

/** The strip's lift and drag coefficients at effective angle `alpha` and Mach `mach`. */
function stripCoefficients(coef: readonly number[], alpha: number, mach: number): [number, number] {
  const aspect = coef[1]!;
  const slope = stripLiftSlope(aspect, mach);
  const start = (14 * Math.PI) / 180;
  const end = (24 * Math.PI) / 180;
  const t = Math.min(1, Math.max(0, (Math.abs(alpha) - start) / (end - start)));
  const w = t * t * (3 - 2 * t);
  const cl = (1 - w) * slope * alpha + w * 2 * Math.sin(alpha) * Math.cos(alpha);
  const cd = coef[2]! + ((1 - w) * cl * cl) / (Math.PI * 0.8 * aspect) + w * 2 * Math.sin(alpha) ** 2;
  return [cl, cd];
}

/** The force of one strip on the undeformed craft. */
function stripForce(coef: readonly number[], chordRaw: Vec, spanRaw: Vec, u: Vec, rho: number, deflection: number): Vec {
  const span = unit(spanRaw);
  const chord = unit(sub(chordRaw, scale(span, dot(chordRaw, span))));
  const normal = cross(chord, span);
  const us = dot(u, span);
  const up = sub(u, scale(span, us));
  const up2 = dot(up, up);
  let f: Vec = [0, 0, 0];
  if (up2 > 0) {
    const upl = Math.sqrt(up2);
    const alpha = Math.atan2(dot(up, normal), -dot(up, chord)) + coef[3]! * deflection;
    const mach = Math.sqrt(dot(u, u)) / AIR_SOUND_SPEED;
    const [cl, cd] = stripCoefficients(coef, alpha, Math.min(mach, 0.7));
    const qp = 0.5 * rho * up2;
    f = add(scale(cross(span, up), (qp * coef[0]! * cl) / upl), scale(up, (qp * coef[0]! * cd) / upl));
  }
  if (us !== 0 && coef[4]! > 0) {
    f = add(f, scale(span, Math.sign(us) * 0.5 * rho * us * us * coef[0]! * coef[4]!));
  }
  return f;
}

/** The force of one body station (axial drag, slender-body and crossflow normal force); the base pressure acts. */
function stationForce(coef: readonly number[], axis: Vec, u: Vec, rho: number): Vec {
  const [aFront, cAxial, aBase, aPlan, cBase] = coef as [number, number, number, number, number];
  const speed2 = dot(u, u);
  if (!(speed2 > 0)) return [0, 0, 0];
  const ua = dot(u, axis);
  const perp = sub(u, scale(axis, ua));
  const q = 0.5 * rho * speed2;
  const qa = 0.5 * rho * ua * ua;
  const base = cBase > 0 ? aBase * cBase : 0;
  let f = scale(axis, Math.sign(ua) * qa * (aFront * cAxial + base));
  const pl = Math.sqrt(dot(perp, perp));
  if (pl > 0) {
    const alpha = Math.atan2(pl, -ua);
    const s = Math.sin(alpha);
    const cn = aBase * Math.sin(2 * alpha) * Math.cos(0.5 * alpha) + 0.7 * 1.2 * aPlan * s * s;
    f = add(f, scale(perp, (q * cn) / pl));
  }
  return f;
}

/**
 * The force and torque, on the craft's undeformed geometry as one rigid body at rest in air that
 * moves at `u`, of every aero element in the order `aeroElementsFor` lists them. Each element's force
 * acts at its weighted centroid, where the core spreads it over the element's nodes by weight.
 */
export function referenceWrench(craft: Part, u: Vec, controls: Controls = NO_CONTROLS): Wrench {
  const { centre } = centreOfMass(craft);
  const force: Vec = [0, 0, 0];
  const torque: Vec = [0, 0, 0];
  const pos = (i: number): Vec => [craft.nodes[i]!.x, craft.nodes[i]!.y, craft.nodes[i]!.z];
  for (const e of aeroElementsFor(craft)) {
    const kind = e.kind ?? AERO_STATION;
    if (kind === AERO_PLATE) throw new Error('the reference model does not cover plates');
    let wsum = 0;
    const at: Vec = [0, 0, 0];
    for (const n of e.nodes) {
      wsum += n.weight;
      const p = pos(n.node);
      at[0] += n.weight * p[0];
      at[1] += n.weight * p[1];
      at[2] += n.weight * p[2];
    }
    const p = scale(at, 1 / wsum);
    const rho = AIR_RHO0 * Math.exp(-p[1] / AIR_SCALE_HEIGHT);
    let f: Vec;
    if (kind === AERO_STRIP) {
      const [t, l, r, o] = e.frame as [number, number, number, number];
      const deflection = e.control === undefined ? 0 : (controls[e.control] ?? 0);
      f = stripForce(e.coef, sub(pos(l), pos(t)), sub(pos(o), pos(r)), u, rho, deflection);
    } else {
      let d = sub(pos(e.frame[1]!), pos(e.frame[0]!));
      if (e.frame.length === 4) d = add(d, sub(pos(e.frame[3]!), pos(e.frame[2]!)));
      f = stationForce(e.coef, unit(d), u, rho);
    }
    const tq = cross(sub(p, centre), f);
    for (let k = 0; k < 3; k++) {
      force[k]! += f[k]!;
      torque[k]! += tq[k]!;
    }
  }
  return { force, torque };
}

/** Resolves a wrench measured at angle of attack `alpha` onto the wind axes. */
export function loadsOf(w: Wrench, alpha: number): Loads {
  const lift: Vec = [0, Math.cos(alpha), Math.sin(alpha)];
  const along: Vec = [0, Math.sin(alpha), -Math.cos(alpha)];
  return { lift: dot(w.force, lift), drag: dot(w.force, along), side: w.force[0], moment: -w.torque[0] };
}

/** The loads of the reference model at `alpha` and `speed`. */
export function referenceLoads(craft: Part, alpha: number, speed: number, controls: Controls = NO_CONTROLS): Loads {
  return loadsOf(referenceWrench(craft, airVelocity(alpha, speed), controls), alpha);
}

/** Anything that gives loads at an angle of attack and an elevator deflection (the reference, or the core). */
export type LoadSource = (alpha: number, elevator: number) => Loads;

/** The pitching-moment slope `dM/dα` per radian at `alpha`, by a central difference. */
export function momentSlope(source: LoadSource, alpha: number, elevator = 0, step = 0.002): number {
  return (source(alpha + step, elevator).moment - source(alpha - step, elevator).moment) / (2 * step);
}

/**
 * The trimmed angle of attack and elevator deflection (radians) at which lift equals `weight` newtons
 * and the pitching moment is zero, by Newton's method on a finite-difference Jacobian.
 */
export function trim(source: LoadSource, weight: number, start: [number, number] = [0.05, 0]): { alpha: number; elevator: number } {
  let alpha = start[0];
  let elevator = start[1];
  const h = 1e-4;
  for (let iteration = 0; iteration < 40; iteration++) {
    const at = source(alpha, elevator);
    const r0 = at.lift - weight;
    const r1 = at.moment;
    if (Math.abs(r0) < 1e-6 * weight && Math.abs(r1) < 1e-6 * weight) break;
    const a = source(alpha + h, elevator);
    const e = source(alpha, elevator + h);
    const j00 = (a.lift - at.lift) / h;
    const j01 = (e.lift - at.lift) / h;
    const j10 = (a.moment - at.moment) / h;
    const j11 = (e.moment - at.moment) / h;
    const det = j00 * j11 - j01 * j10;
    alpha -= (j11 * r0 - j01 * r1) / det;
    elevator -= (-j10 * r0 + j00 * r1) / det;
  }
  return { alpha, elevator };
}
