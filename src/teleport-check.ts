/**
 * Purpose: the host-side invariant checker for a vessel move (plan 015, phase 15.3), and the
 * reference oracle it is checked against: the same craft built fresh at the destination.
 * Value: the move command of phase 15.7 is accepted only when everything the craft carries relative
 * to itself (internal energy, joint states, locks, sliders, wheel units, drive targets, break groups,
 * sleep, islands, pairs, flooding) comes through a move unchanged, within a stated bound. The core
 * exposes positions, bodies, joint angles, sleep, vessels, pairs and flooding; the rest (masses,
 * rest lengths, joint nodes, targets, locks, groups) the host knows from the commands it sent, so a
 * `Ledger` reads every applied batch and its results. No core change.
 *
 * A move is `x' = R (x - pivot) + pivot + shift`, `R` the rotation of the rotation vector `rot`
 * (axis times angle, below pi). Velocities follow the mode: `rotate` turns them with `R`, `zero`
 * stops the craft, `keep` leaves them as they were.
 */

import {
  CMD_ADD_BEAM, CMD_ADD_BREAK_GROUP, CMD_ADD_COMPARTMENT, CMD_ADD_FORCE, CMD_ADD_GROUP_BEAMS, CMD_ADD_JOINT,
  CMD_ADD_NODE, CMD_ADD_SLIDER, CMD_ADD_WAVE, CMD_ADD_WHEEL_UNIT, CMD_SET_AIR, CMD_SET_DEFORM_GRID, CMD_SET_INV_MASS,
  CMD_SET_JOINT_LOCK, CMD_SET_JOINT_TARGET, CMD_SET_SLEEPING, CMD_SET_SLIDER_SPRING, CMD_SET_TERRAIN,
  CMD_SET_THROTTLE, CMD_SET_UNIT, CMD_SET_UNIT_SPIN, CMD_SET_WATER, CMD_SURFACE_CELLS, CMD_TERRAIN_HEIGHTS,
  COMMAND_BYTES, CommandBatch, REJECTED,
} from './commands.ts';
import {
  BEAM_ALIVE, BEAM_BROKEN, BEAM_YIELDED, EVENT_BREAK, EVENT_COMPARTMENT_BREACHED, EVENT_JOINT_BROKEN, EVENT_SLEEP,
  EVENT_SPLIT, EVENT_WAKE, EVENT_YIELD, NODE_ALIVE, NODE_PINNED, type ApplyResult, type CoreEvent,
} from './core.ts';
import type { World } from './world.ts';

export type V3 = [number, number, number];
export type VelocityMode = 'rotate' | 'zero' | 'keep';

/** One move: `x' = R (x - pivot) + pivot + shift`, `rot` = axis times angle (radians, below pi). */
export interface Move {
  rot: V3;
  pivot: V3;
  shift: V3;
}

/** The step length the host runs at (60 steps a second); velocities are differences over one step. */
export const STEP_DT = 1 / 60;
const G = 9.81;
const EPS = 2 ** -53;

// ---- the move as numbers ------------------------------------------------------------------------

/** The rotation matrix of a rotation vector (Rodrigues), row major; the identity for a zero vector. */
export function rotationMatrix(rot: V3): number[] {
  const t = Math.hypot(rot[0], rot[1], rot[2]);
  if (t === 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const [x, y, z] = [rot[0] / t, rot[1] / t, rot[2] / t];
  const c = Math.cos(t);
  const s = Math.sin(t);
  const k = 1 - c;
  return [
    c + x * x * k, x * y * k - z * s, x * z * k + y * s,
    y * x * k + z * s, c + y * y * k, y * z * k - x * s,
    z * x * k - y * s, z * y * k + x * s, c + z * z * k,
  ];
}

/** The move's rotation as a quaternion `w x y z`. */
export function moveQuat(rot: V3): [number, number, number, number] {
  const t = Math.hypot(rot[0], rot[1], rot[2]);
  if (t === 0) return [1, 0, 0, 0];
  const s = Math.sin(t / 2) / t;
  return [Math.cos(t / 2), rot[0] * s, rot[1] * s, rot[2] * s];
}

const mulM = (m: readonly number[], v: readonly number[]): V3 => [
  m[0]! * v[0]! + m[1]! * v[1]! + m[2]! * v[2]!,
  m[3]! * v[0]! + m[4]! * v[1]! + m[5]! * v[2]!,
  m[6]! * v[0]! + m[7]! * v[1]! + m[8]! * v[2]!,
];

/** A point moved. */
export function movePoint(m: Move, p: readonly number[], r = rotationMatrix(m.rot)): V3 {
  const d = mulM(r, [p[0]! - m.pivot[0], p[1]! - m.pivot[1], p[2]! - m.pivot[2]]);
  return [d[0] + m.pivot[0] + m.shift[0], d[1] + m.pivot[1] + m.shift[1], d[2] + m.pivot[2] + m.shift[2]];
}

/** A direction (velocity, force) turned by the move. */
export function moveVector(m: Move, v: readonly number[], r = rotationMatrix(m.rot)): V3 {
  return mulM(r, v);
}

const qmul = (a: readonly number[], b: readonly number[]): [number, number, number, number] => [
  a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]! - a[3]! * b[3]!,
  a[0]! * b[1]! + a[1]! * b[0]! + a[2]! * b[3]! - a[3]! * b[2]!,
  a[0]! * b[2]! - a[1]! * b[3]! + a[2]! * b[0]! + a[3]! * b[1]!,
  a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]! + a[3]! * b[0]!,
];

