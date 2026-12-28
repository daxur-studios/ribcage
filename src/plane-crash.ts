/**
 * Purpose: a twin-engined cargo plane 35 m long as about 50 joints and live beams, and the pilot that lands it, takes off and flies it into things.
 * Value: a plane that flies on its own wings and breaks by itself, at the scale of a megastructure.
 * Notes: weights, strengths and wing figures are assumed. The nose points along +x as built, and +z is to its right. The pilot reads where the runway is now, so a moving one is followed.
 */

import { atan2, hypot3 } from './det-math.ts';
import { scatter, strut, type Beam, type Structure, type Wing } from './mega-crash.ts';
import type { Touch } from './skins.ts';

export const SPAN = 40;
const MASS = 40_000;
/** Aluminium: `area` in m² of one beam, by what it is part of. */
const METAL = { young: 7e10, yield: 0.006, break: 0.02 };
const AREA = { body: 0.0022, wing: 0.0035, tail: 0.0015, leg: 0.004 } as const;
export type PlanePart = keyof typeof AREA;
/** Thrust of both engines, N, forward and in reverse. */
const THRUST = 2.2e5, REVERSE = 7e4;
/** Speed it lands and leaves at, m/s. */
export const APPROACH = 62;
const LEAVE = 58;
const G = 8.87;

export interface PlaneShape extends Structure {
  part: PlanePart[];
  wings: Wing[];
  touches: Touch[];
  /** Fuselage sections, nose first: lower left, upper left, upper right, lower right. */
  sections: [number, number, number, number][];
  nose: number;
  /** Per wing, left first: upper front, lower front, upper rear, lower rear halfway out, then the tip's front and rear. */
  spars: [number, number, number, number, number, number][];
  /** Tips of the tailplane (left front, left rear, right front, right rear) and of the fin (front, rear). */
  tail: [number, number, number, number];
  fin: [number, number];
  /** Nose wheel, left wheel, right wheel. */
  gear: [number, number, number];
  engines: [number, number];
}

/** Where the sections are along the fuselage, and their half width, floor and roof, m. */
const BODY = [[13, 1.7, 0.1, 3.4], [8, 1.9, 0, 3.8], [3, 1.9, 0, 3.8], [-1, 1.9, 0, 3.8], [-7, 1.9, 0.2, 3.8], [-12, 1.5, 1.2, 3.8], [-18, 0.7, 2.6, 3.8]] as const;

/** Elements of the wings, in this order. */
const PANEL = { leftIn: 0, leftOut: 1, rightIn: 2, rightOut: 3, tail: 4, fin: 5 } as const;

