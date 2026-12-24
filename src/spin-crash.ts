/**
 * Purpose: a spin launcher about 370 m tall, on the shared megastructure module: a long arm on a driven hinge
 * flings a payload out through a gap in the braced casing that surrounds it. The axle rides on beam A-frames.
 * Value: a very fast machine whose failures are the same physics as everything else: let go at the wrong moment
 * and the payload goes through the casing; break the arm, the axle or the speed limit and it wrecks itself.
 * Notes: the arm turns in the x-y plane, anticlockwise seen from +z. Real designs run in a vacuum; no air here.
 * Sizes and masses assumed.
 */

import { CommandBatch, JOINT_ROTOR } from './commands.ts';
import type { Core } from './core.ts';
import { atan2 } from './det-math.ts';
import { MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

const MODEL = 4;
export const SPIN_DT = Math.sqrt(MODEL) / 60;
const STEEL = { young: 200e9, yield: 2e-3, break: 0.02 };
/** Axle height, arm length, how far out the payload rides, casing inner radius and half its depth, m. */
export const AXLE = 200, ARM = 150, REACH_OUT = 158, CASING = 172, DEPTH = 24;
/** Casing sections round the circle, how far out its outer ring is, and those with nothing across them, for the exit. */
const SECTIONS = 24, THICK = 16, EXIT: readonly number[] = [22, 23, 0];
/** Launch speed and the speed an overspeed runs to, rad/s; seconds to reach launch speed. */
export const SPEED = 2, OVERSPEED = 5, SPIN_UP = 30;
const TORQUE = 2e9, TAU = 2 * Math.PI;
/** Where on the circle a good release happens, rad: the payload leaves climbing at 45 degrees. */
export const RELEASE = -Math.PI / 4;
/** How far round a mistimed release is. */
const MISTIMED = 2 * Math.PI / 3;
/** A charge at the foot of an A-frame, kg of TNT, and how far it is felt, m. */
const CHARGE = 3e8, FELT = 130;

export const SPIN_RUBBLE: Rubble = { points: 257, cell: 8, bulk: 300, mound: 20, near: 3, slow: 3, calm: 12, rise: 1.5, clear: 8, dropped: 30, high: 80 };

export type Part = 'arm' | 'hub' | 'support' | 'casing' | 'payload' | 'hold';
const WIDTH: Record<Part, number> = { arm: 6, hub: 8, support: 14, casing: 5, payload: 6, hold: 2 };
/** Width each part shows wind and water, m, drag coefficient included: about its outline from the side, shared among its beams. */
const SAIL: Record<Part, number> = { arm: 1.5, hub: 8, support: 8, casing: 1.5, payload: 3, hold: 0 };

export interface Launcher extends Structure {
  part: Part[];
  /** The six joints of the axle's hinge. */
  axle: number[];
  /** The four joints of the payload. */
  payload: number[];
  /** Beams that hold the payload to the arm. */
  hold: number[];
  /** Beams at the root of the arm on the payload side. */
  root: number[];
  /** The foot joint a charge goes off at. */
  foot: number;
  /** Joints where the arm ends: payload side, then counterweight. */
  tips: [number, number];
  /** Four joints per casing section: inner back and front, outer back and front. Back is -z. */
  rings: number[][];
}

export function launcher(): Launcher {
  const at: number[] = [], kg: number[] = [], part: Part[] = [], fixed: number[] = [];
  const made: { a: number; b: number; area: number }[] = [];
  const node = (x: number, y: number, z: number, mass: number): number => {
    at.push(x, y, z);
    return kg.push(mass) - 1;
  };
  const join = (a: number, b: number, kind: Part, area: number): void => { part.push(kind); made.push({ a, b, area }); };
  /** A brace that crosses another: it holds, but wreckage passes it, or the two would shove each other apart. */
  const inner = new Set<number>();
  const brace = (a: number, b: number, kind: Part, area: number): void => { inner.add(made.length); join(a, b, kind, area); };
  const fix = (x: number, y: number, z: number): number => { const n = node(x, y, z, 1e6); fixed.push(n); return n; };

  // Two A-frames, outside the casing, carry the axle.
  const apex: number[] = [], braces: number[] = [];
  let foot = 0;
  for (const side of [-1, 1]) {
    const top = node(0, AXLE, side * 34, 6e5);
    const mid = [-1, 1].map(x => node(x * 40, AXLE / 2, side * 55, 3e5));
    const feet = [-1, 1].map(x => fix(x * 80, 0, side * 70));
    for (let i = 0; i < 2; i++) {
      join(feet[i]!, mid[i]!, 'support', 40);
      join(mid[i]!, top, 'support', 40);
      brace(feet[1 - i]!, mid[i]!, 'support', 13);
    }
    join(mid[0]!, mid[1]!, 'support', 20);
    apex.push(top);
    braces.push(mid[0]!);
    if (side > 0) foot = feet[1]!;
  }
  // Stayed outward, clear of the arm's plane.
  for (const [i, side] of [[0, -1], [1, 1]] as const) for (const x of [-1, 1]) join(apex[i]!, fix(x * 60, 0, side * 110), 'support', 13);
  // The hub sits inside the frames' bearings, so nothing along the axle collides.
  brace(apex[0]!, apex[1]!, 'support', 2);

  // The arm: a tapering truss either way from the hub, with the counterweight opposite the payload.
  const hub = [node(0, AXLE, -34, 6e5), node(0, AXLE, 34, 6e5)];
  brace(hub[0]!, hub[1]!, 'hub', 2.5);
  const tips: number[] = [], inmost: number[][] = [], root: number[] = [];
  for (const side of [1, -1]) {
    let last = [...hub];
    for (let s = 1; s <= 5; s++) {
      const x = side * ARM * s / 6, h = 14 * (1 - s / 7);
      const ring = [node(x, AXLE + h, 0, 2e4), node(x, AXLE - h, -h, 2e4), node(x, AXLE - h, h, 2e4)];
      for (let i = 0; i < 3; i++) join(ring[i]!, ring[(i + 1) % 3]!, 'arm', 0.2);
      last.forEach((p, i) => ring.forEach((q, j) => {
        if (side > 0 && s === 2) root.push(made.length);
        const crosses = last.length === 2 || i !== j;
        (crosses ? brace : join)(p, q, 'arm', s === 1 ? 1.4 : s === 2 ? 0.7 : 0.35);
      }));
      if (s === 1) inmost.push(ring);
      last = ring;
    }
    const tip = node(side * ARM, AXLE, 0, side > 0 ? 1e5 : 2e5);
    for (const p of last) join(p, tip, 'arm', 0.3);
    tips.push(tip);
  }

  // The two halves are one arm: joined past the axle, or they would turn about it separately.
  inmost[0]!.forEach((p, i) => inmost[1]!.forEach((q, j) => (i === j ? join : brace)(p, q, 'arm', 1.4)));

  // The payload, held just beyond its end of the arm.
  const payload = [[REACH_OUT + 6, 0, 0], [REACH_OUT - 3, 5, -5], [REACH_OUT - 3, 5, 5], [REACH_OUT - 3, -6, 0]]
    .map(([x, y, z]) => node(x!, AXLE + y!, z!, 2.5e4));
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) join(payload[i]!, payload[j]!, 'payload', 0.3);
  const hold: number[] = [];
  for (const n of payload.slice(1)) { hold.push(made.length); join(tips[0]!, n, 'hold', 0.4); }

  // The casing: a braced double ring on the ground, open where the payload leaves.
  const rings: number[][] = [];
  for (let s = 0; s < SECTIONS; s++) {
    const c = COS[s]!, d = COS[(s + SECTIONS - SECTIONS / 4) % SECTIONS]!;
    rings.push([CASING, CASING + THICK].flatMap(r => [-DEPTH, DEPTH].map(z => node(r * c, AXLE + r * d, z, 4e4))));
  }
  for (let s = 0; s < SECTIONS; s++) {
    const [a, b, c, d] = rings[s]!, [e, f, g, h] = rings[(s + 1) % SECTIONS]!;
    // Two walls, joined across everywhere but the exit: there the payload passes between them.
    join(a!, c!, 'casing', 0.2); join(b!, d!, 'casing', 0.2);
    join(a!, e!, 'casing', 0.3); join(b!, f!, 'casing', 0.3); join(c!, g!, 'casing', 0.3); join(d!, h!, 'casing', 0.3);
    brace(a!, g!, 'casing', 0.15); brace(b!, h!, 'casing', 0.15); brace(c!, e!, 'casing', 0.15); brace(d!, f!, 'casing', 0.15);
    if (!EXIT.includes(s)) { join(a!, b!, 'casing', 0.2); join(c!, d!, 'casing', 0.2); join(a!, d!, 'casing', 0.15); }
    // The inner and outer faces, or the ring folds sideways.
    if (!EXIT.includes(s) && !EXIT.includes((s + 1) % SECTIONS)) { join(a!, f!, 'casing', 0.15); join(c!, h!, 'casing', 0.15); }
  }
  // The walls beside the exit are stayed out to the ground on their own.
  for (const s of EXIT) for (const k of [2, 3]) {
    const n = rings[s]![k]!;
    join(fix(at[n * 3]! * 1.3, 0, at[n * 3 + 2]! * 5), n, 'casing', 0.8);
  }
  // It stands on its lowest sections, and is stayed from the ground at either side.
  const low = SECTIONS * 3 / 4;
  for (let s = low - 3; s <= low + 3; s++) for (const k of [2, 3]) {
    const n = rings[s]![k]!, x = at[n * 3]!, z = at[n * 3 + 2]!;
    const down = fix(x, 0, z * 1.5);
    join(down, n, 'casing', 0.6);
    if (s < low + 3) join(down, rings[s + 1]![k]!, 'casing', 0.3);
  }
  for (const k of [2, 3]) {
    const n = rings[SECTIONS / 2]![k]!;
    join(fix(-250, 0, at[n * 3 + 2]! * 2), n, 'casing', 0.5);
  }

  const nodes = Float64Array.from(at), mass = Float64Array.from(kg);
  const beams: Beam[] = made.map((s, k) => strut(nodes, mass, s.a, s.b, s.area, MODEL, { ...STEEL, weak: 0.85 + 0.3 * scatter(k) }, part[k] !== 'hold' && !inner.has(k)));
  // Hinge points on the A-frames and on the hub, then an arm for each to measure the angle by.
  const axle = [apex[0]!, apex[1]!, braces[0]!, hub[0]!, hub[1]!, inmost[0]![0]!];
  return { nodes, mass, beams, part, axle, payload, hold, root, foot, tips: [tips[0]!, tips[1]!], rings, fixed };
}

