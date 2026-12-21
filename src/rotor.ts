/**
 * Purpose: plan 039, phases 39.6 to 39.8: one rotor part for helicopters and propeller planes. Lift
 * stays a cheap actuator disc (a core thruster), and the rotor gains what a crash needs: a spin speed
 * with inertia, a check of the blade circle against the ground and nearby nodes, the release of the
 * rotor's spin into a blow at the hub and flying blade pieces, and the air it blows onto things.
 * Value: a consuming game gets rotors that spool, coast, shatter and blow characters over, from one
 * host part over the existing core commands. Its own blade-element lift can replace `deliver`'s
 * momentum-theory thrust and keep the spin, strike and wash.
 *
 * Model **[decision, ER 039]**:
 * - Spin: `I dω/dt = Q_motor − Q_induced − Q_profile`. `I` is the blades' `n m R²/3`. The motor
 *   governs the speed to a tip speed with a capped torque while the drive is joined. Induced torque is
 *   `T v_i / (FM ω)` with `v_i = sqrt(T / 2ρA)`; profile torque grows with `ρ ω²`.
 * - Thrust available is `T_max (ρ/ρ₀)(ω/ω₀)²`, so a slowed rotor lifts less and vacuum gives none.
 * - The airframe feels the motor's torque, not the air's: a dead engine stops twisting the cabin.
 * - Strike: the blade circle against the ground (a lowest rim point and twelve samples) and against
 *   every node outside the rotor's own head, inside a thin slab round the disc. A ground strike or a
 *   heavy node shatters the blades: a share of the spin's angular momentum reaches the hub as a blow
 *   along the blade's backward path, and the rest leaves with blade pieces, new live beams thrown
 *   along the blade's path. A light node is thrown along the blade's path and slows the rotor.
 * - Wash: a column of air down through the disc that narrows to 0.7 R and slows with distance, and
 *   an outward flow along the ground once the column reaches it. Each receiver node has an area; the
 *   force is `½ ρ |u| u A` on the air's speed relative to the node; the total is capped at the thrust.
 *
 * Host maths: `+ - * /`, `sqrt` and a short polynomial sine and cosine, so commands are the same
 * bytes everywhere.
 */

import { CommandBatch } from './commands.ts';
import { dampingFor, member } from './parts/material.ts';
import type { Stream } from './wash.ts';

export type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.sqrt(dot(a, a));
const at = (p: Float64Array, i: number): V3 => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];

/** Sea-level air density, kg/m³. */
export const RHO0 = 1.225;
const TAU = 2 * Math.PI;

/** Sine and cosine from a reduced angle and a Taylor polynomial: the same bytes everywhere. */
export function sinCos(a: number): [number, number] {
  let x = a - TAU * Math.floor(a / TAU + 0.5); // −π..π
  let sign = 1;
  if (x > Math.PI / 2) {
    x = Math.PI - x;
    sign = -1;
  } else if (x < -Math.PI / 2) {
    x = -Math.PI - x;
    sign = -1;
  }
  const x2 = x * x;
  const s = x * (1 - (x2 / 6) * (1 - (x2 / 20) * (1 - (x2 / 42) * (1 - (x2 / 72) * (1 - x2 / 110)))));
  const c = 1 - (x2 / 2) * (1 - (x2 / 12) * (1 - (x2 / 30) * (1 - (x2 / 56) * (1 - (x2 / 90) * (1 - x2 / 132)))));
  return [s, sign * c];
}

/** What a rotor is: size, blades and limits. */
export interface RotorDesign {
  radius: number;
  blades: number;
  /** Each blade's mass, kg. Part of the hub node's mass, which loses it when the blades go. */
  bladeMass: number;
  maxThrust: number;
  /** +1 turns anticlockwise seen from the thrust side, −1 clockwise, 0 a rotor whose torque is ignored. */
  sense: 1 | -1 | 0;
  /** Governed tip speed, m/s **[assumption]**: 200 for helicopters, about 250 for propellers. */
  tipSpeed?: number;
  /** Figure of merit **[assumption]**: 0.7. */
  figureOfMerit?: number;
  /** How far the wash column reaches, in radii **[assumption]**: 6 for rotors, 15 for propellers. */
  wakeRadii?: number;
}