export function plane(): PlaneShape {
  const at: number[] = [], kg: number[] = [], beams: Beam[] = [], part: PlanePart[] = [];
  const node = (x: number, y: number, z: number, mass: number): number => { at.push(x, y, z); return kg.push(mass) - 1; };
  const nose = node(17, 1.4, 0, 400);
  const sections = BODY.map(([x, w, low, high], i) => {
    const m = [700, 1100, 1700, 1700, 1000, 450, 250][i]!;
    return [node(x, low, -w, m), node(x, high, -w, m), node(x, high, w, m), node(x, low, w, m)] as [number, number, number, number];
  });
  const spars = [-1, 1].map(s => [node(2.6, 3.7, 10 * s, 350), node(2.6, 2.2, 10 * s, 350), node(-1, 3.5, 10 * s, 350), node(-1, 2.2, 10 * s, 350), node(1.8, 3.6, 20 * s, 250), node(-0.6, 3.5, 20 * s, 250)] as PlaneShape['spars'][number]);
  const tail = [node(-15.5, 3.9, -7, 100), node(-18, 3.8, -7, 100), node(-15.5, 3.9, 7, 100), node(-18, 3.8, 7, 100)] as PlaneShape['tail'];
  const fin = [node(-16, 9.5, 0, 100), node(-19, 9.5, 0, 100)] as PlaneShape['fin'];
  const root = node(-16, 4.4, 0, 100);
  const gear = [node(11, -2.4, 0, 400), node(-1.6, -2.4, -3.6, 900), node(-1.6, -2.4, 3.6, 900)] as PlaneShape['gear'];
  const engines = [node(4.8, 1.6, -7, 2200), node(4.8, 1.6, 7, 2200)] as PlaneShape['engines'];

  const nodes = Float64Array.from(at), share = MASS / kg.reduce((a, b) => a + b, 0), mass = Float64Array.from(kg, m => m * share), known = new Set<string>();
  const beam = (a: number, b: number, kind: PlanePart): void => {
    const key = a < b ? `${a} ${b}` : `${b} ${a}`;
    if (known.has(key)) return;
    known.add(key);
    beams.push(strut(nodes, mass, a, b, AREA[kind], MODEL_OF.size, { ...METAL, weak: 0.85 + 0.3 * scatter(beams.length + 9000) }));
    part.push(kind);
  };
  for (const n of sections[0]!) beam(nose, n, 'body');
  sections.forEach((s, i) => {
    for (let k = 0; k < 4; k++) beam(s[k]!, s[(k + 1) % 4]!, 'body');
    beam(s[0], s[2], 'body'); beam(s[1], s[3], 'body');
    const next = sections[i + 1];
    if (next) for (let k = 0; k < 4; k++) { beam(s[k]!, next[k]!, 'body'); beam(s[k]!, next[(k + 1) % 4]!, 'body'); beam(s[(k + 1) % 4]!, next[k]!, 'body'); }
  });
  const [front, rear] = [sections[2]!, sections[3]!];
  spars.forEach(([uf, lf, ur, lr, tf, tr], side) => {
    // Root joints on this side: roof and floor.
    const [rf, ff, rr, fr] = side ? [front[2], front[3], rear[2], rear[3]] : [front[1], front[0], rear[1], rear[0]];
    for (const [a, b] of [[rf, uf], [ff, lf], [rr, ur], [fr, lr], [ff, uf], [rf, lf], [fr, ur], [rr, lr], [rf, ur], [rr, uf], [ff, lr], [fr, lf], [uf, lf], [ur, lr], [uf, ur], [lf, lr], [uf, lr], [uf, tf], [lf, tf], [ur, tr], [lr, tr], [tf, tr], [uf, tr], [ur, tf], [lf, tr]] as const) beam(a, b, 'wing');
    for (const n of [ff, rf, lf, uf, lr, fr]) beam(engines[side]!, n, 'wing');
  });
  const [last, before] = [sections[6]!, sections[5]!];
  [[tail[0], tail[1], 0, 1], [tail[2], tail[3], 3, 2]].forEach(([f, r, low, high]) => {
    for (const n of [before[high!]!, before[low!]!, last[high!]!, last[low!]!]) { beam(f!, n, 'tail'); beam(r!, n, 'tail'); }
    beam(f!, r!, 'tail');
  });
  for (const f of fin) for (const n of [before[1], before[2], last[1], last[2]]) beam(f, n, 'tail');
  for (const n of [before[1], before[2], last[1], last[2], ...fin]) beam(root, n, 'tail');
  beam(fin[0], fin[1], 'tail');
  for (const n of [sections[0]![0], sections[0]![3], sections[1]![0], sections[1]![3], sections[1]![1], sections[1]![2]]) beam(gear[0], n, 'leg');
  for (const [w, side] of [[gear[1], 0], [gear[2], 1]] as const) for (const n of side ? [front[3], rear[3], front[0], rear[0], front[2], rear[2]] : [front[0], rear[0], front[3], rear[3], front[1], rear[1]]) beam(w, n, 'leg');

  // Spans all run to the left, so that lift is up on both sides.
  const [l, r] = [spars[0]!, spars[1]!], blade = 0.55, wing = (frame: Wing['frame'], ahead: number[], behind: number[], area: number, aspect: number): Wing => ({
    frame, area, aspect, drag: 0.012, flap: blade,
    // The pull is a quarter of the way back.
    joints: [...ahead.map(n => [n, 0.75 / ahead.length] as const), ...behind.map(n => [n, 0.25 / behind.length] as const)],
  });
  const wings = [
    wing([rear[1], front[1], front[1], l[0]], [front[1], front[0], l[0], l[1]], [rear[1], rear[0], l[2], l[3]], 38, 10),
    wing([l[2], l[0], l[0], l[4]], [l[0], l[1], l[4]], [l[2], l[3], l[5]], 28, 10),
    wing([rear[2], front[2], r[0], front[2]], [front[2], front[3], r[0], r[1]], [rear[2], rear[3], r[2], r[3]], 38, 10),
    wing([r[2], r[0], r[4], r[0]], [r[0], r[1], r[4]], [r[2], r[3], r[5]], 28, 10),
    wing([last[1], before[1], tail[2], tail[0]], [tail[0], tail[2], before[1], before[2]], [tail[1], tail[3], last[1], last[2]], 34, 5),
    wing([fin[1], fin[0], root, fin[0]], [fin[0], before[1], before[2]], [fin[1], last[1], last[2]], 24, 2),
  ];
  const wheel = MASS * G / 2;
  const touches: Touch[] = nodes.length ? Array.from(kg, (_, n) => {
    const i = gear.indexOf(n);
    return i < 0 ? { joint: n, radius: 0.4 } : { joint: n, radius: 1.1, wheel: true, spring: (i ? wheel : wheel / 2) / 0.5, damp: (i ? wheel : wheel / 2) / 0.5 * 0.25 };
  }) : [];
  return { nodes, mass, beams, part, wings, touches, sections, nose, spars, tail, fin, gear, engines };
}
/** How many times smaller the engine's model is: that of what the plane flies with. */
export const MODEL_OF = { size: 9 };

