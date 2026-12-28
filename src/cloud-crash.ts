/**
 * Purpose: a base 600 m long with a runway, hung from twelve bags of helium 50 km up on Venus, as about 500 joints and live beams.
 * Value: the first megastructure that hangs in the air. Its bags lift, tear and empty by themselves, and it keeps level with fans, and by shedding ballast where those are not enough.
 * Notes: the model is 1/9 size. Steel, fabric and cable strengths and the spread of weight are assumed. It weighs what its bags lift.
 */

import type { Core } from './core.ts';
import { GasBags, type Bag, type Bags, type Sky } from './gas-bags.ts';
import { MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';
import { APPROACH, Pilot, plane, type Flight, type PlaneShape } from './plane-crash.ts';
import { closed } from './rooms.ts';
import { Skins, type Skin } from './skins.ts';

export const LENGTH = 600;
/** Height of the deck in the model's world, m: only the clouds lie below. */
export const DECK = 6000;
export const BAYS = 12;
const BAY = LENGTH / BAYS;
/** Half the deck, half the runway, and how far out the bags hang, m. */
export const EDGE = 60, RUNWAY = 20, RAIL = 110;
const KEEL = { out: 25, down: 30 }, RAIL_UP = 5;
const MODEL = 9;
export const CLOUD_DT = Math.sqrt(MODEL) / 60;
const GRAVITY = 8.87;

/** Carbon dioxide at one bar and 75 °C, about 50 km up. */
export const VENUS: Sky = { level: DECK + 100, density: 1.5, pressure: 1e5, thins: 7500, molar: 0.0434, sound: 270 };
const HELIUM = 0.004;

/** A bag's rings, bottom up: height over its lowest point and radius, m. */
export const RINGS = [[0, 0], [18, 22], [48, 40], [82, 46], [112, 33], [128, 0]] as const;
export const GORES = 8;
/** Lowest point of a bag over the rail, m. */
const HANG = 32;
/** kg/m² of fabric, and its pull at double length per beam, N. */
const FABRIC = { kg: 1, young: 2e8, yield: 0.045, break: 0.05 };
const CABLE = { young: 7.5e10, area: 0.003, yield: 0.018, break: 0.02 };
const STEEL = { young: 2e11, yield: 0.0025, break: 0.008 };

export type Part = 'chord' | 'keel' | 'brace' | 'arm' | 'cable' | 'fabric' | 'plane';
/** Steel in one beam of each part, m². */
const AREA = { chord: 0.013, keel: 0.02, brace: 0.0065, arm: 0.03 } as const;
/** Width of a beam to the wind, m, drag coefficient included. The deck's stands for its floor. */
const SAIL: Record<Part, number> = { chord: 4, keel: 2, brace: 1.5, arm: 1.5, cable: 0.2, fabric: 0.8, plane: 0.02 };
/** The most one joint of a plane can press on the deck, and on the fabric of a bag before it goes through, N (assumed). */
const HOLDS = { deck: 1e8, bag: 2e6 };
/** Share of a frame's weight on each joint: deck edge, deck beside the runway, keel, rail. */
const SPREAD = { edge: 0.1, inner: 0.12, keel: 0.2, rail: 0.08 };

/** Ballast at each bag, as a share of what the bag lifts, and how fast it can go, share a second. */
const BALLAST = { share: 0.18, rate: 0.01 };
/** Fans at each mount hold it in its place: the most they push, as a share of what a bag lifts, how far off they push that hard, m, and the speed they brake that hard, m/s. */
const FANS = { share: 0.08, far: 12, fast: 1.8 };
/** A mount this far under its place, m, and not climbing this fast, m/s, sheds ballast: its fans are not enough. */
const LOW = { by: 12, climb: 0.3 };

export const CLOUD_RUBBLE: Rubble = { points: 65, cell: 20, bulk: 400, mound: 10, near: 3, slow: 2, calm: 30, rise: 1, clear: 5, dropped: 40, high: 40 };

/** `one`: a corner bag tears. `side`: four in a row on one side. `middle`: the four over the middle. */
export type Trial = 'one' | 'side' | 'middle';

/** It comes at the bag from outside, at an angle that misses the others: from how far, m, how fast, m/s, and the way it heads, radians to the right of the runway. */
const RAM = { from: 500, speed: 100, turn: -2.1 };

/** What the plane does: lands, takes off, or hits bag 1 at its middle. */
export type Visit = 'land' | 'leave' | 'ram';

export interface CloudBase extends Structure {
  part: Part[];
  gas: Bags;
  /** Joints of frame `i`: four across the deck, two of the keel, two rails, port first. */
  frames: { deck: [number, number, number, number]; keel: [number, number]; rail: [number, number] }[];
  /** Per bag: the frame and side it hangs at, its joints ring by ring, and its beams from the top down between each pair of rings. */
  hung: { frame: number; side: 0 | 1; bottom: number; rings: number[][]; top: number; ribs: number[][] }[];
}

export function cloudBase(): CloudBase {
  const at: number[] = [], kg: number[] = [], beams: Beam[] = [], part: Part[] = [];
  const node = (x: number, y: number, z: number): number => { at.push(x, DECK + y, z); return kg.push(1) - 1; };
  const frames = Array.from({ length: BAYS + 1 }, (_, i): CloudBase['frames'][number] => {
    const x = i * BAY - LENGTH / 2;
    return {
      deck: [-EDGE, -RUNWAY, RUNWAY, EDGE].map(z => node(x, 0, z)) as [number, number, number, number],
      keel: [-KEEL.out, KEEL.out].map(z => node(x, -KEEL.down, z)) as [number, number],
      rail: [-RAIL, RAIL].map(z => node(x, RAIL_UP, z)) as [number, number],
    };
  });
  const frameJoints = kg.length;
  const hung = Array.from({ length: BAYS }, (_, k): CloudBase['hung'][number] => {
    const frame = 1 + 2 * (k >> 1), side = (k & 1) as 0 | 1, x = frame * BAY - LENGTH / 2, z = side ? RAIL : -RAIL, low = RAIL_UP + HANG;
    const bottom = node(x, low, z);
    const rings = RINGS.slice(1, -1).map(([up, r]) => Array.from({ length: GORES }, (_, g) => {
      const turn = (g + 0.5) / GORES * 2 * Math.PI;
      return node(x + r * Math.cos(turn), low + up, z + r * Math.sin(turn));
    }));
    return { frame, side, bottom, rings, top: node(x, low + RINGS.at(-1)![0], z), ribs: [] };
  });
  const nodes = Float64Array.from(at);

  // The fabric first, for the surface: triangles between the rings and at each end.
  const bags: Bag[] = [], lifts: number[] = [];
  const faces = hung.map(({ bottom, rings, top }) => {
    const tris: [number, number, number][] = [];
    for (let g = 0; g < GORES; g++) {
      const h = (g + 1) % GORES;
      tris.push([bottom, rings[0]![g]!, rings[0]![h]!], [top, rings.at(-1)![g]!, rings.at(-1)![h]!]);
      for (let r = 0; r + 1 < rings.length; r++) {
        const [a, b, c, d] = [rings[r]![g]!, rings[r]![h]!, rings[r + 1]![h]!, rings[r + 1]![g]!];
        if ((g + r) & 1) tris.push([a, b, c], [a, c, d]); else tris.push([a, b, d], [b, c, d]);
      }
    }
    const joints = [bottom, ...rings.flat(), top], { volume, wound } = closed(nodes, joints, tris);
    lifts.push(volume * VENUS.density * (1 - HELIUM / VENUS.molar));
    let area = 0;
    for (const [a, b, c] of wound) {
      const [u, v] = [b, c].map(n => [0, 1, 2].map(k => nodes[n * 3 + k]! - nodes[a * 3 + k]!)) as [number[], number[]];
      area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
    for (const n of joints) kg[n] = area * FABRIC.kg / joints.length;
    return { joints, wound, own: lifts.at(-1)! - area * FABRIC.kg };
  });
  // What the bags lift, less their fabric and the ballast, is spread along the base.
  const base = faces.reduce((s, f, i) => s + f.own - BALLAST.share * lifts[i]!, 0);
  frames.forEach(({ deck, keel, rail }, i) => {
    const mass = base / BAYS * (i % BAYS ? 1 : 0.5);
    deck.forEach((n, j) => { kg[n] = mass * (j % 3 ? SPREAD.inner : SPREAD.edge); });
    for (const n of keel) kg[n] = mass * SPREAD.keel;
    for (const n of rail) kg[n] = mass * SPREAD.rail;
  });
  const mass = Float64Array.from(kg), known = new Map<string, number>();
  const beam = (a: number, b: number, kind: Part): number => {
    const key = a < b ? `${a} ${b}` : `${b} ${a}`, there = known.get(key);
    if (there !== undefined) return there;
    const weak = 0.85 + 0.3 * scatter(beams.length);
    const made = kind === 'plane' ? undefined! : kind === 'fabric' ? strut(nodes, mass, a, b, 1, MODEL, { ...FABRIC, weak }) : kind === 'cable' ? strut(nodes, mass, a, b, CABLE.area, MODEL, { ...CABLE, weak })
      : strut(nodes, mass, a, b, AREA[kind], MODEL, { ...STEEL, weak }, kind !== 'brace');
    known.set(key, beams.length);
    beams.push(kind === 'fabric' || kind === 'cable' ? { ...made, rope: true } : made);
    return part.push(kind) - 1;
  };
  frames.forEach(({ deck: d, keel: k, rail: r }, i) => {
    const next = frames[i + 1];
    for (let j = 0; j < 3; j++) beam(d[j]!, d[j + 1]!, 'chord');
    beam(k[0], k[1], 'keel');
    for (const [a, b] of [[d[0], k[0]], [d[1], k[0]], [d[2], k[1]], [d[3], k[1]], [d[1], k[1]], [d[2], k[0]]] as const) beam(a, b, 'brace');
    for (const [a, b] of [[r[0], d[0]], [r[0], k[0]], [r[1], d[3]], [r[1], k[1]]] as const) beam(a, b, 'arm');
    if (!next) return;
    const { deck: e, keel: l, rail: s } = next;
    d.forEach((n, j) => beam(n, e[j]!, 'chord'));
    k.forEach((n, j) => beam(n, l[j]!, 'keel'));
    r.forEach((n, j) => beam(n, s[j]!, 'arm'));
    for (let j = 0; j < 3; j++) { beam(d[j]!, e[j + 1]!, 'brace'); beam(d[j + 1]!, e[j]!, 'brace'); }
    beam(k[0], l[1], 'brace'); beam(k[1], l[0], 'brace');
    for (const [a, b, c, f] of [[d[0], k[0], e[0], l[0]], [d[1], k[0], e[1], l[0]], [d[2], k[1], e[2], l[1]], [d[3], k[1], e[3], l[1]], [r[0], d[0], s[0], e[0]], [r[1], d[3], s[1], e[3]]] as const) { beam(a, f, 'brace'); beam(b, c, 'brace'); }
  });
  hung.forEach((bag, i) => {
    const { joints, wound } = faces[i]!, { rings, bottom, top, ribs, frame, side } = bag;
    bags.push({ joints, panels: wound.map(([a, b, c]) => ({ a, b, c, edges: [beam(a, b, 'fabric'), beam(b, c, 'fabric'), beam(c, a, 'fabric')] })) });
    const rows = [[top], ...rings.slice().reverse(), [bottom]];
    for (let r = 0; r + 1 < rows.length; r++) ribs.push(Array.from({ length: GORES }, (_, g) => beam(rows[r]![g % rows[r]!.length]!, rows[r + 1]![g % rows[r + 1]!.length]!, 'fabric')));
    // A wide bridle: every joint of the lowest ring to its two nearest places on the rail and the deck's edge.
    const mounts = [-1, 0, 1].flatMap(d => { const f = frames[frame + d]!; return [f.rail[side], f.deck[side ? 3 : 0]]; });
    for (const n of rings[0]!) {
      const far = (m: number): number => Math.hypot(nodes[m * 3]! - nodes[n * 3]!, nodes[m * 3 + 2]! - nodes[n * 3 + 2]!);
      for (const m of mounts.slice().sort((a, b) => far(a) - far(b) || a - b).slice(0, 2)) beam(n, m, 'cable');
    }
  });
  if (frameJoints !== frames.length * 8) throw new Error('frames');
  return { nodes, mass, beams, part, frames, hung, gas: { sky: VENUS, gas: HELIUM, bags, firm: 300, valve: 2000, gape: 8 } };
}

/** The deck and the bags as faces a plane can touch. */
function faces({ frames, gas, beams }: CloudBase): Skin[] {
  const known = new Map(beams.map(({ a, b }, k) => [a < b ? `${a} ${b}` : `${b} ${a}`, k])), beam = (a: number, b: number): number => known.get(a < b ? `${a} ${b}` : `${b} ${a}`)!;
  const deck = frames.slice(0, -1).flatMap(({ deck: d }, i) => [0, 1, 2].flatMap(j => {
    const e = frames[i + 1]!.deck, face = (a: number, b: number, c: number) => ({ a, b, c, edges: [beam(a, b), beam(b, c), beam(c, a)] });
    return [face(d[j]!, d[j + 1]!, e[j + 1]!), face(d[j]!, e[j + 1]!, e[j]!)];
  }));
  return [{ faces: deck, holds: HOLDS.deck, deep: 5 }, ...gas.bags.map((bag): Skin => ({ faces: bag.panels, holds: HOLDS.bag, deep: 14 }))];
}

export class CloudCrash extends MegaCrash {
  declare readonly hull: CloudBase;
  declare readonly bags: GasBags;
  /** Ballast left at each bag, kg, and what is going a second. */
  readonly ballast: Float64Array;
  readonly shedding: Float64Array;
  /** How hard the fans at each bag push, -1 (down) to 1 (up). */
  readonly fans: Float64Array;
  readonly #full: number;
  readonly #home: Float64Array;
  #live = false;
  /** The plane, and who flies it once it is here. */
  readonly plane: PlaneShape & { joint: number; beam: number };
  pilot: Pilot | null = null;
  readonly #skins: Skins;
  /** Holes the plane has made in the bags: which bag, and which gore and row of it, from the bottom up. */
  get holes(): { bag: number; gore: number; row: number }[] {
    const each = 2 * (RINGS.length - 2);
    return this.#skins.pierced.filter(h => h.skin > 0).map(({ skin, face }) => { const k = face % each; return { bag: skin - 1, gore: Math.floor(face / each), row: k === 0 ? 0 : k === 1 ? RINGS.length - 2 : 1 + ((k - 2) >> 1) }; });
  }

  constructor(core: Core, options: { collide?: boolean } = {}) {
    const base = cloudBase(), craft = plane(), joint = base.mass.length, beam = base.beams.length, skins = new Skins(faces(base), craft.touches.length);
    const shape: CloudBase = { ...base, nodes: Float64Array.from([...base.nodes, ...craft.nodes]), mass: Float64Array.from([...base.mass, ...craft.mass]),
      beams: [...base.beams, ...craft.beams.map(s => ({ ...s, a: s.a + joint, b: s.b + joint }))], part: [...base.part, ...craft.part.map(() => 'plane' as const)] };
    const { sky, gas } = shape.gas, cargo = new Float64Array(shape.mass.length);
    const whole = new GasBags(shape.gas, shape.nodes, GRAVITY), full = BALLAST.share * whole.volume[0]! * sky.density * (1 - gas / sky.molar);
    for (const { frame, side } of shape.hung) cargo[shape.frames[frame]!.rail[side]] = full;
    super(core, shape, {
      model: MODEL, rest: n => n < shape.frames.length * 8 ? 2 : 1, armOn: 'break', standing: true, rubble: CLOUD_RUBBLE, collide: options.collide ?? true,
      gravity: GRAVITY, sail: k => SAIL[shape.part[k]!], gas: shape.gas, cargo,
      later: { joint, joints: craft.mass.length, beam, beams: craft.beams.length, wings: craft.wings },
    });
    this.plane = { ...craft, joint, beam };
    this.#skins = skins;
    this.#full = full;
    this.ballast = new Float64Array(shape.hung.length).fill(full);
    this.shedding = new Float64Array(shape.hung.length);
    this.fans = new Float64Array(shape.hung.length);
    this.standUp(shape.mass.length);
    // The fabric has stretched, so the bags hold more than as built: ballast takes that up.
    let spare = -this.totalMass;
    this.bags.lift.forEach((lift, i) => { spare += lift / GRAVITY + this.bags.carried[i]! * shape.gas.bags[i]!.joints.length; });
    this.ballast.fill(full + spare / shape.hung.length);
    this.#load();
    this.#home = this.pos.slice();
    this.#live = true;
  }

  /** Tears four seams at the top of these bags. */
  pop(bags: readonly number[]): void { this.cut(bags.flatMap(i => [0, 2, 4, 6].map(g => this.hull.hung[i]!.ribs[0]![g]!))); }

  /** Bags have been popped. */
  popped = false;
  start(trial: Trial): void { this.popped = true; this.pop(trial === 'one' ? [1] : trial === 'side' ? [3, 5, 7, 9] : [4, 5, 6, 7]); }

  /** Brings the plane: on its approach, at the near end of the runway, or on its way to a bag. */
  visit(kind: Visit): void {
    const { nodes, joint } = this.plane, put = new Float64Array(nodes.length), { x, y, z, ahead } = this.#runway(), bag = this.hull.hung[1]!, middle = (): [number, number, number] => [0, 1, 2].map(k => (this.pos[bag.bottom * 3 + k]! + this.pos[bag.top * 3 + k]!) / 2) as [number, number, number];
    const m = middle(), yaw = kind === 'ram' ? RAM.turn : 0, [cy, sy] = [Math.cos(yaw), Math.sin(yaw)], start: [number, number, number] = kind === 'ram' ? [m[0] - RAM.from * cy, m[1], m[2] - RAM.from * sy] : kind === 'land' ? [x - 700 * ahead[0], y + 0.055 * 745 + 3.6, z - 700 * ahead[2]] : [x + 24, y + 3.35, z];
    const speed = kind === 'ram' ? RAM.speed : kind === 'land' ? APPROACH : 0, tilt = kind === 'land' ? 0.05 : 0.0, c = Math.cos(tilt), s = Math.sin(tilt);
    for (let i = 0; i < nodes.length; i += 3) { const on = nodes[i]! * c - nodes[i + 1]! * s, side = nodes[i + 2]!; put[i] = start[0] + on * cy - side * sy; put[i + 1] = start[1] + nodes[i]! * s + nodes[i + 1]! * c; put[i + 2] = start[2] + on * sy + side * cy; }
    this.enter(put, [speed * cy, kind === 'land' ? -0.055 * speed : 0, speed * sy]);
    const flight: Flight = kind === 'ram' ? { kind, at: middle } : { kind };
    this.pilot = new Pilot(this.plane, joint, flight);
  }

  /** The runway where it is now. */
  #runway(): { x: number; y: number; z: number; ahead: [number, number, number]; long: number; rise: number } {
    const { frames } = this.hull, mid = (o: Float64Array, i: number, k: number): number => (o[frames[i]!.deck[1] * 3 + k]! + o[frames[i]!.deck[2] * 3 + k]!) / 2;
    const [a, b] = [0, BAYS].map(i => [0, 1, 2].map(k => mid(this.pos, i, k))) as [number[], number[]], d = [0, 1, 2].map(k => b[k]! - a[k]!), long = Math.hypot(d[0]!, d[1]!, d[2]!);
    return { x: a[0]!, y: a[1]!, z: a[2]!, ahead: d.map(v => v / long) as [number, number, number], long, rise: (a[1]! - mid(this.was, 0, 1)) / this.dt };
  }

  /** Flies the plane, and lets it touch the deck and the bags. */
  #fly(pilot: Pilot): void {
    const { joint, touches, gear } = this.plane, b = new Map<number, [number, number, number]>();
    const push = (n: number, x: number, y: number, z: number): void => { const f = b.get(n); if (f) { f[0] += x; f[1] += y; f[2] += z; } else b.set(n, [x, y, z]); };
    pilot.fly(this.pos, this.dt, this.#runway(), gear.reduce((s, n) => s + this.#skins.load[n]!, 0), this.#skins.load.some((v, n) => v > 0 && !gear.includes(n)));
    this.flaps(pilot.flaps);
    pilot.push(push, i => this.#engine[i]!.some(k => !this.broken[k]));
    const cut = this.#skins.press(this.#touch ??= touches.map(t => ({ ...t, joint: t.joint + joint })), { pos: this.pos, was: this.was, mass: this.hull.mass, dt: this.dt, broken: this.broken, push }, pilot.ahead, pilot.brake);
    for (const [n, [x, y, z]] of b) this.push(x * this.dt / this.hull.mass[n]!, y * this.dt / this.hull.mass[n]!, z * this.dt / this.hull.mass[n]!, [n]);
    if (cut.length) this.cut([...new Set(cut)]);
  }
  #touch: PlaneShape['touches'] | null = null;
  get #engine(): number[][] { return this.#mounts ??= this.plane.engines.map(n => this.plane.beams.flatMap((s, k) => s.a === n || s.b === n ? [this.plane.beam + k] : [])); }
  #mounts: number[][] | null = null;

  protected override drive(): void {
    if (!this.#live) return;
    if (this.pilot) this.#fly(this.pilot);
    const p = this.pos, q = this.was;
    let sent = false;
    this.hull.hung.forEach(({ frame, side }, i) => {
      const n = this.hull.frames[frame]!.rail[side], y = n * 3 + 1, gap = this.#home[y]! - p[y]!, up = (p[y]! - q[y]!) / this.dt;
      const most = FANS.share * this.#full / BALLAST.share * GRAVITY, fan = this.brokenCount && this.#lost(i) ? 0 : most * Math.max(-1, Math.min(1, gap / FANS.far - up / FANS.fast));
      this.fans[i] = fan / most;
      if (fan) this.push(0, fan * this.dt / this.hull.mass[n]!, 0, [n]);
      const low = gap > LOW.by && up < LOW.climb;
      const going = this.shedding[i] = low ? Math.min(this.ballast[i]! / this.dt, BALLAST.rate * this.#full / BALLAST.share) : 0;
      if (!going) return;
      this.ballast[i]! -= going * this.dt;
      sent = true;
    });
    if (sent) this.#load();
  }

  /** The arms of mount `i` are gone, and the power with them. */
  #lost(i: number): boolean {
    const { frame, side } = this.hull.hung[i]!, n = this.hull.frames[frame]!.rail[side];
    return !this.hull.beams.some((b, k) => this.hull.part[k] === 'arm' && !this.broken[k] && (b.a === n || b.b === n));
  }

  #load(): void {
    const cargo = this.cargo.slice();
    this.hull.hung.forEach(({ frame, side }, i) => { cargo[this.hull.frames[frame]!.rail[side]] = this.ballast[i]!; });
    this.carry(cargo);
  }

  #mean(joints: readonly number[], k: number): number { return joints.reduce((s, n) => s + this.pos[n * 3 + k]!, 0) / joints.length; }

  /** How far the middle of the deck is under where it hung, m. */
  get sunk(): number { const { deck } = this.hull.frames[BAYS / 2]!; return deck.reduce((s, n) => s + this.#home[n * 3 + 1]! - this.pos[n * 3 + 1]!, 0) / 4; }
  /** Lean sideways at frame `i`, degrees: positive with starboard down. */
  lean(i = BAYS / 2): number { const { deck: [a, , , b] } = this.hull.frames[i]!; return this.#tip([a], [b]); }
  /** Slope from end to end, degrees: positive with the far end down. */
  get slope(): number { return this.#tip(this.hull.frames[0]!.deck, this.hull.frames[BAYS]!.deck); }
  #tip(a: readonly number[], b: readonly number[]): number {
    const [x, y, z] = [0, 1, 2].map(k => this.#mean(b, k) - this.#mean(a, k)) as [number, number, number];
    return Math.atan2(-y, Math.hypot(x, z)) * 180 / Math.PI;
  }
  /** Bags still holding gas. */
  get holding(): number { return this.bags.gas.reduce((n, g) => n + (g > 0 ? 1 : 0), 0); }
}
