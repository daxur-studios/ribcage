/**
 * Purpose: what is inside a vessel: cargo, tanks, people and air, in rooms whose corners are joints of its hull.
 * Value: one interior for every vessel. A thing is only weight on the hull until its fixing gives way, its wall
 * tears or a blast reaches it; then, in that room alone, it moves, hits the walls and leaves through a real opening.
 * Notes: SI units. Rooms are convex, and loose things are balls that touch walls and each other but not the outside
 * of the hull. Air carries things but does not push the hull (pressure-hull.ts does that for a single compartment).
 * Shaking is judged at the middle of a room, so a large room that spins needs cutting into smaller ones.
 */

import { hypot3 } from './det-math.ts';
import { Port, Room as Gas, transfer } from './gas.ts';
import { scatter } from './mega-crash.ts';

export const OUTSIDE = -1;
export type Kind = 'solid' | 'liquid' | 'person';

/** A flat wall between joints, in order round its edge. `to`: the room behind it, or OUTSIDE. */
export interface Wall { joints: readonly number[]; to: number }
export interface RoomPlan {
  /** The corners, which carry the weight of what is inside. */
  joints: readonly number[];
  walls: readonly Wall[];
  /** Air inside at the start, Pa. */
  pressure?: number;
}
export interface Thing {
  room: number;
  /** Where it is fixed, as the hull was built, m. */
  x: number; y: number; z: number;
  kg: number; radius: number; kind: Kind;
  /** The acceleration its fixing, or its tank, can hold, m/s². */
  grip: number;
  /** For the host's own use. */
  tag?: number;
}
/** The hull this step. `push` takes a momentum, kg m/s. */
export interface Hull {
  pos: Float64Array; was: Float64Array; dt: number;
  gravity: number; outsidePa: number;
  push(joint: number, x: number, y: number, z: number): void;
}
/** What a thing has been through: the hardest it was shaken, m/s², and seconds without enough air to breathe. */
export interface Harm { peak: number; airless: number }
/** Something that has left the vessel. */
export interface Gone { at: number[]; speed: number[]; kg: number; radius: number; kind: Kind; tag: number; harm: Harm }

/** A thing aboard. */
export interface Body {
  room: number; kg: number; radius: number; kind: Kind; tag: number;
  /** Moving by itself. Only then are `at` (m) and `speed` (m/s) kept up; see `where`. */
  loose: boolean;
  at: number[]; speed: number[];
  grip: number; harm: Harm;
  /** Its place from the middle of the room as built, the wall it hangs on, and seconds it has lain still. */
  place: number[]; wall: number; calm: number;
}

interface Side {
  joints: readonly number[]; to: number; torn: boolean;
  /** Area as built and now, m². */
  whole: number; area: number;
  /** Middle, outward direction and speed, this step. */
  c: number[]; n: number[]; v: number[];
  /** The hole, shared by both rooms, and 1 if it counts air out of this room, -1 if into it. */
  port: Port | null; sign: number;
}
interface Space {
  joints: readonly number[]; walls: Side[]; gas: Gas;
  lost: boolean; torn: boolean; awake: number;
  /** How a place in the room blends its joints: three numbers for each. */
  blend: Float64Array;
  /** Speed, and what a thing fixed here feels, m/s². */
  v: number[]; felt: number[]; fresh: boolean;
  harm: Harm;
  /** The least grip of anything at rest here. */
  weakest: number;
}

const BOUNCE = 0.2, RUB = 0.4;
/** Below this there is not enough air to stay awake, Pa. */
const THIN = 30_000;
/** Seconds over which shaking is averaged: a rattle is not a shove. */
const SMOOTH = 0.1;
/** How slowly a loose thing moves in its room before it can sleep again, m/s, and for how long, s. */
const STILL = 0.3, REST = 1;
/** Seconds a blast takes, to compare its shove with a grip. */
const BANG = 0.01;
const AIR_STEPS = 8;
/** Blobs a tank becomes. */
const BLOBS = 8;

export class Interior {
  readonly things: Body[] = [];
  /** What rides on the joints has changed since `weigh`. */
  changed = true;
  readonly #rooms: Space[];
  readonly #out: (thing: Gone) => void;
  #born = 0;