/** `land`: on the runway. `leave`: take off from it. `ram`: straight at a point. */
export type Flight = { kind: 'land' | 'leave' } | { kind: 'ram'; at: () => readonly [number, number, number] };

/** The runway now: its near end, the way it runs and how it moves. */
export interface Strip { x: number; y: number; z: number; ahead: readonly [number, number, number]; long: number; rise: number }

const clamp = (v: number, most: number): number => Math.max(-most, Math.min(most, v));

/** Flies the plane by its controls alone. */
export class Pilot {
  readonly #shape: PlaneShape;
  readonly #first: number;
  flight: Flight;
  /** Throttle, 1 full forward to -1 full reverse, and the wheels' brakes, as grip along the runway. */
  throttle = 0; brake = 0.02;
  /** Radians at each wing element. */
  readonly flaps = new Float64Array(6);
  /** Its wheels have touched the runway. */
  down = false;
  speed = 0; pitch = 0; bank = 0; heading = 0;
  /** Heading and up of the fuselage. */
  ahead: [number, number, number] = [1, 0, 0];
  middle: [number, number, number] = [0, 0, 0];
  #was: { pitch: number; bank: number; heading: number; middle: [number, number, number] } | null = null;
  #hold = 0;
  #hit = false;
  #stopped = false;

