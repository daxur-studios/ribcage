/**
 * Purpose: plan 039: a helicopter proof of concept. Two airframes, a single-rotor helicopter with
 * a tail rotor and a tandem with two large counter-turning rotors, built from breakable beams, flown
 * by a host hover controller. Losing the tail (or one tandem rotor) takes control away because the
 * physics says so, not because a script says so.
 * Value: shows a consuming game can build rotorcraft from the parts that exist (a custom airframe,
 * gimballed thrusters, host forces) and that damage changes how they fly.
 *
 * The rotor is an actuator disc **[decision, ER 039]**: no spinning blades in the solver. Each rotor
 * is a core thruster from its mast base to its hub, the collective is the throttle and the cyclic is
 * the thruster's gimbal (it tilts the thrust, which acts at the hub above the centre of mass). The
 * rotor's drive torque comes back on the airframe as a host force couple on the cabin corners:
 * `Q = T sqrt(T / (2 rho A)) / (FM Omega)`, momentum theory with a figure of merit and a governed
 * rotor speed. A rotor whose hub is no longer joined to the cabin by unbroken beams has lost its
 * drive: no thrust and no torque. So when the tail boom goes, the tail rotor stops and the main
 * rotor's torque spins the cabin; when a tandem loses a pylon, the other rotor pitches it over.
 *
 * Host maths: `+ - * /` and `sqrt` in the control path; `Math.atan2` and `Math.acos` only for the
 * heading and tilt the run reports. The
 * controller's commands are recorded, so a replay lands on the hash without the controller.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { EVENT_BREAK } from './core.ts';
import { prepareFlight, type Flight } from './flight.ts';
import { partNodes } from './landing.ts';
import type { CustomMember, CustomParams, CustomPoint } from './parts/custom.ts';
import { Recorder, type Recording } from './recording.ts';
import { blow, findHits, KICK_SECONDS, RHO0, SpinningRotor, strike, type BladePiece, type RotorFrame, type StrikeResult } from './rotor.ts';
import { flatTerrain, heightAt, type Terrain } from './terrain.ts';
import { World } from './world.ts';

type V3 = [number, number, number];
export type HeliKind = 'single' | 'tandem';

const DT = 1 / 60;
const G = 9.81;
/** Sea-level air density, kg/m³. */
const RHO = RHO0;
/** Body tilt past which the controller drops the collective (the up axis below 60° from vertical). */
const UPSET_UP = 0.5;
/** Each gimbal angle's limit, radians (10° of cyclic), and its rate (60°/s). */
export const CYCLIC_LIMIT = (10 * Math.PI) / 180;
const CYCLIC_RATE = (60 * Math.PI) / 180;
/** Where the helicopter hovers, metres above the ground. */
export const HOVER_HEIGHT = 10;

/** One rotor of an airframe: its thruster's points, its radius and turn sense. */
interface RotorSpec {
  name: string;
  tail: string;
  head: string;
  /** Gimbal reference point (off the thrust line); none for a rotor without cyclic. */
  ref?: string;
  /** The points the drive torque's couple acts on (the mast's feet). */
  feet: string[];
  radius: number;
  maxThrust: number;
  blades: number;
  /** Each blade's mass, kg, part of the hub point's mass. */
  bladeMass: number;
  /** +1: turns anticlockwise seen from above, so its torque on the airframe is clockwise (−y). */
  sense: 1 | -1 | 0;
}

interface Airframe {
  params: CustomParams;
  rotors: RotorSpec[];
  /** Points that make the cabin: attitude is read from them and drive comes from them. */
  cabin: string[];
  /** Points of the piece a `cut` removes, and the cut's name. */
  cut: { name: string; nodes: string[] };
}

/** A builder for a custom airframe: points and members by name. */
class Frame {
  points: CustomPoint[] = [];
  members: CustomMember[] = [];
  #has = new Set<string>();
  p(id: string, at: V3, mass: number, segment = 0): string {
    this.points.push({ id, at, mass, segment });
    return id;
  }
  m(a: string, b: string, area: number): void {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (a === b || this.#has.has(key)) return;
    this.#has.add(key);
    this.members.push({ a, b, area });
  }
  /** A box's 12 edges, its six faces' crossed diagonals; corners named `<c><f|r><t|b><l|r>`. */
  box(c: string, x0: number, x1: number, y0: number, y1: number, hw: number, mass: number, area: number, segment = 0): void {
    for (const [fx, x] of [['f', x1], ['r', x0]] as const) for (const [ty, y] of [['t', y1], ['b', y0]] as const) for (const [lz, z] of [['l', -hw], ['r', hw]] as const) this.p(`${c}${fx}${ty}${lz}`, [x, y, z], mass, segment);
    const k = (f: string, t: string, l: string) => `${c}${f}${t}${l}`;
    const all: [string, string, string][] = [];
    for (const f of 'fr') for (const t of 'tb') for (const l of 'lr') all.push([f, t, l]);
    for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) {
      const same = (a[0] === b[0] ? 1 : 0) + (a[1] === b[1] ? 1 : 0) + (a[2] === b[2] ? 1 : 0);
      if (same >= 1) this.m(k(...a), k(...b), area); // edges and face diagonals; no body diagonals
    }
  }
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.sqrt(dot(a, a));
const unit = (a: V3): V3 => mul(a, 1 / len(a));
const at = (p: Float64Array, i: number): V3 => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];

const AL = 'aluminium' as const;