  /** `joints`: the hull as built. `out` receives what leaves. */
  constructor(joints: Float64Array, rooms: readonly RoomPlan[], things: readonly Thing[], out: (thing: Gone) => void) {
    this.#out = out;
    this.#rooms = rooms.map(r => {
      const mid = middle(joints, r.joints);
      const walls = r.walls.map((w): Side => {
        const s: Side = { joints: w.joints, to: w.to, torn: false, whole: 0, area: 0, c: [0, 0, 0], n: [0, 0, 0], v: [0, 0, 0], port: null, sign: 1 };
        face(s, joints);
        if (dot(s.n, sub(s.c, mid)) < 0) { s.joints = [...w.joints].reverse(); face(s, joints); }
        s.whole = s.area;
        return s;
      });
      // Pyramids from the middle to each wall.
      const volume = walls.reduce((a, s) => a + s.area * dot(s.n, sub(s.c, mid)) / 3, 0);
      if (!(volume > 0)) throw new RangeError('A room needs a volume');
      return { joints: r.joints, walls, gas: new Gas(volume, r.pressure ?? 0), lost: false, torn: false, awake: 0,
        blend: blend(joints, r.joints, mid), v: [0, 0, 0], felt: [0, 0, 0], fresh: true, harm: { peak: 0, airless: 0 }, weakest: Infinity };
    });
    for (const t of things) {
      const r = this.#rooms[t.room];
      if (!r) throw new RangeError('No such room');
      const at = [t.x, t.y, t.z];
      // It hangs on the nearest wall.
      let wall = 0, near = Infinity;
      r.walls.forEach((s, k) => { const d = -dot(sub(at, s.c), s.n); if (d < near) { near = d; wall = k; } });
      if (near < 0) throw new RangeError('A thing is outside its room');
      this.things.push({ room: t.room, kg: t.kg, radius: t.radius, kind: t.kind, tag: t.tag ?? 0, loose: false, at, speed: [0, 0, 0],
        grip: t.grip, harm: { peak: 0, airless: 0 }, place: sub(at, middle(joints, r.joints)), wall, calm: 0 });
      r.weakest = Math.min(r.weakest, t.grip);
    }
  }

  /** How many things are moving by themselves. */
  get loose(): number { let sum = 0; for (const r of this.#rooms) sum += r.awake; return sum; }
  /** Air pressure in a room, Pa. */
  pressure(room: number): number { return this.#rooms[room]!.gas.pressure; }
  /** Whether a room is too torn to hold anything. */
  isLost(room: number): boolean { return this.#rooms[room]!.lost; }
  /** Whether a wall is open, or its room no longer holds anything. */
  isTorn(room: number, wall: number): boolean { const r = this.#rooms[room]!; return r.lost || r.walls[wall]!.torn; }
  /** What a thing aboard has been through, its room's shaking included. */
  harm(t: Body): Harm {
    const r = this.#rooms[t.room]!.harm;
    return t.loose ? t.harm : { peak: Math.max(t.harm.peak, r.peak), airless: t.harm.airless + r.airless };
  }

  /** Where a thing is, m, moving or fixed. */
  where(t: Body, joints: Float64Array): number[] {
    if (t.loose) return t.at;
    const { joints: own, blend: b } = this.#rooms[t.room]!, at = [0, 0, 0], q = t.place;
    for (let i = 0; i < own.length; i++) {
      const w = 1 / own.length + b[i * 3]! * q[0]! + b[i * 3 + 1]! * q[1]! + b[i * 3 + 2]! * q[2]!, o = own[i]! * 3;
      for (let k = 0; k < 3; k++) at[k]! += w * joints[o + k]!;
    }
    return at;
  }

  /** Adds the weight of everything at rest to the joints that carry it, kg. */
  weigh(load: Float64Array): void {
    for (const t of this.things) if (!t.loose) {
      const { joints } = this.#rooms[t.room]!;
      for (const n of joints) load[n]! += t.kg / joints.length;
    }
    this.changed = false;
  }

  /** A wall tears open. What hung on it comes loose. */
  tear(room: number, wall: number): void {
    const r = this.#rooms[room]!, s = r.walls[wall]!;
    if (s.torn || r.lost) return;
    this.#unhang(room, wall);
    s.port = new Port(r.gas, s.to === OUTSIDE ? 0 : this.#rooms[s.to]!.gas, s.area);
    if (s.to === OUTSIDE) return;
    // The same wall, seen from the other room.
    const other = this.#rooms[s.to]!.walls, key = [...s.joints].sort().join();
    const k = other.findIndex(w => w.to === room && [...w.joints].sort().join() === key);
    if (k < 0) return;
    this.#unhang(s.to, k);
    other[k]!.port = s.port;
    other[k]!.sign = -1;
  }

  #unhang(room: number, wall: number): void {
    const r = this.#rooms[room]!;
    r.walls[wall]!.torn = r.torn = true;
    r.weakest = 0;
    for (const t of this.things) if (t.room === room && t.wall === wall) t.grip = 0;
  }

  /** Something explodes in a room, giving `push` N s to each m² that faces it 1 m away, and less further off. It tears things from their fixings. */
  blast(room: number, x: number, y: number, z: number, push: number, hull: Hull): void {
    for (const t of this.things.slice()) {
      if (t.room !== room) continue;
      const way = sub(this.where(t, hull.pos), [x, y, z]), d = Math.max(t.radius, hypot3(way[0]!, way[1]!, way[2]!));
      const dv = push * Math.PI * t.radius * t.radius / (d * d * t.kg);
      if (!t.loose) { if (dv / BANG < t.grip) continue; this.#free(t, hull); }
      t.harm.peak = Math.max(t.harm.peak, dv / BANG);
      for (let k = 0; k < 3; k++) t.speed[k]! += way[k]! / d * dv;
      if (t.kind === 'liquid' && t.wall >= 0) this.#burst(t);
    }
    this.#weigh(room);
  }

  /** Loose liquid in a room, as `parts` blobs of the weight of water. For a tank that tears. */
  spill(room: number, at: readonly number[], speed: readonly number[], kg: number, parts: number, tag = 0): void {
    const radius = Math.cbrt(3 * kg / parts / 4000 / Math.PI);
    for (let i = 0; i < parts; i++) {
      const seed = this.#born++ * 3, way = [0, 1, 2].map(k => scatter(seed + k + 71) - 0.5);
      this.things.push({ room, kg: kg / parts, radius, kind: 'liquid', tag, loose: true, at: at.map((v, k) => v + way[k]! * 2 * radius * Math.cbrt(parts)),
        speed: speed.map((v, k) => v + way[k]! * 2), grip: 0, harm: { peak: 0, airless: 0 }, place: [0, 0, 0], wall: -1, calm: 0 });
    }
    this.#rooms[room]!.awake += parts;
  }

  /** The room holds nothing any more: all in it is now outside, where it is. Its neighbours open onto the outside there. */
  lose(room: number, hull: Hull): void {
    const r = this.#rooms[room]!;
    if (r.lost) return;
    for (const t of this.things.slice()) if (t.room === room) {
      if (!t.loose) this.#free(t, hull);
      this.#leave(t);
    }
    r.lost = true;
    r.gas.kg = 0;
    for (const o of this.#rooms) for (const s of o.walls) if (s.to === room) {
      s.to = OUTSIDE;
      if (s.torn) { s.port = new Port(o.gas, hull.outsidePa, s.area); s.sign = 1; }
    }
  }

  /** Call after the hull has moved. */
  step(hull: Hull): void {
    const { pos, was, dt, gravity } = hull, share = Math.min(1, dt / SMOOTH);
    let airy = false, moving = false;
    for (let i = 0; i < this.#rooms.length; i++) {
      const r = this.#rooms[i]!;
      if (r.lost) continue;
      const now = pace(r.joints, pos, was, dt);
      for (let k = 0; k < 3; k++) {
        const feels = (r.fresh ? 0 : (now[k]! - r.v[k]!) / dt) + (k === 1 ? gravity : 0);
        r.felt[k]! += (r.fresh ? 1 : share) * (feels - r.felt[k]!);
      }
      r.v = now;
      r.fresh = false;
      const felt = hypot3(r.felt[0]!, r.felt[1]!, r.felt[2]!);
      r.harm.peak = Math.max(r.harm.peak, felt);
      if (r.gas.pressure < THIN) r.harm.airless += dt;
      if (r.torn) {
        let open = 0, all = 0;
        for (const s of r.walls) {
          face(s, pos, was, dt);
          all += s.whole;
          if (!s.torn) continue;
          open += s.whole;
          s.port!.area = s.area;
          if (s.to === OUTSIDE) s.port!.to = hull.outsidePa;
        }
        if (open * 2 > all) { this.lose(i, hull); continue; }
        airy = true;
        // A gale can tear things off their fixings.
        if (r.weakest > 0 && r.walls.some(s => s.port && s.port.kg * s.sign > 0)) for (const t of this.things) {
          if (t.room !== i || t.loose) continue;
          const pull = this.#gale(this.where(t, pos), r.v, t, r, dt);
          if (hypot3(pull[0]!, pull[1]!, pull[2]!) > t.grip * dt) t.grip = r.weakest = 0;
        }
      }
      if (felt > r.weakest || r.weakest <= 0) this.#release(i, felt, hull);
      if (!r.awake) continue;
      moving = true;
      if (!r.torn) for (const s of r.walls) face(s, pos, was, dt);
    }
    if (airy) {
      const ports = new Set<Port>();
      for (const r of this.#rooms) if (!r.lost && r.torn) for (const s of r.walls) if (s.port) ports.add(s.port);
      const list = [...ports];
      for (let k = 0; k < AIR_STEPS; k++) transfer(list, dt / AIR_STEPS);
    }
    if (moving) this.#move(hull);
  }

  #weigh(room: number): void {
    let least = Infinity;
    for (const t of this.things) if (t.room === room && !t.loose) least = Math.min(least, t.grip);
    this.#rooms[room]!.weakest = least;
  }

  /** Lets go of everything in a room that is held less firmly than it is shaken. */
  #release(room: number, felt: number, hull: Hull): void {
    for (const t of this.things.slice()) {
      if (t.room !== room || t.loose || t.grip > felt) continue;
      const { felt: f } = this.#rooms[room]!, late = t.grip > 0 ? SMOOTH * (1 - t.grip / felt) : 0;
      this.#free(t, hull);
      // The shove was over before its average was high enough: give back what the fixing could not have held.
      if (late > 0) {
        const back = [f[0]! * late, (f[1]! - hull.gravity) * late, f[2]! * late], { joints } = this.#rooms[room]!;
        for (let k = 0; k < 3; k++) t.speed[k]! -= back[k]!;
        for (const n of joints) hull.push(n, back[0]! * t.kg / joints.length, back[1]! * t.kg / joints.length, back[2]! * t.kg / joints.length);
      }
      if (t.kind === 'liquid' && t.wall >= 0) this.#burst(t);
    }
    this.#weigh(room);
  }

  /** A tank off its fixing bursts. Blobs hang on no wall, so they do not burst again. */
  #burst(t: Body): void {
    this.things.splice(this.things.indexOf(t), 1);
    this.#rooms[t.room]!.awake--;
    this.spill(t.room, t.at, t.speed, t.kg, BLOBS, t.tag);
  }

  #free(t: Body, hull: Hull): void {
    const now = this.where(t, hull.pos), before = this.where(t, hull.was);
    t.harm = this.harm(t);
    t.at = now;
    t.speed = now.map((v, k) => (v - before[k]!) / hull.dt);
    t.loose = true;
    t.calm = 0;
    this.#rooms[t.room]!.awake++;
    this.changed = true;
  }

  #leave(t: Body): void {
    this.things.splice(this.things.indexOf(t), 1);
    this.#rooms[t.room]!.awake--;
    this.#out({ at: t.at, speed: t.speed, kg: t.kg, radius: t.radius, kind: t.kind, tag: t.tag, harm: t.harm });
  }

  #move(hull: Hull): void {
    const { dt, gravity } = hull, rooms = new Map<number, Body[]>();
    for (const t of this.things.slice()) {
      if (!t.loose) continue;
      const r = this.#rooms[t.room]!, before = [...t.speed];
      t.speed[1]! -= gravity * dt;
      if (r.torn) { const pull = this.#gale(t.at, t.speed, t, r, dt); for (let k = 0; k < 3; k++) t.speed[k]! += pull[k]!; }
      for (let k = 0; k < 3; k++) t.at[k]! += t.speed[k]! * dt;
      let gone = false;
      for (const s of r.walls) {
        const past = dot(sub(t.at, s.c), s.n);
        if (past + t.radius <= 0) continue;
        // Only through a hole it fits.
        if (!s.torn || 4 * t.radius * t.radius > s.area) { this.#hit(t, s, past + t.radius, hull); continue; }
        if (past <= 0) continue;
        if (s.to === OUTSIDE) { gone = true; break; }
        r.awake--;
        t.room = s.to;
        this.#rooms[s.to]!.awake++;
        break;
      }
      if (gone) { this.#leave(t); continue; }
      const room = this.#rooms[t.room]!;
      t.harm.peak = Math.max(t.harm.peak, hypot3(t.speed[0]! - before[0]!, t.speed[1]! - before[1]! + gravity * dt, t.speed[2]! - before[2]!) / dt);
      if (room.gas.pressure < THIN) t.harm.airless += dt;
      const still = hypot3(t.speed[0]! - room.v[0]!, t.speed[1]! - room.v[1]!, t.speed[2]! - room.v[2]!) < STILL;
      t.calm = still && !room.torn ? t.calm + dt : 0;
      if (t.calm >= REST && this.#rest(t, hull)) continue;
      const list = rooms.get(t.room);
      if (list) list.push(t); else rooms.set(t.room, [t]);
    }
    for (const list of rooms.values()) for (let i = 0; i < list.length; i++) for (let j = 0; j < i; j++) bump(list[i]!, list[j]!);
  }

  /** How much the rush of air to each hole, as towards a drain, speeds up a thing at `at` in one step, m/s. */
  #gale(at: readonly number[], speed: readonly number[], t: Body, r: Space, dt: number): number[] {
    const rho = r.gas.kg / r.gas.volume, gain = [0, 0, 0];
    if (rho < 1e-4) return gain;
    for (const s of r.walls) {
      const out = s.port ? s.port.kg * s.sign : 0;
      if (out <= 0) continue;
      const way = sub(s.c, at), d = hypot3(way[0]!, way[1]!, way[2]!) || 1;
      // The last air step stands for the whole step.
      const flow = out / (dt / AIR_STEPS) / (rho * Math.max(s.area, 2 * Math.PI * d * d));
      const wind = way.map((w, k) => r.v[k]! + w / d * flow - speed[k]!), fast = hypot3(wind[0]!, wind[1]!, wind[2]!);
      const pull = 0.5 * rho * fast * Math.PI * t.radius * t.radius / t.kg * dt, share = pull / (1 + pull);
      for (let k = 0; k < 3; k++) gain[k]! += wind[k]! * share;
    }
    return gain;
  }

  #hit(t: Body, s: Side, deep: number, hull: Hull): void {
    const rel = sub(t.speed, s.v), into = dot(rel, s.n);
    for (let k = 0; k < 3; k++) t.at[k]! -= s.n[k]! * deep;
    if (into <= 0) return;
    const j = (1 + (into > 1 ? BOUNCE : 0)) * into * t.kg;
    const slide = rel.map((v, k) => v - into * s.n[k]!), fast = hypot3(slide[0]!, slide[1]!, slide[2]!);
    const rub = fast > 1e-9 ? Math.min(RUB * j, fast * t.kg) / fast : 0, share = 1 / s.joints.length;
    const p = s.n.map((n, k) => j * n + rub * slide[k]!);
    for (let k = 0; k < 3; k++) t.speed[k]! -= p[k]! / t.kg;
    for (const n of s.joints) hull.push(n, p[0]! * share, p[1]! * share, p[2]! * share);
  }

  /** Back to sleep, held only by rubbing on what it lies against. */
  #rest(t: Body, hull: Hull): boolean {
    const r = this.#rooms[t.room]!, mid = middle(hull.pos, r.joints), m = new Array<number>(9).fill(0);
    r.joints.forEach((n, i) => { for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) m[a * 3 + b]! += (hull.pos[n * 3 + a]! - mid[a]!) * r.blend[i * 3 + b]!; });
    const back = invert(m);
    if (!back) return false;
    t.place = times(back, sub(t.at, mid));
    t.loose = false;
    t.wall = -1;
    t.grip = 1.3 * hypot3(r.felt[0]!, r.felt[1]!, r.felt[2]!) + 0.5;
    // From here its room counts the seconds for it.
    t.harm.airless -= r.harm.airless;
    r.awake--;
    r.weakest = Math.min(r.weakest, t.grip);
    this.changed = true;
    return true;
  }
}

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const sub = (a: readonly number[], b: readonly number[]): number[] => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const times = (m: readonly number[], v: readonly number[]): number[] => [0, 3, 6].map(a => m[a]! * v[0]! + m[a + 1]! * v[1]! + m[a + 2]! * v[2]!);