  /** `first` is the number of the plane's first joint in the whole structure. */
  constructor(shape: PlaneShape, first: number, flight: Flight) { this.#shape = shape; this.#first = first; this.flight = flight; }

  #at(p: Float64Array, n: number, k: number): number { return p[(this.#first + n) * 3 + k]!; }

  /** Reads the plane and sets its controls for the next step. `wheels` is the load on its wheels, N; `touched`: another part of it touches something. */
  fly(p: Float64Array, dt: number, runway: Strip, wheels: number, touched: boolean): void {
    const s = this.#shape, mean = (ns: readonly number[], k: number): number => ns.reduce((sum, n) => sum + this.#at(p, n, k), 0) / ns.length;
    const [a, b] = [s.sections[1]!, s.sections[4]!], axis = [0, 1, 2].map(k => mean(a, k) - mean(b, k)), long = hypot3(axis[0]!, axis[1]!, axis[2]!) || 1;
    this.ahead = axis.map(v => v / long) as [number, number, number];
    this.middle = [0, 1, 2].map(k => mean([...s.sections[2]!, ...s.sections[3]!], k)) as [number, number, number];
    const [left, right] = [[s.sections[2]![0], s.sections[2]![1], s.sections[3]![0], s.sections[3]![1]], [s.sections[2]![2], s.sections[2]![3], s.sections[3]![2], s.sections[3]![3]]];
    const across = [0, 1, 2].map(k => mean(right, k) - mean(left, k)), flat = Math.sqrt(this.ahead[0] ** 2 + this.ahead[2] ** 2);
    this.pitch = atan2(this.ahead[1], flat);
    this.bank = atan2(-across[1]!, Math.sqrt(across[0]! ** 2 + across[2]! ** 2));
    this.heading = atan2(this.ahead[2], this.ahead[0]);
    const was = this.#was ?? { pitch: this.pitch, bank: this.bank, heading: this.heading, middle: this.middle };
    this.#was = { pitch: this.pitch, bank: this.bank, heading: this.heading, middle: this.middle };
    const v = [0, 1, 2].map(k => (this.middle[k]! - was.middle[k]!) / dt) as [number, number, number], q = (this.pitch - was.pitch) / dt, roll = (this.bank - was.bank) / dt, turn = clamp((this.heading - was.heading) / dt, 1);
    if (this.#first < 0 || was.middle === this.middle) { this.throttle = 0.4; return; }
    this.speed = hypot3(...v);
    const f = this.flight, on = wheels > 0;
    // Where it is over the runway, m: along it, above its wheels' height there, and to the right.
    const [rx, , rz] = runway.ahead, dx = this.middle[0] - runway.x, dz = this.middle[2] - runway.z, along = dx * rx + dz * rz, off = dz * rx - dx * rz;
    const height = this.middle[1] - (runway.y + runway.ahead[1] * Math.max(0, Math.min(runway.long, along))) - 5.4;
    let climb = 0, pitch = this.pitch, want = APPROACH, wing = 0.16;
    let aim = Math.atan2(rz, rx);
    this.brake = 0.02;
    if (f.kind === 'ram') {
      const t = f.at(), [x, y, z] = [t[0] - this.middle[0], t[1] - this.middle[1], t[2] - this.middle[2]], far = Math.max(60, Math.sqrt(x * x + z * z));
      aim = this.down ? this.heading : atan2(z, x);
      climb = clamp(this.speed * y / far, 15);
      want = 100; wing = 0;
      // What it hits stops its engines.
      if (far <= 60) this.down = true;
      this.#hit ||= touched;
    } else {
      // Steer back to the middle line.
      aim += clamp(-off * 0.006 - (v[2] * rx - v[0] * rz) * 0.008, 0.2);
      if (f.kind === 'land') {
        this.down ||= on;
        const slope = 0.055, over = slope * Math.max(0, 45 - along);
        climb = height < 7 && along > -90 ? -0.9 - 0.12 * Math.max(0, height) : clamp((over - height) * 0.35 - slope * this.speed, 7);
        climb += runway.rise + (along > 0 ? runway.ahead[1] * this.speed : 0);
        if (this.down) { this.#stopped ||= this.speed < 3; want = 0; wing = -0.25; this.brake = this.speed > 2 ? 0.45 : 0.6; }
      } else { want = 90; climb = this.speed > LEAVE ? 6 : 0; }
    }
    this.throttle = f.kind === 'land' && this.down ? (this.speed > 12 && !this.#stopped ? -1 : 0) : clamp(f.kind === 'leave' ? 1 : 0.45 + (want - this.speed) * 0.12, 1);
    if ((this.throttle < 0 && !this.down) || this.#hit) this.throttle = 0;
    // Climb sets the nose, the nose sets the tail.
    if (this.down && f.kind === 'land') pitch = 0;
    else if (f.kind === 'leave' && this.speed < LEAVE && !this.down) pitch = 0.02;
    else {
      this.#hold = clamp(this.#hold + (climb - v[1]) * dt * 0.012, 0.14);
      pitch = clamp(0.03 + this.#hold + (climb - v[1]) * 0.018, 0.2);
      if (f.kind === 'leave') this.down ||= !on && height > 6;
    }
    const lift = clamp((this.pitch - pitch) * 1.6 + q * 0.9, 0.4);
    const lean = this.down && f.kind === 'land' || on ? 0 : clamp(angle(aim - this.heading) * 1.2, 0.4), even = clamp((lean - this.bank) * 0.8 - roll * 0.5, 0.3);
    const yaw = clamp(on ? angle(aim - this.heading) * 2.5 - turn * 1.2 : -turn * 0.3, 0.4);
    // The left wing pulls up to bank right.
    this.flaps.set([wing + even * 0.4, wing + even, wing - even * 0.4, wing - even, lift, -yaw]);
  }

  /** Pushes of the engines, and of the steered nose wheel while it carries weight. */
  push(push: (joint: number, x: number, y: number, z: number) => void, whole: (engine: number) => boolean): void {
    const force = (this.throttle >= 0 ? THRUST : REVERSE) * this.throttle / 2;
    if (force) this.#shape.engines.forEach((n, i) => { if (whole(i)) push(this.#first + n, force * this.ahead[0], force * this.ahead[1], force * this.ahead[2]); });
  }
}

const angle = (v: number): number => v > Math.PI ? v - 2 * Math.PI : v < -Math.PI ? v + 2 * Math.PI : v;
export { PANEL };