/** The single-rotor helicopter, about 1,000 kg: cabin, skids, a mast, a tail boom and a tail rotor. */
function singleAirframe(): Airframe {
  const f = new Frame();
  const A = 0.0006;
  f.box('c', -1.4, 1.4, 0.5, 1.9, 0.7, 70, A);
  f.p('nose', [2.2, 1.0, 0], 95);
  for (const c of ['cftl', 'cftr', 'cfbl', 'cfbr']) f.m('nose', c, A);
  // Skids: two rails, each foot braced to three cabin corners.
  f.p('slf', [1.6, 0, -0.9], 12);
  f.p('slr', [-1.4, 0, -0.9], 12);
  f.p('srf', [1.6, 0, 0.9], 12);
  f.p('srr', [-1.4, 0, 0.9], 12);
  f.m('slf', 'slr', A);
  f.m('srf', 'srr', A);
  f.m('slf', 'srf', A);
  f.m('slr', 'srr', A);
  for (const [foot, a, b, c] of [['slf', 'cfbl', 'crbl', 'cfbr'], ['slr', 'crbl', 'cfbl', 'crbr'], ['srf', 'cfbr', 'crbr', 'cfbl'], ['srr', 'crbr', 'cfbr', 'crbl']] as const) {
    f.m(foot, a, A);
    f.m(foot, b, A);
    f.m(foot, c, A);
  }
  // The tail boom: four triangular stations tapering aft; the aft two and the tail rotor are what a cut removes.
  const stations = [-2.8, -4.2, -5.6, -6.8];
  const B = 0.0003;
  const st = (k: number, s: string) => `b${k}${s}`;
  for (const [k, x] of stations.entries()) {
    const t = k / (stations.length - 1);
    const yT = 1.75 - 0.2 * t;
    const yB = 1.15 + 0.15 * t;
    const w = 0.35 - 0.22 * t;
    f.p(st(k, 'l'), [x, yT, -w], 10);
    f.p(st(k, 'r'), [x, yT, w], 10);
    f.p(st(k, 'b'), [x, yB, 0], 10);
    f.m(st(k, 'l'), st(k, 'r'), B);
    f.m(st(k, 'r'), st(k, 'b'), B);
    f.m(st(k, 'b'), st(k, 'l'), B);
    if (k > 0) {
      for (const s of 'lrb') f.m(st(k - 1, s), st(k, s), B);
      f.m(st(k - 1, 'l'), st(k, 'r'), B);
      f.m(st(k - 1, 'r'), st(k, 'b'), B);
      f.m(st(k - 1, 'b'), st(k, 'l'), B);
    }
  }
  for (const [c, s] of [['crtl', 'l'], ['crtr', 'r'], ['crbl', 'b'], ['crbr', 'b'], ['crtl', 'b'], ['crtr', 'b'], ['crbl', 'l'], ['crbr', 'r'], ['crtl', 'r']] as const) f.m(c, st(0, s), A);
  // The tail rotor gearbox and its thrust line, pushing +z (to the right) against the main rotor's torque.
  // A short shaft across the boom's tip, each end braced to the last two stations so it cannot fold.
  f.p('tt', [-7.1, 1.4, -0.2], 15);
  f.p('th', [-7.1, 1.4, 0.2], 15);
  for (const s of 'lrb') {
    for (const k of [2, 3]) {
      f.m('tt', st(k, s), B);
      f.m('th', st(k, s), B);
    }
  }
  f.m('tt', 'th', B);
  // The mast last, right over the mass centre of everything else (a helicopter hangs under its rotor):
  // a top centre (the gearbox) and the hub (rotor head), a pyramid on the four top corners.
  const cg = massCentre(f.points);
  const top = ['cftl', 'cftr', 'crtr', 'crtl'];
  f.p('mb', [cg[0], 1.9, 0], 60);
  f.p('hub', [cg[0], 3.1, 0], 95);
  for (const c of top) {
    f.m('mb', c, A);
    f.m('hub', c, A);
  }
  f.m('mb', 'hub', A);
  const cabin = f.points.filter((p) => p.id.startsWith('c') && p.id.length === 4).map((p) => p.id);
  return {
    params: { material: AL, points: f.points, members: f.members, thrusters: [{ tail: 'mb', head: 'hub', maxThrust: 16000 }, { tail: 'tt', head: 'th', maxThrust: 1500 }] },
    rotors: [
      { name: 'main', tail: 'mb', head: 'hub', ref: 'cftr', feet: cabin, radius: 4, maxThrust: 16000, blades: 4, bladeMass: 18, sense: 1 },
      { name: 'tail', tail: 'tt', head: 'th', feet: [], radius: 0.7, maxThrust: 1500, blades: 2, bladeMass: 1, sense: 0 },
    ],
    cabin,
    cut: { name: 'tail boom', nodes: [st(2, 'l'), st(2, 'r'), st(2, 'b'), st(3, 'l'), st(3, 'r'), st(3, 'b'), 'tt', 'th'] },
  };
}

/** The mass centre of some points. */
function massCentre(points: readonly CustomPoint[]): V3 {
  let c: V3 = [0, 0, 0];
  let m = 0;
  for (const p of points) {
    c = add(c, mul(p.at as V3, p.mass));
    m += p.mass;
  }
  return mul(c, 1 / m);
}