function middle(p: Float64Array, joints: readonly number[]): number[] {
  const c = [0, 0, 0];
  for (const n of joints) for (let k = 0; k < 3; k++) c[k]! += p[n * 3 + k]! / joints.length;
  return c;
}

function pace(joints: readonly number[], pos: Float64Array, was: Float64Array, dt: number): number[] {
  const v = [0, 0, 0];
  for (const n of joints) for (let k = 0; k < 3; k++) v[k]! += (pos[n * 3 + k]! - was[n * 3 + k]!) / dt / joints.length;
  return v;
}

/** A wall's middle, outward direction, area and speed. */
function face(s: Side, pos: Float64Array, was = pos, dt = 1): void {
  const { joints, c, n, v } = s, count = joints.length;
  c.fill(0); n.fill(0); v.fill(0);
  for (const j of joints) for (let k = 0; k < 3; k++) { c[k]! += pos[j * 3 + k]! / count; v[k]! += (pos[j * 3 + k]! - was[j * 3 + k]!) / dt / count; }
  for (let i = 0; i < count; i++) {
    const a = joints[i]! * 3, b = joints[(i + 1) % count]! * 3;
    for (let k = 0; k < 3; k++) {
      const u = (k + 1) % 3, w = (k + 2) % 3;
      n[k]! += ((pos[a + u]! - c[u]!) * (pos[b + w]! - c[w]!) - (pos[a + w]! - c[w]!) * (pos[b + u]! - c[u]!)) / 2;
    }
  }
  s.area = hypot3(n[0]!, n[1]!, n[2]!);
  for (let k = 0; k < 3; k++) n[k]! /= s.area || 1;
}