/** cos of each casing section's angle, written out so every machine builds the same ring. */
const COS = ((): number[] => {
  const r2 = Math.sqrt(2), r3 = Math.sqrt(3), r6 = Math.sqrt(6);
  const quarter = [1, (r6 + r2) / 4, r3 / 2, r2 / 2, 0.5, (r6 - r2) / 4, 0];
  return Array.from({ length: SECTIONS }, (_, s) => {
    const k = s <= 12 ? s : 24 - s;
    return k <= 6 ? quarter[k]! : -quarter[12 - k]!;
  });
})();

export class SpinCrash extends MegaCrash {
  declare readonly hull: Launcher;
  /** What the motor is asked for, rad/s; where it is heading. */
  speed = 0;
  aim = 0;
  /** A release has been ordered and waits for the arm to come round to this angle, rad. */
  releaseAt: number | null = null;
  released = false;
  /** How fast the payload left, m/s. */
  launch = 0;
  #angle = 0;

  constructor(core: Core) {
    const shape = launcher();
    super(core, shape, { model: MODEL, rest: () => 3, armOn: 'break', standing: true, rubble: SPIN_RUBBLE, collide: true, settle: true, width: k => WIDTH[shape.part[k]!], sail: k => SAIL[shape.part[k]!] });
    const b = new CommandBatch(), h = shape.axle;
    b.addJoint(h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!);
    const { rejected } = this.world.apply(b);
    if (rejected) throw new Error(`the axle was refused: ${rejected}`);
    this.#motor();
    this.damp(1);
    for (let i = 0; i < 300; i++) this.step();
    this.tick = 0;
    this.damp(0);
  }