/** `v` in the frame of the unit quaternion `q` (`q^-1 v q`). */
function invRotate(q: readonly number[], v: readonly number[]): V3 {
  const c = [q[0]!, -q[1]!, -q[2]!, -q[3]!];
  const r = qmul(qmul(c, [0, v[0]!, v[1]!, v[2]!]), q);
  return [r[1], r[2], r[3]];
}

// ---- the oracle: the same craft built at the destination ---------------------------------------

const f64 = (v: DataView, r: number, i: number): number => v.getFloat64(r * COMMAND_BYTES + 16 + 8 * i, true);
const setF64 = (v: DataView, r: number, i: number, x: number): void => v.setFloat64(r * COMMAND_BYTES + 16 + 8 * i, x, true);
const u32 = (v: DataView, r: number, o: number): number => v.getUint32(r * COMMAND_BYTES + o, true);

/** Options of the rebuild: nodes left where they were (the negative control). */
export interface RebuildOptions {
  /** Node records (by order among the batch's `ADD_NODE`s) not to move. */
  leaveNodes?: readonly number[];
  /**
   * Metres added to every moved node coordinate, with a sign that alternates by record and axis
   * (`seed` picks the pattern): the control spread, rounding-sized nudges at home.
   */
  jitter?: number;
  seed?: number;
}

/**
 * The batch rebuilt at the destination: node positions moved, forces turned, and the world's
 * place-bound settings (terrain corner and heights, deformable grid, water level) moved by the
 * shift so the craft meets the same ground. Everything else is relative and copied as is.
 * Throws for a setting the oracle cannot carry: a rotation over ground that is not flat and of one
 * material, waves (their phase is bound to the place), and air that thins with height under a
 * vertical shift.
 */
export function rebuildAt(batch: CommandBatch, m: Move, options: RebuildOptions = {}): CommandBatch {
  const out = CommandBatch.fromBytes(batch.bytes.slice());
  const v = new DataView(out.bytes.buffer, out.bytes.byteOffset, out.bytes.byteLength);
  const r = rotationMatrix(m.rot);
  const turned = m.rot.some((x) => x !== 0);
  const leave = new Set(options.leaveNodes ?? []);
  let nodeRecord = 0;
  const heights: number[] = [];
  for (let i = 0; i < out.count; i++) {
    const kind = u32(v, i, 0);
    if (kind === CMD_ADD_NODE) {
      if (!leave.has(nodeRecord)) {
        const p = movePoint(m, [f64(v, i, 0), f64(v, i, 1), f64(v, i, 2)], r);
        const j = options.jitter ?? 0;
        const seed = options.seed ?? 0;
        for (let k = 0; k < 3; k++) setF64(v, i, k, p[k]! + (j && ((nodeRecord * 3 + k + seed) * 2654435761) % 7 < 3 ? j : -j));
      }
      nodeRecord++;
    } else if (kind === CMD_ADD_FORCE) {
      const f = moveVector(m, [f64(v, i, 0), f64(v, i, 1), f64(v, i, 2)], r);
      for (let k = 0; k < 3; k++) setF64(v, i, k, f[k]!);
    } else if (kind === CMD_SET_TERRAIN || kind === CMD_SET_DEFORM_GRID) {
      setF64(v, i, 0, f64(v, i, 0) + m.shift[0]);
      setF64(v, i, 1, f64(v, i, 1) + m.shift[2]);
    } else if (kind === CMD_TERRAIN_HEIGHTS) {
      for (let k = 0; k < u32(v, i, 8); k++) {
        heights.push(f64(v, i, k));
        setF64(v, i, k, f64(v, i, k) + m.shift[1]);
      }
    } else if (kind === CMD_SURFACE_CELLS) {
      if (turned && [0, 1, 2, 3, 4, 5].some((k) => f64(v, i, k) !== 0)) throw new Error('rebuildAt: a turned move over mixed ground');
    } else if (kind === CMD_SET_WATER) {
      setF64(v, i, 0, f64(v, i, 0) + m.shift[1]);
    } else if (kind === CMD_ADD_WAVE) {
      if (m.shift.some((x) => x !== 0) || turned) throw new Error('rebuildAt: waves are bound to the place');
    } else if (kind === CMD_SET_AIR) {
      if (f64(v, i, 1) !== 0 && m.shift[1] !== 0) throw new Error('rebuildAt: air thins with height');
      const w = moveVector(m, [f64(v, i, 2), f64(v, i, 3), f64(v, i, 4)], r);
      for (let k = 0; k < 3; k++) setF64(v, i, 2 + k, w[k]!);
    }
  }
  if (turned && heights.some((h) => h !== heights[0])) throw new Error('rebuildAt: a turned move over uneven ground');
  return out;
}