/** The tandem, about 2,200 kg: a long cabin in three bays, a low front pylon and a tall rear one. */
function tandemAirframe(): Airframe {
  const f = new Frame();
  const A = 0.0008;
  const xs = [-4, -4 / 3, 4 / 3, 4];
  // Stations 0..3 along x, four corners each; names `k<i><t|b><l|r>`.
  for (const [i, x] of xs.entries()) for (const [ty, y] of [['t', 2.2], ['b', 0.5]] as const) for (const [lz, z] of [['l', -0.9], ['r', 0.9]] as const) f.p(`k${i}${ty}${lz}`, [x, y, z], 60);
  const ring = (i: number) => [`k${i}tl`, `k${i}tr`, `k${i}br`, `k${i}bl`];
  for (let i = 0; i < 4; i++) {
    const r = ring(i);
    for (let j = 0; j < 4; j++) f.m(r[j]!, r[(j + 1) % 4]!, A);
    f.m(r[0]!, r[2]!, A);
    f.m(r[1]!, r[3]!, A);
    if (i > 0) {
      const q = ring(i - 1);
      for (let j = 0; j < 4; j++) {
        f.m(q[j]!, r[j]!, A);
        f.m(q[j]!, r[(j + 1) % 4]!, A);
        f.m(q[(j + 1) % 4]!, r[j]!, A);
      }
    }
  }
  f.p('nose', [4.6, 1.2, 0], 40);
  for (const c of ring(3)) f.m('nose', c, A);
  // Four wheels' worth of skids: a foot under each end station corner.
  for (const [i, x] of [[0, -4], [3, 4]] as const) for (const [lz, z] of [['l', -1.1], ['r', 1.1]] as const) {
    const id = f.p(`g${i}${lz}`, [x, 0, z], 20);
    f.m(id, `k${i}b${lz}`, A);
    f.m(id, `k${i}b${lz === 'l' ? 'r' : 'l'}`, A);
    f.m(id, `k${i === 0 ? 1 : 2}b${lz}`, A);
  }
  // Pylons: front over bay 2 to 3, rear over bay 0 to 1, each a pyramid on its bay's top corners.
  const pylon = (name: string, x: number, hubY: number, bay: [number, number]): string[] => {
    const feet = [`k${bay[1]}tl`, `k${bay[1]}tr`, `k${bay[0]}tr`, `k${bay[0]}tl`];
    f.p(`${name}mb`, [x, 2.2, 0], 50);
    f.p(`${name}hub`, [x, hubY, 0], 150);
    for (const c of feet) {
      f.m(`${name}mb`, c, A);
      f.m(`${name}hub`, c, A);
    }
    f.m(`${name}mb`, `${name}hub`, A);
    return feet;
  };
  const front = pylon('f', 8 / 3, 3.1, [2, 3]);
  const rear = pylon('r', -8 / 3, 3.7, [0, 1]);
  const cabin = f.points.filter((p) => p.id.startsWith('k')).map((p) => p.id);
  return {
    params: { material: AL, points: f.points, members: f.members, thrusters: [{ tail: 'fmb', head: 'fhub', maxThrust: 17000 }, { tail: 'rmb', head: 'rhub', maxThrust: 17000 }] },
    rotors: [
      { name: 'front', tail: 'fmb', head: 'fhub', ref: 'k3tr', feet: front, radius: 4.5, maxThrust: 17000, blades: 3, bladeMass: 30, sense: 1 },
      { name: 'rear', tail: 'rmb', head: 'rhub', ref: 'k1tr', feet: rear, radius: 4.5, maxThrust: 17000, blades: 3, bladeMass: 30, sense: -1 },
    ],
    cabin,
    cut: { name: 'rear pylon', nodes: ['rmb', 'rhub'] },
  };
}

/** The craft file text for a helicopter of `kind`, standing on its skids at the origin. */
export function helicopterCraft(kind: HeliKind): string {
  const frame = kind === 'single' ? singleAirframe() : tandemAirframe();
  return JSON.stringify({ format: 'ribcage-craft', version: 5, root: 'airframe', place: { x: 0, y: 0.06, z: 0, yaw: 0, pitch: 0 }, parts: [{ id: 'airframe', type: 'custom', params: frame.params }], joins: [] });
}

/** A rotor once built: craft node and thruster numbers. */
interface Rotor {
  spec: RotorSpec;
  thruster: number;
  tail: number;
  head: number;
  ref: number;
  feet: number[];
  /** The spin: speed, power, blades on or gone. */
  spin: SpinningRotor;
  /** Whether the drive still reaches the rotor. */
  powered: boolean;
  /** Whether the rotor head is still joined to the cabin (its controls reach it). */
  attached: boolean;
  /** Twist from a strike still to give the airframe, N·m along the axis, and for how many more steps. */
  kick: number;
  kickSteps: number;
  /** Feet still joined to the cabin: the drive torque's couple acts on these. */
  liveFeet: number[];
  /** Craft nodes inside the blade circle at spawn (the head itself): never struck. */
  own: Set<number>;
}

/** Everything a run needs: the flight setup, the rotors and the node lists the controller reads. */
export interface Helicopter {
  kind: HeliKind;
  flight: Flight;
  rotors: Rotor[];
  cabin: number[];
  cut: number[];
  cutName: string;
  mass: number[];
  totalMass: number;
  terrain: Terrain;
  /** Each cabin node's spawn offset from the cabin centre (other nodes unset); `poseOf` reads the body axes from it. */
  spawn: V3[];
}

/** Drive torque of a rotor at thrust `t` and governed speed, N·m (induced part only). */
export function rotorTorque(radius: number, t: number): number {
  const s = new SpinningRotor({ radius, blades: 1, bladeMass: 1, maxThrust: Math.max(1, t), sense: 1 });
  return s.induced(t, RHO, s.omega0);
}