/** Governor gain, 1/s: the motor closes the speed error with a 0.5 s time constant **[assumption]**. */
const GOVERNOR = 2;
/** Profile torque at governed speed as a share of the induced torque at 60% thrust **[assumption]**. */
const PROFILE_SHARE = 0.3;
/** Motor torque limit as a multiple of the torque at full thrust **[assumption]**. */
const MOTOR_MARGIN = 1.3;

/** A rotor's spin: speed, blade angle, and the torque and thrust of the last step. */
export class SpinningRotor {
  readonly d: Required<RotorDesign>;
  readonly area: number;
  readonly omega0: number;
  readonly inertia: number;
  readonly profile0: number;
  readonly motorMax: number;
  omega: number;
  /** Angle of blade 0 round the axis, radians, for drawing and for where the pieces start. */
  angle = 0;
  /** Whether the engine still drives it (the host clears this when the drive is cut or lost). */
  powered = true;
  /** Whether the blades are still on. A shattered rotor gives no lift, wash or torque. */
  intact = true;
  /** Last step: delivered thrust (N) and the motor's torque on the airframe (N·m, positive along the axis). */
  thrust = 0;
  motorTorque = 0;
  /** Air speed through the disc from the craft's own motion on the last step, m/s along the thrust. */
  inflow = 0;

  constructor(design: RotorDesign, spunUp = true) {
    this.d = { tipSpeed: 200, figureOfMerit: 0.7, wakeRadii: 6, ...design };
    const { radius: R, blades, bladeMass } = this.d;
    this.area = Math.PI * R * R;
    this.omega0 = this.d.tipSpeed / R;
    this.inertia = (blades * bladeMass * R * R) / 3;
    this.profile0 = PROFILE_SHARE * this.induced(0.6 * this.d.maxThrust, RHO0, this.omega0);
    this.motorMax = MOTOR_MARGIN * (this.induced(this.d.maxThrust, RHO0, this.omega0) + this.profile0);
    this.omega = spunUp ? this.omega0 : 0;
  }

  /** Speed the disc adds to the air at thrust `t` when it already flies into it at `inflow`, m/s (momentum theory). */
  added(t: number, rho: number, inflow = 0): number {
    const hover = Math.sqrt(t / (2 * rho * this.area));
    return inflow > 0 ? Math.sqrt((inflow * inflow) / 4 + hover * hover) - inflow / 2 : hover;
  }

  /** Torque that thrust `t` costs at density `rho` and spin `omega`: its power is `t` times the air speed through the disc. */
  induced(t: number, rho: number, omega: number, inflow = 0): number {
    if (!(t > 0) || !(rho > 0)) return 0;
    return (t * (Math.max(0, inflow) + this.added(t, rho, inflow))) / (this.d.figureOfMerit * Math.max(omega, 0.05 * this.omega0));
  }

  /** Most thrust the rotor can give now. */
  available(rho: number): number {
    if (!this.intact || !(rho > 0)) return 0;
    const s = this.omega / this.omega0;
    return this.d.maxThrust * (rho / RHO0) * s * s;
  }

  /** Kinetic energy of the spin, J. */
  get energy(): number {
    return 0.5 * this.inertia * this.omega * this.omega;
  }

  /**
   * Advances the spin one step for a wanted thrust; returns the thrust delivered, N. A propeller
   * passes its forward air speed as `inflow`: the same thrust then costs more power, so a capped
   * motor slows and the thrust falls with speed.
   */
  deliver(want: number, rho: number, dt: number, inflow = 0): number {
    this.inflow = inflow > 0 ? inflow : 0;
    if (!this.intact) {
      this.thrust = this.motorTorque = 0;
      return 0;
    }
    const t = Math.max(0, Math.min(want, this.available(rho)));
    const qi = this.induced(t, rho, this.omega, this.inflow);
    const s = this.omega / this.omega0;
    const qp = this.profile0 * (rho / RHO0) * s * s;
    const qm = this.powered ? Math.max(0, Math.min(this.motorMax, qi + qp + this.inertia * (this.omega0 - this.omega) * GOVERNOR)) : 0;
    this.omega = Math.max(0, this.omega + ((qm - qi - qp) / this.inertia) * dt);
    const turn = this.omega * dt * (this.d.sense === -1 ? -1 : 1);
    this.angle = this.angle + turn - TAU * Math.floor((this.angle + turn) / TAU);
    this.thrust = t;
    this.motorTorque = this.d.sense * qm;
    return t;
  }
}