// ---- the ledger: what the host sent ---------------------------------------------------------------

export type JointKind = 'hinge' | 'slider' | 'unit';

/** One joint as the host set it up and drives it. */
export interface JointRecord {
  kind: JointKind;
  /** `a0, b0, a1, b1, refA, refB`. */
  nodes: number[];
  limits: [number, number];
  /** Drive: mode, target, rate, cap (null until set). */
  drive: number[] | null;
  /** Lock: break torque while locked, null while free. */
  lock: number | null;
  /** Slider spring, unit settings and unit spin, as sent (null until sent). */
  spring: number[] | null;
  unit: number[] | null;
  spin: number[] | null;
}

/**
 * What the host sent, by index: node inverse masses, beams, joints and their drive, lock, spring
 * and unit settings, break groups, compartments, throttles and the last step's forces. A lock that
 * broke (`EVENT_JOINT_BROKEN`) is cleared by `noteEvents`.
 */
export class Ledger {
  invMass: number[] = [];
  beams: { a: number; b: number; rest: number; compliance: number }[] = [];
  joints: JointRecord[] = [];
  groups: { share: number; beams: number[] }[] = [];
  compartments = 0;
  throttle = new Map<number, number>();
  sleeping = false;
  /** Forces sent for the coming step: node to summed force. Cleared by `stepped`. */
  forces = new Map<number, V3>();

  /** Reads an applied batch with its results. */
  record(batch: CommandBatch, result: ApplyResult): void {
    const by = batch.bytes;
    const v = new DataView(by.buffer, by.byteOffset, by.byteLength);
    for (let i = 0; i < batch.count; i++) {
      const res = result.results[i]!;
      if (res === REJECTED) continue;
      const kind = u32(v, i, 0);
      const a = u32(v, i, 4);
      const b = u32(v, i, 8);
      const f = (k: number): number => f64(v, i, k);
      switch (kind) {
        case CMD_ADD_NODE:
          this.invMass[res] = f(3);
          break;
        case CMD_SET_INV_MASS:
          this.invMass[a] = f(0);
          break;
        case CMD_ADD_BEAM:
          this.beams[res] = { a, b, rest: f(0), compliance: f(1) };
          break;
        case CMD_ADD_FORCE: {
          const o = this.forces.get(a) ?? [0, 0, 0];
          this.forces.set(a, [o[0] + f(0), o[1] + f(1), o[2] + f(2)]);
          break;
        }
        case CMD_ADD_JOINT:
        case CMD_ADD_SLIDER:
        case CMD_ADD_WHEEL_UNIT:
          this.joints[res] = {
            kind: kind === CMD_ADD_JOINT ? 'hinge' : kind === CMD_ADD_SLIDER ? 'slider' : 'unit',
            nodes: [a, b, f(0), f(1), f(2), f(3)],
            limits: [f(4), f(5)],
            drive: null, lock: null, spring: null, unit: null, spin: null,
          };
          break;
        case CMD_SET_JOINT_TARGET:
          this.joints[a]!.drive = [b, f(0), f(1), f(2)];
          break;
        case CMD_SET_JOINT_LOCK:
          this.joints[a]!.lock = b === 1 ? f(0) : null;
          break;
        case CMD_SET_SLIDER_SPRING:
          this.joints[a]!.spring = [f(0), f(1), f(2)];
          break;
        case CMD_SET_UNIT:
          this.joints[a]!.unit = [f(0), f(1), f(2), f(3), f(4), f(5)];
          break;
        case CMD_SET_UNIT_SPIN:
          this.joints[a]!.spin = [f(0), f(1)];
          break;
        case CMD_ADD_BREAK_GROUP:
          this.groups[res] = { share: f(0), beams: [] };
          break;
        case CMD_ADD_GROUP_BEAMS:
          for (let k = 0; k < b; k++) this.groups[a]!.beams.push(f(k));
          break;
        case CMD_ADD_COMPARTMENT:
          this.compartments = Math.max(this.compartments, res + 1);
          break;
        case CMD_SET_THROTTLE:
          this.throttle.set(a, f(0));
          break;
        case CMD_SET_SLEEPING:
          this.sleeping = a !== 0;
          break;
      }
    }
  }

  /** A step ran: its forces are spent, and its broken locks let go. */
  stepped(events: readonly CoreEvent[]): void {
    this.forces.clear();
    for (const e of events) if (e.kind === EVENT_JOINT_BROKEN) this.joints[e.index]!.lock = null;
  }

  /** The relative state the move must not touch, as a comparable text per item. */
  relative(): Map<string, string> {
    const out = new Map<string, string>();
    this.joints.forEach((j, i) => {
      out.set(`joint ${i} lock`, String(j.lock));
      out.set(`joint ${i} drive`, String(j.drive));
      if (j.spring) out.set(`slider ${i} spring`, String(j.spring));
      if (j.unit) out.set(`unit ${i} settings`, String(j.unit));
      if (j.spin) out.set(`unit ${i} spin`, String(j.spin));
    });
    this.groups.forEach((g, i) => out.set(`break group ${i}`, `${g.share}:${g.beams}`));
    for (const [t, x] of this.throttle) out.set(`throttle ${t}`, String(x));
    out.set('sleeping', String(this.sleeping));
    out.set('compartments', String(this.compartments));
    return out;
  }
}