/** The setup: flat ground, the airframe, the gimbals. */
export function prepareHelicopter(kind: HeliKind): Helicopter {
  const frame = kind === 'single' ? singleAirframe() : tandemAirframe();
  const terrain = flatTerrain(81, 81, -40, -40, 1);
  const flight = prepareFlight(helicopterCraft(kind), terrain, { rigid: false });
  const craft = flight.loaded.craft;
  const nodes = partNodes(craft, 'airframe');
  const ids = new Map(frame.params.points.map((p, i) => [p.id, nodes[i]!]));
  const node = (id: string) => {
    const n = ids.get(id);
    if (n === undefined) throw new Error(`no point ${id}`);
    return n;
  };
  const rotors: Rotor[] = frame.rotors.map((spec, t) => ({ spec, thruster: t, tail: node(spec.tail), head: node(spec.head), ref: spec.ref ? node(spec.ref) : -1, feet: spec.feet.map(node), spin: new SpinningRotor({ radius: spec.radius, blades: spec.blades, bladeMass: spec.bladeMass, maxThrust: spec.maxThrust, sense: spec.sense }), powered: true, attached: true, kick: 0, kickSteps: 0, liveFeet: spec.feet.map(node), own: new Set<number>() }));
  for (const r of rotors) if (r.ref >= 0) flight.setup.setupGimbal(r.thruster, CYCLIC_LIMIT, CYCLIC_RATE, r.ref);
  const mass = craft.nodes.map((n) => n.mass);
  return { kind, flight, rotors, cabin: frame.cabin.map(node), cut: frame.cut.nodes.map(node), cutName: frame.cut.name, mass, totalMass: mass.reduce((a, b) => a + b, 0), terrain, spawn: [] };
}


/** The cabin's state: centre, body axes, heading. */
export interface HeliPose {
  centre: V3;
  fwd: V3;
  up: V3;
  right: V3;
  /** Tilt of the body's up from vertical, radians. */
  tilt: number;
  /** Heading, radians about +y (0 facing +x). */
  heading: number;
}

/** Reads the cabin's pose from positions: the mass centre of the cabin points, and axes from its corners. */
export function poseOf(h: Helicopter, pos: Float64Array): HeliPose {
  let c: V3 = [0, 0, 0];
  let m = 0;
  for (const i of h.cabin) {
    c = add(c, mul(at(pos, i), h.mass[i]!));
    m += h.mass[i]!;
  }
  c = mul(c, 1 / m);
  // Axes from the cabin's spawn layout: front minus rear, top minus bottom, read from the initial frame.
  let f: V3 = [0, 0, 0];
  let u: V3 = [0, 0, 0];
  for (const i of h.cabin) {
    const d = sub(at(pos, i), c);
    const s0 = h.spawn[i]!;
    f = add(f, mul(d, s0[0]));
    u = add(u, mul(d, s0[1]));
  }
  const fwd = unit(f);
  let up = sub(u, mul(fwd, dot(u, fwd)));
  up = unit(up);
  const right = cross(fwd, up);
  return { centre: c, fwd, up, right, tilt: Math.acos(Math.max(-1, Math.min(1, up[1]))), heading: Math.atan2(-fwd[2], fwd[0]) };
}

/** Sets each cabin node's spawn offset, which `poseOf` uses to find the body axes. */
function recordSpawn(h: Helicopter, pos: Float64Array): void {
  h.spawn = [];
  let c: V3 = [0, 0, 0];
  let m = 0;
  for (const i of h.cabin) {
    c = add(c, mul(at(pos, i), h.mass[i]!));
    m += h.mass[i]!;
  }
  c = mul(c, 1 / m);
  for (const i of h.cabin) h.spawn[i] = sub(at(pos, i), c);
}

/** Whether node `goal` is still joined to the cabin by unbroken beams. */
function joined(h: Helicopter, broken: ReadonlySet<number>, goal: number): boolean {
  const craft = h.flight.loaded.craft;
  const next: number[][] = Array.from({ length: craft.nodes.length }, () => []);
  for (const [i, b] of craft.beams.entries()) {
    if (broken.has(i)) continue;
    next[b.a]!.push(b.b);
    next[b.b]!.push(b.a);
  }
  const seen = new Uint8Array(craft.nodes.length);
  const stack = [...h.cabin];
  for (const s of stack) seen[s] = 1;
  while (stack.length > 0) {
    const a = stack.pop()!;
    if (a === goal) return true;
    for (const b of next[a]!) if (!seen[b]) {
      seen[b] = 1;
      stack.push(b);
    }
  }
  return false;
}

/** The hover controller's gains **[assumption, tuned in ER 039]**: natural frequencies (rad/s) and damping ratio. */
const W_ALT = 1.2;
const W_POS = 0.6;
const W_ATT = 3.5;
const W_YAW = 2.5;
const ZETA = 0.9;
/** The most the position loop may lean the craft, radians. */
const MAX_LEAN = 0.25;

/**
 * The hover controller: holds a height, the spawn spot and the spawn heading. Reads positions after a
 * step and writes throttles, gimbals and the drive torques' couples for the next. It knows the
 * airframe's layout (which rotor does what) but never the damage: after a cut it keeps flying as
 * if nothing happened, as a pilot's hands would for the first second.
 */
export class HoverController {
  readonly h: Helicopter;
  #prev: HeliPose | null = null;
  #home: V3;
  #fwd0: V3;
  #inertia: V3;
  /** Height target, metres; it climbs from the skids to `HOVER_HEIGHT` over the first seconds. */
  target: number;
  /** Largest share of a control at its stop on the last step (1 means saturated). */
  saturation = 0;
  /** Loops switched off for probing: no cyclic, no yaw control, no drive torque, no tail rotor. */
  off: { cyclic?: boolean; yaw?: boolean; torque?: boolean; tail?: boolean } = {};

  constructor(h: Helicopter, pos: Float64Array) {
    this.h = h;
    recordSpawn(h, pos);
    const p = poseOf(h, pos);
    this.#home = p.centre;
    this.#fwd0 = p.fwd;
    this.target = p.centre[1];
    // Inertia about the body's roll (x), yaw (y) and pitch (z) axes through the centre, kg·m².
    const I: V3 = [0, 0, 0];
    for (let i = 0; i < h.mass.length; i++) {
      const d = sub(at(pos, i), p.centre);
      I[0] += h.mass[i]! * (d[1] * d[1] + d[2] * d[2]);
      I[1] += h.mass[i]! * (d[0] * d[0] + d[2] * d[2]);
      I[2] += h.mass[i]! * (d[0] * d[0] + d[1] * d[1]);
    }
    this.#inertia = I;
  }