/** Where a rotor is this step. */
export interface RotorFrame {
  hub: V3;
  /** Unit thrust direction (the mast's). */
  axis: V3;
  /** Hub velocity, m/s. */
  vel: V3;
}

/** Two unit vectors in the disc's plane, `x` and `y` with `x × y = axis`. */
export function discBasis(axis: V3): [V3, V3] {
  const ref: V3 = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let x = sub(ref, mul(axis, dot(ref, axis)));
  x = mul(x, 1 / len(x));
  return [x, cross(axis, x)];
}

/** One thing the blades hit. */
export interface Hit {
  kind: 'ground' | 'node';
  point: V3;
  /** Distance from the hub in the disc, m. */
  r: number;
  node: number;
}

/** Thickness of the blade slab, m, each side of the disc **[assumption]**; the disc's travel in a step adds to it. */
const SLAB = 0.12;
/** Inside this share of the radius a node is at the hub, not under a blade. */
const ROOT = 0.2;

/**
 * Finds what the blade circle touches: the ground (a lowest rim point and twelve rim samples) and
 * the nodes of `nodes` (a list of node numbers) that sit in the slab round the disc. `ground` gives
 * the ground height under a point. With `vel` (node velocities) the slab
 * covers the way the disc moves past each node in the coming step, so a fast propeller cannot step
 * over what stands in its path.
 */
export function findHits(f: RotorFrame, radius: number, pos: Float64Array, radii: ArrayLike<number>, nodes: Iterable<number>, ground: (x: number, z: number) => number, vel?: Float64Array): Hit[] {
  const hits: Hit[] = [];
  const [bx, by] = discBasis(f.axis);
  const rim: V3[] = [];
  const down: V3 = [0, -1, 0];
  const proj = sub(down, mul(f.axis, dot(down, f.axis)));
  const pl = len(proj);
  if (pl > 1e-6) rim.push(add(f.hub, mul(proj, radius / pl)));
  for (let k = 0; k < 12; k++) {
    const [s, c] = sinCos((TAU * k) / 12);
    rim.push(add(f.hub, add(mul(bx, radius * c), mul(by, radius * s))));
  }
  let worst: V3 | null = null;
  let depth = 0;
  for (const p of rim) {
    const d = ground(p[0], p[2]) + 0.05 - p[1];
    if (d > depth) {
      depth = d;
      worst = p;
    }
  }
  if (worst) hits.push({ kind: 'ground', point: worst, r: radius, node: -1 });
  // Nodes farther than this cannot meet the disc in a step, whatever they do short of 120 m/s closing.
  const reach = radius + (vel ? 2 : 0.5);
  for (const n of nodes) {
    const p = at(pos, n);
    const d = sub(p, f.hub);
    if (Math.abs(d[0]) > reach || Math.abs(d[1]) > reach || Math.abs(d[2]) > reach) continue;
    const a = dot(d, f.axis);
    const rn = radii[n] ?? 0;
    const travel = vel ? dot(sub(f.vel, at(vel, n)), f.axis) / 60 : 0;
    if (a > SLAB + rn + Math.max(0, travel) || a < -SLAB - rn + Math.min(0, travel)) continue;
    const r = len(sub(d, mul(f.axis, a)));
    if (r > radius + rn || r < ROOT * radius) continue;
    hits.push({ kind: 'node', point: p, r, node: n });
  }
  return hits;
}

/** A blade piece thrown off a shattered rotor: its nodes and beams in the world. */
export interface BladePiece {
  nodes: number[];
  beams: number[];
}

/** Share of the spin's angular momentum that reaches the hub in a shattering strike **[assumption]**. */
export const HUB_SHARE = 0.5;
/**
 * Share of the spin's angular momentum the airframe takes as a twist when the blades stop, spread
 * over `KICK_SECONDS` while they chop **[assumption]**.
 */
export const KICK_SHARE = 0.5;
export const KICK_SECONDS = 0.1;
/** Share of the blade speed the pieces keep as they fly off **[assumption]**: they lose most of it in the strike. */
export const FLING = 0.15;
/** Largest speed a light hit gives a node, m/s **[assumption]**: past this a limb would be cut. */
export const LIGHT_HIT_SPEED = 35;