/** A world with its ledger: every batch goes through `apply`, every step through `step`. */
export class Tracked {
  readonly ledger = new Ledger();
  /** Positions before the last step (null before the first). */
  prev: Float64Array | null = null;
  /** Events of every step so far, in order. */
  readonly events: CoreEvent[] = [];

  readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  apply(batch: CommandBatch): ApplyResult {
    const r = this.world.apply(batch);
    this.ledger.record(batch, r);
    return r;
  }

  step(): void {
    this.prev = this.world.positions().slice();
    this.world.step();
    const ev = this.world.events();
    this.events.push(...ev);
    this.ledger.stepped(ev);
  }
}

// ---- the state the checker compares ---------------------------------------------------------------

/** One world's state at one moment, as copies. */
export interface MoveState {
  pos: Float64Array;
  /** Positions one step earlier (velocity by difference); null before the first step. */
  prev: Float64Array | null;
  nodeFlags: Uint32Array;
  beamFlags: Uint32Array;
  bodyFlags: Uint32Array;
  centre: Float64Array;
  bodyVel: Float64Array;
  omega: Float64Array;
  rot: Float64Array;
  nodeBody: Uint32Array;
  angle: Float64Array;
  asleep: Uint32Array;
  nodeVessel: Uint32Array;
  pairs: { key: string[]; gap: Float64Array; pa: Float64Array; pb: Float64Array };
  flooded: number[];
  /** The events that change relative state (yield, break, split, sleep, wake, breach, lock broken). */
  events: string[];
  ledger: Ledger;
}

const KEPT_EVENTS = new Set([EVENT_YIELD, EVENT_BREAK, EVENT_SPLIT, EVENT_SLEEP, EVENT_WAKE, EVENT_COMPARTMENT_BREACHED, EVENT_JOINT_BROKEN]);

/** The state of a tracked world now. */
export function capture(t: Tracked): MoveState {
  const w = t.world;
  const b = w.bodies();
  const p = w.craftPairs();
  return {
    pos: w.positions().slice(),
    prev: t.prev?.slice() ?? null,
    nodeFlags: w.snapshot().nodeFlags.slice(),
    beamFlags: w.snapshot().beams.flags.slice(),
    bodyFlags: b.flags.slice(),
    centre: b.centre.slice(),
    bodyVel: b.vel.slice(),
    omega: b.omega.slice(),
    rot: b.rot.slice(),
    nodeBody: b.nodeBody.slice(),
    angle: w.joints().angle.slice(),
    asleep: w.sleep().asleep.slice(),
    nodeVessel: w.vessels().nodeVessel.slice(),
    pairs: { key: Array.from(p.kind, (k, i) => `${k}:${p.a[i]}:${p.b[i]}`), gap: p.gap.slice(), pa: p.pa.slice(), pb: p.pb.slice() },
    flooded: Array.from({ length: t.ledger.compartments }, (_, i) => w.compartmentFlooded(i)),
    events: t.events.filter((e) => KEPT_EVENTS.has(e.kind)).map((e) => `${e.step}:${e.kind}:${e.index}`),
    ledger: t.ledger,
  };
}

/**
 * The state a correct move makes of `s`, by arithmetic: positions, previous positions (so the
 * velocity follows the mode), body poses and velocities, and pair points moved. Relative state is
 * copied. Used as the instant oracle and, doctored, as a negative control.
 */
export function movedState(s: MoveState, m: Move, mode: VelocityMode = 'rotate'): MoveState {
  const r = rotationMatrix(m.rot);
  const q = moveQuat(m.rot);
  const pts = (a: Float64Array): Float64Array => {
    const o = new Float64Array(a.length);
    for (let i = 0; i < a.length; i += 3) o.set(movePoint(m, [a[i]!, a[i + 1]!, a[i + 2]!], r), i);
    return o;
  };
  const vecs = (a: Float64Array): Float64Array => {
    const o = new Float64Array(a.length);
    for (let i = 0; i < a.length; i += 3) {
      const x: V3 = [a[i]!, a[i + 1]!, a[i + 2]!];
      o.set(mode === 'zero' ? [0, 0, 0] : mode === 'keep' ? x : mulM(r, x), i);
    }
    return o;
  };
  const pos = pts(s.pos);
  let prev: Float64Array | null = null;
  if (s.prev) {
    // Previous positions follow the velocity mode: pos - dt v', v' the moved velocity.
    const vel = new Float64Array(s.pos.length);
    for (let i = 0; i < vel.length; i++) vel[i] = s.pos[i]! - s.prev[i]!;
    const nv = vecs(vel);
    prev = new Float64Array(pos.length);
    for (let i = 0; i < pos.length; i++) prev[i] = pos[i]! - nv[i]!;
  }
  const rot = new Float64Array(s.rot.length);
  for (let i = 0; i < rot.length; i += 4) rot.set(qmul(q, [s.rot[i]!, s.rot[i + 1]!, s.rot[i + 2]!, s.rot[i + 3]!]), i);
  return {
    ...s,
    pos,
    prev,
    centre: pts(s.centre),
    bodyVel: vecs(s.bodyVel),
    omega: vecs(s.omega),
    rot,
    pairs: { ...s.pairs, pa: pts(s.pairs.pa), pb: pts(s.pairs.pb) },
  };
}