  commands(pos: Float64Array, batch: CommandBatch, step: number): void {
    const h = this.h;
    const p = poseOf(h, pos);
    const prev = this.#prev ?? p;
    this.#prev = p;
    const vel = mul(sub(p.centre, prev.centre), 1 / DT);
    const dUp = mul(sub(p.up, prev.up), 1 / DT);
    // Body angular velocity from how the axes move: w = up x dUp (roll, pitch) and the yaw from fwd.
    const wTilt = cross(p.up, dUp);
    // Yaw from vectors, no trigonometry: the turn of the forward axis about the up axis.
    const yawRate = dot(cross(prev.fwd, p.fwd), p.up) / DT;
    const climb = Math.min(HOVER_HEIGHT + this.#home[1], this.#home[1] + (step * DT * HOVER_HEIGHT) / 4);
    this.target = climb;
    // Height: wanted vertical acceleration.
    const az = W_ALT * W_ALT * (this.target - p.centre[1]) - 2 * ZETA * W_ALT * vel[1];
    // Position: wanted horizontal acceleration, turned into a wanted up direction.
    const ax = W_POS * W_POS * (this.#home[0] - p.centre[0]) - 2 * ZETA * W_POS * vel[0];
    const azz = W_POS * W_POS * (this.#home[2] - p.centre[2]) - 2 * ZETA * W_POS * vel[2];
    const lean = Math.sqrt(ax * ax + azz * azz) / G;
    const s = lean > MAX_LEAN ? MAX_LEAN / lean : 1;
    const upWant = unit([ax * s, G, azz * s]);
    // Upset (on its side or over): the pilot drops the collective; the engine keeps the blades turning.
    const upset = p.up[1] < UPSET_UP;
    const thrust = upset ? 0 : (h.totalMass * (G + az)) / Math.max(0.5, p.up[1]);
    // Attitude: a wanted moment about the tilt axis (world frame), from the error and the rate.
    const err = cross(p.up, upWant);
    const Iroll = this.#inertia[0];
    const Ipitch = this.#inertia[2];
    const eRoll = dot(err, p.fwd);
    const ePitch = dot(err, p.right);
    const rRoll = dot(wTilt, p.fwd);
    const rPitch = dot(wTilt, p.right);
    const mRoll = Iroll * (W_ATT * W_ATT * eRoll - 2 * ZETA * W_ATT * rRoll);
    const mPitch = Ipitch * (W_ATT * W_ATT * ePitch - 2 * ZETA * W_ATT * rPitch);
    // The heading error as 2 tan(e/2) = 2 sin e / (1 + cos e): the angle when small, growing
    // steadily with it, and capped, so no arctangent is needed in the control path.
    const sinE = dot(cross(p.fwd, this.#fwd0), p.up);
    const cosE = dot(p.fwd, this.#fwd0);
    const yawErr = Math.max(-2, Math.min(2, (2 * sinE) / Math.max(0.5, 1 + cosE)));
    const mYaw = this.off.yaw ? 0 : this.#inertia[1] * (W_YAW * W_YAW * yawErr - 2 * ZETA * W_YAW * yawRate);
    let sat = 0;
    const clamp01 = (v: number) => {
      const c = Math.max(0, Math.min(1, v));
      if (c !== v) sat = 1;
      return c;
    };
    const clampCyc = (v: number) => {
      const c = Math.max(-CYCLIC_LIMIT, Math.min(CYCLIC_LIMIT, v));
      if (c !== v) sat = 1;
      return c;
    };
    if (h.kind === 'single') {
      const [main, tail] = h.rotors as [Rotor, Rotor];
      this.#drive(batch, main, clamp01(thrust / main.spec.maxThrust), pos, p, mRoll, mPitch, clampCyc);
      // The tail rotor: cancel the main rotor's motor torque, plus the yaw moment wanted.
      const arm = len(sub(at(pos, tail.head), p.centre));
      const q = this.off.torque ? 0 : main.spin.motorTorque;
      const want = upset || this.off.tail ? 0 : clamp01((q + mYaw) / arm / tail.spec.maxThrust);
      tail.spin.powered = tail.powered;
      batch.setThrottle(tail.thruster, tail.spin.deliver(want * tail.spec.maxThrust, RHO, DT) / tail.spec.maxThrust);
    } else {
      const [front, rear] = h.rotors as [Rotor, Rotor];
      // Pitch from differential collective, roll from common lateral cyclic, yaw from differential lateral cyclic.
      const armF = dot(sub(at(pos, front.head), p.centre), p.fwd);
      const armR = -dot(sub(at(pos, rear.head), p.centre), p.fwd);
      // right = fwd x up, so extra thrust ahead of the centre is a moment about +right (nose up).
      const dT = mPitch / (armF + armR);
      const tF = thrust * (armR / (armF + armR)) + dT;
      const tR = thrust * (armF / (armF + armR)) - dT;
      const yawShare = mYaw / (armF + armR);
      this.#drive(batch, front, clamp01(tF / front.spec.maxThrust), pos, p, mRoll / 2, 0, clampCyc, -yawShare);
      this.#drive(batch, rear, clamp01(tR / rear.spec.maxThrust), pos, p, mRoll / 2, 0, clampCyc, yawShare);
    }
    this.saturation = sat;
  }

  /**
   * Sets one rotor: throttle, cyclic for a wanted roll and pitch moment plus a direct lateral force
   * `side` (newtons along the body's right), and the drive torque's couple on its feet.
   */
  #drive(batch: CommandBatch, r: Rotor, throttle: number, pos: Float64Array, p: HeliPose, mRoll: number, mPitch: number, clampCyc: (v: number) => number, side = 0): void {
    r.spin.powered = r.powered;
    // A rotor torn from the cabin has lost its controls: its blades go flat, no collective, no cyclic.
    const T = r.spin.deliver(r.attached ? throttle * r.spec.maxThrust : 0, RHO, DT);
    batch.setThrottle(r.thruster, T / r.spec.maxThrust);
    const hub = at(pos, r.head);
    const base = at(pos, r.tail);
    const z = unit(sub(hub, base));
    const height = Math.max(0.3, dot(sub(hub, p.centre), p.up));
    // Moment M = (r x L): L = (M x up) / height gives it; M = mRoll fwd + mPitch right.
    const M = add(mul(p.fwd, mRoll), mul(p.right, mPitch));
    let L = mul(cross(M, p.up), 1 / height);
    L = add(L, mul(p.right, side));
    if (r.ref >= 0 && T > 1 && r.attached && !this.off.cyclic) {
      const want = mul(L, 1 / T);
      const d = sub(at(pos, r.ref), base);
      const x = unit(sub(d, mul(z, dot(d, z))));
      const y = cross(z, x);
      batch.setGimbal(r.thruster, clampCyc(-dot(want, y)), clampCyc(dot(want, x)));
    }
    // The drive torque's reaction on the airframe: a couple about the mast, −sense × Q.
    const feet = r.liveFeet;
    let kick = 0;
    if (r.kickSteps > 0) {
      kick = r.kick;
      r.kickSteps--;
    }
    if (r.spec.sense !== 0 && feet.length > 1 && (r.spin.motorTorque !== 0 || kick !== 0) && !this.off.torque) {
      const Q = -r.spin.motorTorque + kick;
      let c: V3 = [0, 0, 0];
      for (const f of feet) c = add(c, at(pos, f));
      c = mul(c, 1 / feet.length);
      const rr: V3[] = feet.map((f) => {
        const d = sub(at(pos, f), c);
        return sub(d, mul(z, dot(d, z)));
      });
      const sum = rr.reduce((a, d) => a + dot(d, d), 0);
      // F_i = Q (z x r_i) / Σ|r|²: sums to zero, moment Σ r_i x F_i = Q z.
      for (const [k, f] of feet.entries()) {
        const F = mul(cross(z, rr[k]!), Q / sum);
        batch.addForce(f, F[0], F[1], F[2]);
      }
    }
  }
}

/** What a run did. */
export interface HeliRun {
  kind: HeliKind;
  /** Step the cut was made at, or −1. */
  cutStep: number;
  /** Per second: height, tilt (deg), heading change from spawn (deg), yaw rate (deg/s), distance from home (m). */
  track: { t: number; height: number; tiltDeg: number; headingDeg: number; yawRateDeg: number; drift: number }[];
  /** Over the steady hover before any cut (from 6 s): largest tilt, heading error (deg) and drift (m). */
  hover: { maxTiltDeg: number; maxHeadingDeg: number; maxDrift: number; minHeight: number; maxHeight: number };
  /**
   * After the cut (or over the second half with none): largest tilt (deg) and yaw rate (deg/s),
   * the net turn (deg), and the lowest and final heights above the spawn (m).
   */
  after: { maxTiltDeg: number; maxYawRateDeg: number; turnedDeg: number; minHeight: number; endHeight: number };
  breaks: number;
  /** Each rotor's spin at the end as a share of its governed speed (0 once shattered). */
  spin: number[];
  /** Every blade strike: which rotor, when (s), whether it shattered. */
  strikes: { rotor: string; t: number; shattered: boolean }[];
  /** Farthest blade piece from the cabin at the end, horizontal metres (0 with none). */
  farthestPiece: number;
  hash: bigint;
  recording: Recording;
}

export interface HeliOptions {
  /** Seconds to fly. */
  seconds?: number;
  /** When to cut the tail boom (single) or the rear pylon (tandem), seconds; none to fly whole. */
  cutAt?: number;
  /** Called once per simulated second. */
  onSecond?: (s: number) => void;
  /** Loops to switch off, for probing (`HoverController.off`). */
  off?: HoverController['off'];
  /**
   * What happens at `cutAt`: `'cut'` (default) breaks every beam into the cut set, so the tail
   * boom or the rear pylon falls away; `'drive'` leaves the structure whole and stops the second
   * rotor's drive (a tail rotor shaft failure on the single, a rear rotor failure on the tandem).
   */
  loss?: 'cut' | 'drive';
}

/** A node a scene adds beside the helicopter: its mass and radius, and the area the rotor wash pushes (0 for none). */
export interface HeliBody {
  node: number;
  mass: number;
  radius: number;
  area: number;
}

/** What a scene added: every node it made, whether everything collides, and commands for each step. */
export interface HeliScene {
  bodies: HeliBody[];
  /** Make every node (craft and scene) a collision surface, so the craft can hit what stands round it. */
  collide?: boolean;
  script?: (step: number, batch: CommandBatch) => void;
}

/** Adds a scene's things to the setup after the craft; `first` is where its numbering starts. */
export type HeliSceneBuilder = (batch: CommandBatch, first: { node: number; segment: number; joint: number; character: number }) => HeliScene;

/**
 * A helicopter flight one step at a time, for a page or a run: the world, the recorder and the
 * hover controller. `cut()` and `stopDrive()` take effect on the next step, so a page can call them
 * from a key press and stay deterministic in steps.
 */
export class HeliSim {
  readonly h: Helicopter;
  readonly world: World;
  readonly ctl: HoverController;
  readonly home: HeliPose;
  readonly broken = new Set<number>();
  pos: Float64Array;
  tick = 0;
  breaks = 0;
  /** Step the cut or drive loss was made at, or −1. */
  lossStep = -1;
  /** Positions a step earlier, for velocities. */
  prev: Float64Array;
  /** Every node's mass and radius, the craft's then the blade pieces'. */
  readonly mass: number[];
  readonly radius: number[];
  /** Blade pieces thrown off shattered rotors, and every strike, with the step it happened at. */
  readonly pieces: BladePiece[] = [];
  readonly strikes: (StrikeResult & { rotor: string; step: number })[] = [];
  /** Nodes the blades may hit; the craft's own when built, then anything a scene adds. */
  readonly targets: number[] = [];
  #rec: Recorder;
  #cutPending = false;
  #drivePending = false;
  #driveLost = false;

  /** What the scene added, if anything; the wash pushes its bodies. */
  readonly scene: HeliScene | null;
  readonly receivers = new Map<number, number>();
  /** Wash force each rotor gave on the last step, N. */
  washForce: number[] = [];

  constructor(core: Core, kind: HeliKind, off?: HoverController['off'], scene?: HeliSceneBuilder) {
    this.h = prepareHelicopter(kind);
    const craftNodes = this.h.flight.loaded.craft.nodes.length;
    if (scene && this.h.flight.segmentOf !== null) throw new Error('a helicopter scene expects a craft with no segment commands');
    this.scene = scene ? scene(this.h.flight.setup, { node: craftNodes, segment: 0, joint: 0, character: 0 }) : null;
    if (this.scene?.collide) {
      const total = Math.max(craftNodes, ...this.scene.bodies.map((b) => b.node + 1));
      this.h.flight.setup.setContact(0.9, 2);
      this.h.flight.setup.allCollide('nodes', Array.from({ length: total }, () => true));
    }
    this.world = new World(core);
    this.#rec = new Recorder(this.world);
    const setup = this.#rec.setup(this.h.flight.setup);
    if (setup.rejected > 0) {
      this.world.free();
      throw new Error(`${setup.rejected} setup records refused`);
    }
    this.pos = this.world.positions();
    this.prev = this.pos;
    const craft = this.h.flight.loaded.craft;
    this.mass = craft.nodes.map((n) => n.mass);
    this.radius = craft.nodes.map((n) => n.radius);
    for (let i = 0; i < craft.nodes.length; i++) this.targets.push(i);
    for (const b of this.scene?.bodies ?? []) {
      this.mass[b.node] = b.mass;
      this.radius[b.node] = b.radius;
      this.targets.push(b.node);
      if (b.area > 0) this.receivers.set(b.node, b.area);
    }
    // A rotor never strikes its own head: whatever sits in its circle at spawn.
    for (const r of this.h.rotors) {
      r.own.add(r.head);
      r.own.add(r.tail);
      for (const hit of findHits(this.frameOf(r), r.spec.radius, this.pos, this.radius, this.targets, () => -1e9)) r.own.add(hit.node);
    }
    this.ctl = new HoverController(this.h, this.pos);
    if (off) this.ctl.off = off;
    this.home = poseOf(this.h, this.pos);
  }

  /** The rotor a drive loss stops: the single's tail rotor, the tandem's rear rotor. */
  get failing(): Rotor {
    return this.h.rotors[1]!;
  }

  /** Ground height under a point. */
  ground = (x: number, z: number): number => heightAt(this.h.terrain, x, z);

  /** Where a rotor's hub is, which way it thrusts and how fast the hub moves. */
  frameOf(r: Rotor): RotorFrame {
    const hub = at(this.pos, r.head);
    const was = at(this.prev, r.head);
    return { hub, axis: unit(sub(hub, at(this.pos, r.tail))), vel: mul(sub(hub, was), 1 / DT) };
  }

  /** Node velocities from the last two position reads. */
  velocities(): Float64Array {
    const v = new Float64Array(this.pos.length);
    const n = Math.min(this.pos.length, this.prev.length);
    for (let i = 0; i < n; i++) v[i] = (this.pos[i]! - this.prev[i]!) / DT;
    return v;
  }

  /** Checks each spinning rotor's blades against the ground and the targets; a strike's commands go in `batch`. */
  #strikes(batch: CommandBatch): void {
    let vel: Float64Array | null = null;
    const w = { nextNode: this.world.nodeCount, nextBeam: this.world.beamCount };
    for (const r of this.h.rotors) {
      if (!r.spin.intact) continue;
      const f = this.frameOf(r);
      const hits = findHits(f, r.spec.radius, this.pos, this.radius, this.targets.filter((n) => !r.own.has(n)), this.ground);
      if (hits.length === 0) continue;
      vel ??= this.velocities();
      const res = strike(r.spin, f, hits, r.head, { pos: this.pos, vel, mass: this.mass, nextNode: w.nextNode, nextBeam: w.nextBeam, ground: this.ground, dt: DT }, batch);
      if (!res) continue;
      this.strikes.push({ ...res, rotor: r.spec.name, step: this.tick });
      if (res.shattered) {
        // A rotor still on its mast twists the airframe as its blades stop; a torn-off one has nothing to twist.
        r.kickSteps = r.attached ? Math.round(KICK_SECONDS / DT) : 0;
        r.kick = res.kick / (r.kickSteps * DT);
        const left = Math.max(0.25 * this.mass[r.head]!, this.mass[r.head]! - r.spec.blades * r.spec.bladeMass);
        this.mass[r.head] = left;
        for (const piece of res.pieces) {
          this.pieces.push(piece);
          for (const n of piece.nodes) {
            this.mass[n] = r.spec.bladeMass / piece.nodes.length;
            this.radius[n] = 0.06;
          }
          w.nextNode += piece.nodes.length;
          w.nextBeam += piece.beams.length;
        }
      }
    }
  }

  /** Breaks every beam into the cut set on the next step: the tail boom or the rear pylon falls away. */
  cut(): void {
    this.#cutPending = true;
  }

  /** Stops the second rotor's drive on the next step and leaves the structure whole. */
  stopDrive(): void {
    this.#drivePending = true;
  }

  step(): void {
    const { h } = this;
    const batch = new CommandBatch();
    let changed = false;
    const cutBeams: number[] = [];
    if (this.#cutPending) {
      const cutSet = new Set(h.cut);
      for (const [i, b] of h.flight.loaded.craft.beams.entries()) {
        if (cutSet.has(b.a) !== cutSet.has(b.b) && !this.broken.has(i)) cutBeams.push(i);
      }
      for (const b of cutBeams) batch.breakBeam(b);
    }
    this.#strikes(batch);
    this.scene?.script?.(this.tick, batch);
    if (this.receivers.size > 0) {
      const vel = this.velocities();
      const skip = new Set<number>();
      this.washForce = h.rotors.map((r) => (r.spin.intact ? blow(r.spin, this.frameOf(r), RHO, this.receivers, skip, this.pos, vel, this.ground, batch) : 0));
    }
    this.ctl.commands(this.pos, batch, this.tick);
    this.#rec.step(batch);
    if (this.#cutPending || this.#drivePending) {
      if (this.lossStep < 0) this.lossStep = this.tick;
      changed = true;
    }
    for (const b of cutBeams) this.broken.add(b);
    if (this.#drivePending) this.#driveLost = true;
    this.#cutPending = this.#drivePending = false;
    for (const e of this.world.events()) if (e.kind === EVENT_BREAK) {
      this.breaks++;
      this.broken.add(e.index);
      changed = true;
    }
    if (changed) for (const r of h.rotors) {
      r.attached = joined(h, this.broken, r.head);
      r.powered = r.attached && !(this.#driveLost && r === this.failing);
      r.liveFeet = r.feet.filter((f) => joined(h, this.broken, f));
    }
    this.prev = this.pos;
    this.pos = this.world.positions();
    this.tick++;
  }

  /** The recording so far; ends the recorder. */
  finish(): Recording {
    return this.#rec.finish();
  }

  free(): void {
    this.world.free();
  }
}

/** Flies a helicopter: lift off, hover, and (with `cutAt`) lose the tail or a rotor. */
export function runHelicopter(core: Core, kind: HeliKind, opts: HeliOptions = {}): HeliRun {
  const seconds = opts.seconds ?? 14;
  const sim = new HeliSim(core, kind, opts.off);
  const { h, home } = sim;
  try {
    const cutStep = opts.cutAt === undefined ? -1 : Math.round(opts.cutAt * 60);
    const drive = opts.loss === 'drive';
    const track: HeliRun['track'] = [];
    const hover = { maxTiltDeg: 0, maxHeadingDeg: 0, maxDrift: 0, minHeight: Infinity, maxHeight: -Infinity };
    const after = { maxTiltDeg: 0, maxYawRateDeg: 0, turnedDeg: 0, minHeight: Infinity, endHeight: 0 };
    const deg = 180 / Math.PI;
    let prevHeading = home.heading;
    let turned = 0;
    const steps = seconds * 60;
    for (let s = 0; s < steps; s++) {
      if (s === cutStep) {
        if (drive) sim.stopDrive();
        else sim.cut();
      }
      sim.step();
      const p = poseOf(h, sim.pos);
      let dh = p.heading - prevHeading;
      if (dh > Math.PI) dh -= 2 * Math.PI;
      if (dh < -Math.PI) dh += 2 * Math.PI;
      prevHeading = p.heading;
      const t = (s + 1) / 60;
      const height = p.centre[1] - home.centre[1];
      const drift = Math.hypot(p.centre[0] - home.centre[0], p.centre[2] - home.centre[2]);
      let headingErr = (p.heading - home.heading) * deg;
      if (headingErr > 180) headingErr -= 360;
      if (headingErr < -180) headingErr += 360;
      if (t >= 6 && (cutStep < 0 || s < cutStep)) {
        hover.maxTiltDeg = Math.max(hover.maxTiltDeg, p.tilt * deg);
        hover.maxHeadingDeg = Math.max(hover.maxHeadingDeg, Math.abs(headingErr));
        hover.maxDrift = Math.max(hover.maxDrift, drift);
        hover.minHeight = Math.min(hover.minHeight, height);
        hover.maxHeight = Math.max(hover.maxHeight, height);
      }
      const afterStart = cutStep >= 0 ? cutStep : steps / 2;
      if (s >= afterStart) {
        turned += dh;
        after.maxTiltDeg = Math.max(after.maxTiltDeg, p.tilt * deg);
        after.maxYawRateDeg = Math.max(after.maxYawRateDeg, (Math.abs(dh) / DT) * deg);
        after.turnedDeg = Math.abs(turned) * deg;
        after.minHeight = Math.min(after.minHeight, height);
      }
      after.endHeight = height;
      if ((s + 1) % 60 === 0) {
        track.push({ t, height, tiltDeg: p.tilt * deg, headingDeg: headingErr, yawRateDeg: (dh / DT) * deg, drift });
        opts.onSecond?.(t);
      }
    }
    const c = poseOf(h, sim.pos).centre;
    let farthestPiece = 0;
    for (const piece of sim.pieces) for (const n of piece.nodes) farthestPiece = Math.max(farthestPiece, Math.sqrt((sim.pos[3 * n]! - c[0]) ** 2 + (sim.pos[3 * n + 2]! - c[2]) ** 2));
    const spin = h.rotors.map((r) => r.spin.omega / r.spin.omega0);
    const strikes = sim.strikes.map((s) => ({ rotor: s.rotor, t: s.step / 60, shattered: s.shattered }));
    return { kind, cutStep, track, hover, after, breaks: sim.breaks, spin, strikes, farthestPiece, hash: sim.world.stateHash, recording: sim.finish() };
  } finally {
    sim.free();
  }
}