/**
 * Largest speed a shattering strike gives the bared hub, m/s **[assumption]**: past this the blades'
 * roots break first, so a torn-off head tumbles away instead of being shot off.
 */
export const HUB_BLOW_SPEED = 30;

/** What a strike did, for the host to log and show. */
export interface StrikeResult {
  shattered: boolean;
  point: V3;
  /** Angular momentum the rotor lost, N·m·s. */
  lost: number;
  /** Blow given to the hub, N·s. */
  hubBlow: number;
  /** Twist the airframe takes along the rotor's axis, N·m·s (signed, along `axis`); zero for a light hit. */
  kick: number;
  pieces: BladePiece[];
}

/** What the strike needs from the world. */
export interface StrikeWorld {
  pos: Float64Array;
  /** Node velocities, m/s (the host's difference of positions). */
  vel: Float64Array;
  mass: ArrayLike<number>;
  /** Next free node and beam numbers; the strike advances them as it adds pieces. */
  nextNode: number;
  nextBeam: number;
  ground: (x: number, z: number) => number;
  dt: number;
}

/** Hub node mass less the blades: the hub keeps its own mass when they go. */
function hubMassLeft(hubMass: number, design: Required<RotorDesign>): number {
  return Math.max(0.25 * hubMass, hubMass - design.blades * design.bladeMass);
}

/**
 * Applies the strongest of `hits` to the world through `batch`: a shattering strike (ground, or a node
 * heavier than a blade can throw) or a light hit. `hubNode` is the rotor head's node.
 */
export function strike(rotor: SpinningRotor, f: RotorFrame, hits: readonly Hit[], hubNode: number, w: StrikeWorld, batch: CommandBatch): StrikeResult | null {
  if (!rotor.intact || hits.length === 0 || rotor.omega < 0.1 * rotor.omega0) return null;
  const d = rotor.d;
  const sense = d.sense === -1 ? -1 : 1;
  const L = rotor.inertia * rotor.omega;
  /** Blade path direction at a point: `sense axis × radial`. */
  const pathAt = (p: V3): [V3, V3, number] => {
    const off = sub(p, f.hub);
    const radial = sub(off, mul(f.axis, dot(off, f.axis)));
    const r = Math.max(1e-3, len(radial));
    return [mul(cross(f.axis, radial), sense / r), mul(radial, 1 / r), r];
  };
  // One blade can throw a node up to its own momentum at the hit radius; heavier stops it.
  const bladeLimit = d.bladeMass * rotor.omega * d.radius;
  let pick: Hit = hits[0]!;
  let need = Infinity;
  for (const h of hits) {
    if (h.kind === 'ground') {
      pick = h;
      need = Infinity;
      break;
    }
    const [t] = pathAt(h.point);
    const v = at(w.vel, h.node);
    const rel = rotor.omega * h.r - dot(v, t);
    const n = w.mass[h.node]! * Math.max(0, rel);
    if (need === Infinity || n > need) {
      need = n;
      pick = h;
    }
  }
  const [t, , r] = pathAt(pick.point);
  const forceOf = (j: number) => j / w.dt;
  if (pick.kind === 'node' && need <= bladeLimit) {
    // Light hit: throw the node along the blade's path, the hub takes the reaction.
    const m = w.mass[pick.node]!;
    const v = at(w.vel, pick.node);
    const gain = Math.min(LIGHT_HIT_SPEED, Math.max(0, rotor.omega * r - dot(v, t)));
    const j = m * gain;
    if (j <= 0) return null;
    const F = mul(t, forceOf(j));
    batch.addForce(pick.node, F[0], F[1], F[2]);
    batch.addForce(hubNode, -F[0], -F[1], -F[2]);
    const lost = j * r;
    rotor.omega = Math.max(0, rotor.omega - lost / rotor.inertia);
    return { shattered: false, point: pick.point, lost, hubBlow: j, kick: 0, pieces: [] };
  }
  // Shatter: the hub takes a blow along the blade's backward path at the strike; a heavy node takes
  // the same blow forwards. The rest of the spin leaves with the pieces.
  const hubLeft = hubMassLeft(w.mass[hubNode]!, d);
  const blow = Math.min((HUB_SHARE * L) / r, hubLeft * HUB_BLOW_SPEED);
  const F = mul(t, forceOf(blow));
  batch.addForce(hubNode, -F[0], -F[1], -F[2]);
  if (pick.kind === 'node') batch.addForce(pick.node, F[0], F[1], F[2]);
  batch.setInvMass(hubNode, 1 / hubLeft);
  const pieces = shed(rotor, f, w, batch);
  rotor.intact = false;
  rotor.omega = 0;
  rotor.thrust = rotor.motorTorque = 0;
  return { shattered: true, point: pick.point, lost: L, hubBlow: blow, kick: KICK_SHARE * L * sense, pieces };
}