// ---- measures ----------------------------------------------------------------------------------

const live = (s: MoveState, i: number): boolean => (s.nodeFlags[i]! & NODE_ALIVE) !== 0;
const dist = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number =>
  Math.hypot(a[3 * i]! - b[3 * j]!, a[3 * i + 1]! - b[3 * j + 1]!, a[3 * i + 2]! - b[3 * j + 2]!);
const beamLive = (s: MoveState, k: number): boolean => (s.beamFlags[k]! & BEAM_ALIVE) !== 0 && (s.beamFlags[k]! & BEAM_BROKEN) === 0;

/** Strain energy of the live beams from the ledger's rest lengths, joules. */
export function strainEnergy(s: MoveState): number {
  let e = 0;
  s.ledger.beams.forEach((bm, k) => {
    if (!bm || !beamLive(s, k) || bm.compliance <= 0) return;
    const d = dist(s.pos, bm.a, s.pos, bm.b) - bm.rest;
    e += (0.5 * d * d) / bm.compliance;
  });
  return e;
}

/** Per vessel: mass, momentum (by difference over the last step) and kinetic energy. */
function vesselMotion(s: MoveState): Map<number, { m: number; p: V3; ke: number }> {
  const out = new Map<number, { m: number; p: V3; ke: number }>();
  if (!s.prev) return out;
  for (let i = 0; i < s.nodeVessel.length; i++) {
    const im = s.ledger.invMass[i] ?? 0;
    if (!live(s, i) || im <= 0 || (s.nodeFlags[i]! & NODE_PINNED) !== 0) continue;
    const m = 1 / im;
    const v: V3 = [0, 1, 2].map((k) => (s.pos[3 * i + k]! - s.prev![3 * i + k]!) / STEP_DT) as V3;
    const e = out.get(s.nodeVessel[i]!) ?? { m: 0, p: [0, 0, 0], ke: 0 };
    e.m += m;
    for (let k = 0; k < 3; k++) e.p[k]! += m * v[k]!;
    e.ke += 0.5 * m * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    out.set(s.nodeVessel[i]!, e);
  }
  return out;
}

/** Kinetic energy in each vessel's own centre-of-mass frame, summed, joules. */
export function internalKinetic(s: MoveState): number {
  let e = 0;
  for (const v of vesselMotion(s).values()) e += v.ke - (v.p[0] ** 2 + v.p[1] ** 2 + v.p[2] ** 2) / (2 * v.m);
  return e;
}

/** Potential energy `sum m g y` of the free nodes (reported apart; a move changes it by `M g dy`). */
export function potential(s: MoveState): number {
  let e = 0;
  for (let i = 0; i < s.nodeVessel.length; i++) {
    const im = s.ledger.invMass[i] ?? 0;
    if (live(s, i) && im > 0) e += (G * s.pos[3 * i + 1]!) / im;
  }
  return e;
}

/** A joint's travel `u . (b0 - a0)`, `u` along `a0 -> a1`: rigid invariant for every kind. */
function travel(s: MoveState, j: JointRecord): number {
  const [a0, b0, a1] = j.nodes as [number, number, number];
  const u = [0, 1, 2].map((k) => s.pos[3 * a1 + k]! - s.pos[3 * a0 + k]!);
  const n = Math.hypot(u[0]!, u[1]!, u[2]!);
  let d = 0;
  for (let k = 0; k < 3; k++) d += (u[k]! / n) * (s.pos[3 * b0 + k]! - s.pos[3 * a0 + k]!);
  return d;
}