  /** The motor drives the arm toward the speed `aim`, a little more each step. */
  #motor(): void {
    const most = SPEED / SPIN_UP * this.dt;
    this.speed += Math.max(-most, Math.min(most, this.aim - this.speed));
    const b = new CommandBatch();
    b.setJointTarget(0, JOINT_ROTOR, this.speed * Math.sqrt(MODEL), 0, TORQUE / MODEL);
    this.world.apply(b);
  }

  /** Angle of the payload end of the arm round the axle, rad. */
  get angle(): number {
    const n = this.hull.tips[0] * 3, [a, b] = this.hull.axle;
    return atan2(this.pos[n + 1]! - (this.pos[a! * 3 + 1]! + this.pos[b! * 3 + 1]!) / 2, this.pos[n]! - (this.pos[a! * 3]! + this.pos[b! * 3]!) / 2);
  }

  /** Spins up to launch speed. */
  spinUp(): void { this.aim = SPEED; }

  /** Lets the payload go the next time the arm comes round: at the exit, or a third of a turn early. */
  release(mistimed = false): void {
    if (!this.released) this.releaseAt = mistimed ? RELEASE + MISTIMED : RELEASE;
  }

  /** Keeps speeding up until something gives. */
  overspeed(): void { this.aim = OVERSPEED; }

  /** Severs the arm near the hub, on the payload side. */
  cutArm(): void { this.cut(this.hull.root); }

  /** An explosion at the foot of one A-frame. */
  blastFoot(): void {
    const n = this.hull.foot * 3;
    this.blast(this.pos[n]!, this.pos[n + 1]! + 20, this.pos[n + 2]!, CHARGE, FELT);
  }

  protected override drive(): void {
    this.#motor();
    const now = this.angle;
    if (this.releaseAt !== null) {
      // Let go as the arm reaches the mark: the cut takes effect in the step about to run.
      const turned = (now - this.#angle + TAU) % TAU, ahead = (this.releaseAt - now + 2 * TAU) % TAU;
      if (turned > 0 && turned < Math.PI && ahead < turned) {
        this.cut(this.hull.hold);
        // Letting go is not damage: the load readout and wreckage wait for something to really break.
        this.brokenCount -= this.hull.hold.length;
        this.released = true;
        this.releaseAt = null;
        const n = this.hull.payload[0]! * 3;
        this.launch = Math.sqrt((this.pos[n]! - this.was[n]!) ** 2 + (this.pos[n + 1]! - this.was[n + 1]!) ** 2) / this.dt;
        this.aim = 0;
      }
    }
    this.#angle = now;
  }

  /** Where the payload is, m. */
  get payloadAt(): [number, number, number] {
    const at: [number, number, number] = [0, 0, 0];
    for (const n of this.hull.payload) for (let k = 0; k < 3; k++) at[k]! += this.pos[n * 3 + k]! / 4;
    return at;
  }
}