/** Blade piece numbers: radii along a blade where the nodes sit, as shares of R. */
const PIECE_STATIONS = [0.22, 0.6, 1];
/** Blade piece node radius, m. */
const PIECE_RADIUS = 0.06;

/**
 * Adds the blades as flying pieces: each blade becomes two short carbon beams over three nodes,
 * placed along the blade's current angle, with the hub's velocity plus a share of the blade's.
 */
function shed(rotor: SpinningRotor, f: RotorFrame, w: StrikeWorld, batch: CommandBatch): BladePiece[] {
  const d = rotor.d;
  const sense = d.sense === -1 ? -1 : 1;
  const [bx, by] = discBasis(f.axis);
  const pieces: BladePiece[] = [];
  const nodeMass = d.bladeMass / PIECE_STATIONS.length;
  const area = 0.0004;
  const m = member('carbon', area);
  for (let b = 0; b < d.blades; b++) {
    const [s, c] = sinCos(rotor.angle + (TAU * b) / d.blades);
    const radial = add(mul(bx, c), mul(by, s));
    const path = mul(cross(f.axis, radial), sense);
    const nodes: number[] = [];
    const beams: number[] = [];
    let prev: V3 | null = null;
    for (const k of PIECE_STATIONS) {
      const rr = k * d.radius;
      const p = add(f.hub, mul(radial, rr));
      const g = w.ground(p[0], p[2]) + PIECE_RADIUS + 0.01;
      if (p[1] < g) p[1] = g;
      const n = w.nextNode++;
      batch.addNode(p[0], p[1], p[2], 1 / nodeMass, PIECE_RADIUS);
      // One step's force gives the start velocity: the hub's plus a share of the blade's.
      const v = add(f.vel, mul(path, FLING * rotor.omega * rr));
      batch.addForce(n, (nodeMass * v[0]) / w.dt, (nodeMass * v[1]) / w.dt, (nodeMass * v[2]) / w.dt);
      if (prev) {
        const rest = len(sub(p, prev));
        batch.addBeam(n - 1, n, { rest, compliance: rest / m.ea, damping: dampingFor(m.ea, rest, nodeMass, nodeMass, 0.1), yieldStrain: m.yieldStrain, breakStrain: m.breakStrain });
        beams.push(w.nextBeam++);
      }
      nodes.push(n);
      prev = p;
    }
    pieces.push({ nodes, beams });
  }
  return pieces;
}

/**
 * The wind a rotor blows at `p`: a column down through the disc and, near the ground, an outward
 * flow from where the column lands. `thrust` is the delivered thrust, `rho` the density.
 */