/** For each joint, how far a place 1 m from the middle along each axis leans on it. Exact for a room that only turns and stretches. */
function blend(p: Float64Array, joints: readonly number[], mid: readonly number[]): Float64Array {
  const off = joints.map(n => [p[n * 3]! - mid[0]!, p[n * 3 + 1]! - mid[1]!, p[n * 3 + 2]! - mid[2]!]), m = new Array<number>(9).fill(0);
  for (const d of off) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) m[a * 3 + b]! += d[a]! * d[b]!;
  const back = invert(m);
  if (!back) throw new RangeError('A room needs corners that are not all in one plane');
  return Float64Array.from(off.flatMap(d => times(back, d)));
}

function invert(m: readonly number[]): number[] | null {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (!Number.isFinite(1 / det)) return null;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / det);
}

/** Two loose things push apart. */
function bump(a: Body, b: Body): void {
  const d = sub(a.at, b.at), far = hypot3(d[0]!, d[1]!, d[2]!), deep = a.radius + b.radius - far;
  if (deep <= 0 || far < 1e-9) return;
  const n = d.map(v => v / far), all = a.kg + b.kg, into = -dot(sub(a.speed, b.speed), n);
  for (let k = 0; k < 3; k++) { a.at[k]! += n[k]! * deep * b.kg / all; b.at[k]! -= n[k]! * deep * a.kg / all; }
  if (into <= 0) return;
  const j = (1 + (into > 1 ? BOUNCE : 0)) * into * a.kg * b.kg / all;
  for (let k = 0; k < 3; k++) { a.speed[k]! += n[k]! * j / a.kg; b.speed[k]! -= n[k]! * j / b.kg; }
}