/** Islands as the host can see them: vessels joined by a craft pair (the core has no island read). */
function islands(s: MoveState): string {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    while (parent.has(x) && parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  for (const v of s.nodeVessel) if (!parent.has(v)) parent.set(v, v);
  const beamNode = (k: number): number => s.ledger.beams[k]?.a ?? 0;
  s.pairs.key.forEach((key) => {
    const [kind, a, b] = key.split(':').map(Number) as [number, number, number];
    const na = kind === 2 ? beamNode(a) : a;
    const nb = kind === 0 ? b : beamNode(b);
    const [x, y] = [find(s.nodeVessel[na]!), find(s.nodeVessel[nb]!)];
    if (x !== y) parent.set(Math.max(x, y), Math.min(x, y));
  });
  return Array.from(s.nodeVessel, (v) => find(v)).join(',');
}

// ---- the rounding bound -----------------------------------------------------------------------

/** The spacing of doubles at `x`. */
export function ulp(x: number): number {
  const a = Math.abs(x);
  if (a === 0) return Number.MIN_VALUE;
  return 2 ** (Math.floor(Math.log2(a)) - 52);
}

/**
 * The rounding bound of a move: per node, `delta <= sqrt(3) (ulp(X_src) + ulp(X_dst) + 4 eps R)`
 * (X the largest coordinate before and after, R the craft's reach from the pivot), and the internal
 * energy change `sum_beams (|T| 2 delta + k (2 delta)^2 / 2) + sum_nodes m (|v| dv + dv^2 / 2)`,
 * `T` a beam's tension and `dv = 2 delta / dt` (velocities are position differences over a step).
 */
export function roundingBound(s: MoveState, m: Move): { delta: number; centre: number; energy: number } {
  let xs = 0;
  let xd = 0;
  let reach = 0;
  const r = rotationMatrix(m.rot);
  for (let i = 0; i < s.nodeVessel.length; i++) {
    if (!live(s, i)) continue;
    const p = [s.pos[3 * i]!, s.pos[3 * i + 1]!, s.pos[3 * i + 2]!];
    const q = movePoint(m, p, r);
    for (let k = 0; k < 3; k++) {
      xs = Math.max(xs, Math.abs(p[k]!));
      xd = Math.max(xd, Math.abs(q[k]!));
    }
    reach = Math.max(reach, Math.hypot(p[0]! - m.pivot[0], p[1]! - m.pivot[1], p[2]! - m.pivot[2]));
  }
  const delta = Math.sqrt(3) * (ulp(xs) + ulp(xd) + 4 * EPS * reach);
  // Kinetic energy is read from position differences over a step, each off by up to 2 delta, so a
  // node's velocity is off by up to dv = 2 delta / dt: |v| m dv + m dv^2 / 2 per node.
  const dv = (2 * delta) / STEP_DT;
  let energy = 0;
  if (s.prev) {
    for (let i = 0; i < s.nodeVessel.length; i++) {
      const im = s.ledger.invMass[i] ?? 0;
      if (!live(s, i) || im <= 0) continue;
      const v = dist(s.pos, i, s.prev, i) / STEP_DT;
      energy += (v * dv + 0.5 * dv * dv) / im;
    }
  }
  s.ledger.beams.forEach((bm, k) => {
    if (!bm || !beamLive(s, k) || bm.compliance <= 0) return;
    const tension = Math.abs(dist(s.pos, bm.a, s.pos, bm.b) - bm.rest) / bm.compliance;
    energy += tension * 2 * delta + (0.5 * (2 * delta) ** 2) / bm.compliance;
  });
  // A body's centre is a mass-weighted sum of its n riding nodes, each term rounded at the larger
  // scale: up to (n + 2) eps X more than a node.
  const riders = new Map<number, number>();
  for (let i = 0; i < s.nodeBody.length; i++) {
    const b = s.nodeBody[i]!;
    if (live(s, i) && b < s.bodyFlags.length && s.bodyFlags[b] !== 0) riders.set(b, (riders.get(b) ?? 0) + 1);
  }
  const n = Math.max(0, ...riders.values());
  const centre = delta + (n + 2) * EPS * Math.max(xs, xd);
  return { delta, centre, energy };
}

// ---- the checker ------------------------------------------------------------------------------

/** Tolerances of one check. */
export interface Tolerance {
  /** Metres, for node positions, pair points and gaps, travel. */
  pos: number;
  /** Metres, for body centres (twice this for riding nodes' offsets from them). */
  centre: number;
  /** Joules, for strain energy and for internal kinetic energy. */
  energy: number;
  /** Radians, for joint angles and body rotations. */
  angle: number;
  /** m/s and rad/s, for vessel and body velocities. */
  vel: number;
  /** Fraction, for flooding. */
  flood: number;
}

/** The instant tolerance of a move from the rounding bound (velocities by difference add two deltas a step). */
export function instantTolerance(s: MoveState, m: Move): Tolerance {
  const b = roundingBound(s, m);
  // Flooding is a fraction summed over a hull's cells: a few hundred eps.
  return { pos: b.delta, centre: b.centre, energy: b.energy, angle: 1e-12, vel: (4 * b.centre) / STEP_DT, flood: 256 * EPS };
}

/** How to read a check. */
export interface CheckOptions {
  mode?: VelocityMode;
  /**
   * `moved` (default): bodies keep their body frame, so a body's rotation is the move's times the
   * old one. `rebuilt`: the craft was built fresh at the destination, so each body frame was made
   * there (the identity at build) and a body's rotation is the old one conjugated by the move's.
   */
  frame?: 'moved' | 'rebuilt';
  /** Discrete checks not made (by name), because rounding alone changes them (see `controlTolerance`). */
  skip?: ReadonlySet<string>;
}

/** What a check found: failures (empty when it passes) and the worst deviation per measure. */
export interface CheckResult {
  failures: string[];
  worst: Record<string, number>;
  potentialChange: number;
}

/**
 * Checks `after` against `before` moved by `m`: positions, bodies (pose, velocity and the riding
 * nodes' body-frame offsets), internal energy (strain and kinetic in each vessel's frame), joint
 * angles and travel, locks, drives, sliders and units, break groups and beam flags, sleep, vessels
 * and islands, pairs and flooding, and the events so far.
 */
export function checkMove(before: MoveState, after: MoveState, m: Move, tol: Tolerance, options: CheckOptions = {}): CheckResult {
  const mode = options.mode ?? 'rotate';
  const failures: string[] = [];
  const worst: Record<string, number> = {};
  const r = rotationMatrix(m.rot);
  const note = (what: string, d: number, limit: number): void => {
    worst[what] = Math.max(worst[what] ?? 0, Number.isNaN(d) ? Infinity : d);
    if (!(d <= limit)) failures.push(`${what}: ${d.toExponential(3)} over ${limit.toExponential(3)}`);
  };
  const same = (what: string, a: unknown, b: unknown): void => {
    if (options.skip?.has(what)) return;
    const [x, y] = [String(a), String(b)];
    if (x !== y) failures.push(`${what}: ${x.slice(0, 80)} became ${y.slice(0, 80)}`);
  };
  const turn = (v: V3): V3 => (mode === 'zero' ? [0, 0, 0] : mode === 'keep' ? v : mulM(r, v));

  // Nodes: flags, then places.
  same('node flags', before.nodeFlags, after.nodeFlags);
  let dp = 0;
  for (let i = 0; i < before.nodeVessel.length; i++) {
    if (!live(before, i)) continue;
    const want = movePoint(m, [before.pos[3 * i]!, before.pos[3 * i + 1]!, before.pos[3 * i + 2]!], r);
    dp = Math.max(dp, dist(after.pos, i, want, 0));
  }
  note('node position', dp, tol.pos);

  // Bodies: alive, centre, rotation, velocities, and every riding node at its body-frame offset.
  same('body flags', before.bodyFlags, after.bodyFlags);
  same('node body', before.nodeBody, after.nodeBody);
  const q = moveQuat(m.rot);
  let dc = 0;
  let dq = 0;
  let dv = 0;
  for (let b = 0; b < before.bodyFlags.length; b++) {
    if (before.bodyFlags[b] === 0) continue;
    const want = movePoint(m, [before.centre[3 * b]!, before.centre[3 * b + 1]!, before.centre[3 * b + 2]!], r);
    dc = Math.max(dc, dist(after.centre, b, want, 0));
    const old = [before.rot[4 * b]!, before.rot[4 * b + 1]!, before.rot[4 * b + 2]!, before.rot[4 * b + 3]!];
    const wq = options.frame === 'rebuilt' ? qmul(qmul(q, old), [q[0], -q[1], -q[2], -q[3]]) : qmul(q, old);
    // The angle between the two rotations from the chord of their unit quaternions (q and -q are
    // one rotation): 4 asin(|a - b| / 2). Unlike 2 acos(|a . b|), it resolves angles near zero
    // (acos of a dot one rounding below 1 is already 2e-8).
    let dot = 0;
    for (let k = 0; k < 4; k++) dot += wq[k]! * after.rot[4 * b + k]!;
    const sg = dot < 0 ? -1 : 1;
    let chord = 0;
    for (let k = 0; k < 4; k++) chord += (wq[k]! - sg * after.rot[4 * b + k]!) ** 2;
    dq = Math.max(dq, 4 * Math.asin(Math.min(1, Math.sqrt(chord) / 2)));
    const vel = turn([before.bodyVel[3 * b]!, before.bodyVel[3 * b + 1]!, before.bodyVel[3 * b + 2]!]);
    const om = turn([before.omega[3 * b]!, before.omega[3 * b + 1]!, before.omega[3 * b + 2]!]);
    dv = Math.max(dv, dist(after.bodyVel, b, vel, 0), dist(after.omega, b, om, 0));
  }
  note('body centre', dc, tol.centre);
  note('body rotation', dq, tol.angle);
  note('body velocity', dv, tol.vel);
  // Every riding node at its offset from its body's centre, turned by the move (a centre left
  // behind, or a body whose nodes moved without it, shows here even when the centre alone is in
  // tolerance). In the body's own frame when the frame was moved.
  let dr = 0;
  for (let i = 0; i < before.nodeBody.length; i++) {
    const b = before.nodeBody[i]!;
    if (!live(before, i) || b >= before.bodyFlags.length || before.bodyFlags[b] === 0) continue;
    const world = (s: MoveState): V3 => [0, 1, 2].map((k) => s.pos[3 * i + k]! - s.centre[3 * b + k]!) as V3;
    // A rebuilt body's frame is the moved one conjugated, so its body-frame offsets are the old
    // ones turned by the move; a moved frame keeps them as they were.
    let x = invRotate(Array.from(before.rot.subarray(4 * b, 4 * b + 4)), world(before));
    const y = invRotate(Array.from(after.rot.subarray(4 * b, 4 * b + 4)), world(after));
    if (options.frame === 'rebuilt') x = mulM(r, x);
    dr = Math.max(dr, Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]));
  }
  note('riding node offset', dr, 2 * tol.centre);

  // Internal energy, and each vessel's motion as the mode says.
  note('strain energy', Math.abs(strainEnergy(after) - strainEnergy(before)), tol.energy);
  if (before.prev && after.prev) {
    const ke = mode === 'zero' ? 0 : internalKinetic(before);
    if (mode !== 'keep' || m.rot.every((x) => x === 0)) note('internal kinetic energy', Math.abs(internalKinetic(after) - ke), tol.energy);
    const [va, vb] = [vesselMotion(before), vesselMotion(after)];
    let dm = 0;
    for (const [id, a] of va) {
      const b = vb.get(id);
      if (!b) {
        failures.push(`vessel ${id}: gone`);
        continue;
      }
      const want = turn([a.p[0] / a.m, a.p[1] / a.m, a.p[2] / a.m]);
      dm = Math.max(dm, Math.hypot(b.p[0] / b.m - want[0], b.p[1] / b.m - want[1], b.p[2] / b.m - want[2]));
    }
    note('vessel velocity', dm, tol.vel);
  }

  // Joints: angle and travel from the core and positions; locks, drives, springs, units from the ledger.
  let da = 0;
  for (let j = 0; j < before.angle.length; j++) {
    const d = Math.abs(after.angle[j]! - before.angle[j]!);
    da = Math.max(da, Math.min(d, 2 * Math.PI - d));
  }
  note('joint angle', da, tol.angle);
  let dt = 0;
  for (const j of before.ledger.joints) if (j) dt = Math.max(dt, Math.abs(travel(after, j) - travel(before, j)));
  note('joint travel', dt, 4 * tol.pos);
  const [ra, rb] = [before.ledger.relative(), after.ledger.relative()];
  for (const [k, x] of ra) same(k, x, rb.get(k));
  same('ledger items', ra.size, rb.size);

  // Beams and break groups.
  const flag = (s: MoveState, k: number): number => s.beamFlags[k]! & (BEAM_ALIVE | BEAM_BROKEN | BEAM_YIELDED);
  let beamsDiffer = 0;
  for (let k = 0; k < before.beamFlags.length; k++) if (flag(before, k) !== flag(after, k)) beamsDiffer++;
  if (beamsDiffer > 0 || before.beamFlags.length !== after.beamFlags.length) failures.push(`beam flags: ${beamsDiffer} beams differ`);
  before.ledger.groups.forEach((g, i) => {
    const broken = (s: MoveState): number => g.beams.filter((k) => (s.beamFlags[k]! & BEAM_BROKEN) !== 0).length;
    same(`break group ${i} broken`, broken(before), broken(after));
  });

  // Sleep, vessels, islands, pairs, flooding, events.
  same('sleep', before.asleep, after.asleep);
  same('vessels', before.nodeVessel, after.nodeVessel);
  same('islands', islands(before), islands(after));
  same('craft pairs', before.pairs.key, after.pairs.key);
  if (before.pairs.key.join() === after.pairs.key.join()) {
    let dg = 0;
    for (let i = 0; i < before.pairs.gap.length; i++) {
      dg = Math.max(dg, Math.abs(after.pairs.gap[i]! - before.pairs.gap[i]!));
      for (const k of ['pa', 'pb'] as const) {
        const want = movePoint(m, [before.pairs[k][3 * i]!, before.pairs[k][3 * i + 1]!, before.pairs[k][3 * i + 2]!], r);
        dg = Math.max(dg, dist(after.pairs[k], i, want, 0));
      }
    }
    note('pair', dg, 4 * tol.pos);
  }
  let df = 0;
  before.flooded.forEach((f, i) => (df = Math.max(df, Math.abs((after.flooded[i] ?? NaN) - f))));
  note('flooding', df, tol.flood);
  same('events', before.events, after.events);

  return { failures, worst, potentialChange: potential(after) - potential(before) };
}