export function washAt(rotor: SpinningRotor, f: RotorFrame, thrust: number, rho: number, p: V3, ground: (x: number, z: number) => number): V3 {
  if (!(thrust > 0) || !(rho > 0)) return [0, 0, 0];
  const R = rotor.d.radius;
  const vi = rotor.added(thrust, rho, rotor.inflow);
  const wdir = mul(f.axis, -1);
  const off = sub(p, f.hub);
  const s = dot(off, wdir);
  const radial = sub(off, mul(wdir, s));
  const r = len(radial);
  const out: V3 = [0, 0, 0];
  const L = rotor.d.wakeRadii * R;
  const gy = ground(p[0], p[2]);
  const above = p[1] - gy;
  // Where the column meets the ground, if it points down enough to.
  let landing = Infinity;
  if (wdir[1] < -0.3) landing = (f.hub[1] - ground(f.hub[0], f.hub[2])) / -wdir[1];
  if (s > 0 && s < L && s < landing + 0.5) {
    const sn = Math.min(1, s / R);
    // Past 2 R the column slows by mixing, and widens as it does, so its momentum is kept.
    const mix = 1 + Math.max(0, s - 2 * R) / (0.5 * L);
    const rw = R * (1 - 0.3 * sn) * mix;
    if (r < rw) {
      const q = r / rw;
      const shape = 1 - q * q * q * q;
      const speed = vi * (1 + sn) * shape / mix;
      // Near the ground the column turns outward: fade its downward part over the last half metre.
      const fade = landing < Infinity ? Math.min(1, Math.max(0, above / 0.5)) : 1;
      out[0] += wdir[0] * speed * fade;
      out[1] += wdir[1] * speed * fade;
      out[2] += wdir[2] * speed * fade;
    }
  }
  // Outwash: the column spreads along the ground as a wall jet at up to twice the wake speed, full
  // while the disc is within a radius of the ground and gone by four; flat out to 2 R, then falling as
  // 2R/r, gone by 8 R. Its layer is 1 m deep under the disc and thickens as it spreads; full speed in
  // its lower half, none at its top.
  if (landing < 4 * R) {
    const c = add(f.hub, mul(wdir, landing));
    const dx = p[0] - c[0];
    const dz = p[2] - c[2];
    const rr = Math.sqrt(dx * dx + dz * dz);
    const layer = 1 + 0.15 * rr;
    if (rr > 0.3 * R && rr < 8 * R && above < layer && above > -0.5) {
      const strength = 2 * vi * Math.min(1, Math.max(0, 4 / 3 - landing / (3 * R)));
      const reach = Math.min(1, (2 * R) / rr) * Math.min(1, (8 * R - rr) / R) * Math.min(1, (rr - 0.3 * R) / (0.5 * R));
      const speed = strength * reach * Math.min(1, 2 * (1 - Math.max(0, above) / layer));
      out[0] += (dx / rr) * speed;
      out[2] += (dz / rr) * speed;
    }
  }
  return out;
}

/** The rotor's wash as a Plan 034 `Stream`, so the wash stand's receivers and budget take it as they take any other source. */
export function streamOf(rotor: SpinningRotor, f: RotorFrame, rho: number, ground: (x: number, z: number) => number): Stream {
  const thrust = rotor.intact ? rotor.thrust : 0;
  return { thrust, sample: (x, y, z) => washAt(rotor, f, thrust, rho, [x, y, z], ground) };
}

/**
 * Pushes the receivers with a rotor's wash: `receivers` maps a node to its exposed area (m²); nodes
 * in `skip` (the emitting craft) are left out. The summed force is capped at the delivered thrust.
 * Returns the force delivered, N.
 */
export function blow(rotor: SpinningRotor, f: RotorFrame, rho: number, receivers: ReadonlyMap<number, number>, skip: ReadonlySet<number>, pos: Float64Array, vel: Float64Array, ground: (x: number, z: number) => number, batch: CommandBatch): number {
  const T = rotor.thrust;
  if (!(T > 0) || !(rho > 0)) return 0;
  const reach = Math.max(rotor.d.wakeRadii, 8) * rotor.d.radius + 2;
  const forces: [number, V3][] = [];
  let demand = 0;
  for (const [n, area] of receivers) {
    if (skip.has(n)) continue;
    const p = at(pos, n);
    const off = sub(p, f.hub);
    if (Math.abs(off[0]) > reach || Math.abs(off[1]) > reach || Math.abs(off[2]) > reach) continue;
    const u = washAt(rotor, f, T, rho, p, ground);
    if (u[0] === 0 && u[1] === 0 && u[2] === 0) continue;
    const rel = sub(u, at(vel, n));
    // Only the air's own direction pushes: no suction from a node outrunning the wash.
    const speed = len(u);
    const along = dot(rel, u) / speed;
    if (along <= 0) continue;
    const load = 0.5 * rho * along * along * area;
    demand += load;
    forces.push([n, mul(u, load / speed)]);
  }
  const share = demand > T ? T / demand : 1;
  for (const [n, F] of forces) batch.addForce(n, F[0] * share, F[1] * share, F[2] * share);
  return demand * share;
}