/** Which tolerance field each measure of `CheckResult.worst` reads. */
const FIELD: Record<string, keyof Tolerance> = {
  'node position': 'pos', 'body centre': 'centre', 'riding node offset': 'centre', 'joint travel': 'pos', pair: 'pos',
  'strain energy': 'energy', 'internal kinetic energy': 'energy',
  'body rotation': 'angle', 'joint angle': 'angle',
  'body velocity': 'vel', 'vessel velocity': 'vel',
  flooding: 'flood',
};

/**
 * The tolerance of the oracle after steps, from the control spread: the same scene at home run
 * against itself with rounding-sized nudges (`rebuildAt` with `jitter`). Each field is `factor`
 * times the largest spread seen for it, and never below `floor`; discrete checks the spread itself
 * changed (sleep, events, pairs, ...) are skipped, since rounding alone changes them. A move passes
 * when it disturbs the craft no more than rounding at its own scale does.
 */
export function controlTolerance(spreads: readonly CheckResult[], floor: Tolerance, factor = 10): { tol: Tolerance; skip: Set<string> } {
  const tol = { ...floor };
  const skip = new Set<string>();
  for (const c of spreads) {
    for (const [k, v] of Object.entries(c.worst)) {
      const f = FIELD[k];
      if (f) tol[f] = Math.max(tol[f], factor * v);
    }
    for (const fail of c.failures) {
      const name = fail.split(': ')[0]!;
      if (!(name in FIELD)) skip.add(name);
    }
  }
  return { tol, skip };
}
