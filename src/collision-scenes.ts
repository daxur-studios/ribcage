/**
 * Purpose: the scenes of plan 008, phase 8.10 (two craft collide and damage each other): the hopper
 * dropped from 8 m onto the parked rover (benchmark B2), two rovers head-on, the plane flown
 * into the tall rocket on its clamp, and the raft rammed by a tank in still water.
 * Value: one place builds each scene as command bytes (a setup list and a script of per-step
 * commands), records it, and measures it (where the first contact was, where beams yielded and broke,
 * what came apart), so `core/tests/collide_scenes.rs` and `test/collision-scenes.test.ts` judge the
 * same scenes natively and in WebAssembly, and `scripts/collision-recordings.mjs` writes two of them
 * to `test/fixtures/` for both to replay.
 *
 * Several craft share one world, so each is compiled alone (its indices from zero) and then appended
 * by `append`, which renumbers nodes, beams, segments, compartments, parts, joints, thrusters and air elements after
 * what the scene already holds (the same placing as `core/tests/support/parts.rs`). Craft are
 * positioned by their own file's `place`, so appending only renumbers.
 */

import { CommandBatch, COMMAND_BYTES, COLLIDE_SLOTS_PER_RECORD, JOINT_ROTOR } from './commands.ts';
import { EVENT_BREAK, EVENT_COMPARTMENT_BREACHED, EVENT_CONTACT_BEGAN, EVENT_FREEZE, EVENT_SPLIT, EVENT_YIELD, type Core, type CoreEvent } from './core.ts';
import { ROVER_CAP, ROVER_PARAMS } from './ground-scenes.ts';
import { placeCraft } from './landing.ts';
import { compileCollide, compileCraft } from './parts/assemble.ts';
import { loadCraft } from './parts/craft-file.ts';
import { compileRover, driveRover, rover, type Rover } from './parts/rover.ts';
import { preparePlaneFlight, DT } from './plane-flight.ts';
import { prepareTallRocket } from './tall-rocket.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';
import { addSea } from './water-scenes.ts';
import { onePartCraft, TANK } from './dock-scenes.ts';

const NONE = 0xffff_ffff;
const f = (i: number): number => 16 + 8 * i;

/** What a scene holds so far, for numbering the next craft's commands. */
export interface Counts {
  nodes: number;
  beams: number;
  segments: number;
  compartments: number;
  parts: number;
  joints: number;
  thrusters: number;
  /** Break groups (13.5b). */
  groups: number;
  /** Air elements. */
  aero: number;
}

export const counts = (): Counts => ({ nodes: 0, beams: 0, segments: 0, compartments: 0, parts: 0, joints: 0, thrusters: 0, groups: 0, aero: 0 });

/** Which slots one craft took in the scene. */
export interface Span {
  name: string;
  node0: number;
  nodes: number;
  beam0: number;
  beams: number;
}

/**
 * `part`'s records appended to `out`, renumbered after `n` (which grows). Craft appended at zero
 * counts may carry any command kind; later ones only the kinds the placing knows.
 */
export function append(out: Uint8Array[], part: Uint8Array, n: Counts, name: string, shift: readonly [number, number, number] = [0, 0, 0]): Span {
  const c0 = { ...n };
  const first = Object.values(c0).every((v) => v === 0);
  const node = (i: number): number => i + c0.nodes;
  const seg = (i: number): number => (i === NONE ? NONE : i + c0.segments);
  const used = (i: number): number => (i === NONE ? NONE : node(i));
  let maxPart = -1;
  for (let o = 0; o < part.byteLength; o += COMMAND_BYTES) {
    const r = part.slice(o, o + COMMAND_BYTES);
    const v = new DataView(r.buffer);
    const kind = v.getUint32(0, true);
    const a = v.getUint32(4, true);
    const b = v.getUint32(8, true);
    const g = (i: number): number => v.getFloat64(f(i), true);
    const set = (i: number, x: number): void => v.setFloat64(f(i), x, true);
    switch (kind) {
      case 1:
        for (let i = 0; i < 3; i++) set(i, g(i) + shift[i]!);
        n.nodes++;
        break;
      case 2:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        n.beams++;
        break;
      case 9:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        n.thrusters++;
        break;
      case 10:
        v.setUint32(4, a + c0.thrusters, true);
        break;
      case 11:
        v.setUint32(4, seg(a), true);
        n.segments++;
        break;
      case 12:
        v.setUint32(4, node(a), true);
        v.setUint32(8, seg(b), true);
        break;
      case 13:
        v.setUint32(4, seg(a), true);
        v.setUint32(8, seg(b), true);
        break;
      case 15:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        for (let i = 0; i < 4; i++) set(i, node(Math.trunc(g(i))));
        n.joints++;
        break;
      case 16:
        v.setUint32(4, a + c0.joints, true);
        break;
      case 20:
        n.aero++;
        break;
      case 21:
        v.setUint32(4, a + c0.aero, true);
        v.setUint32(8, node(b), true);
        break;
      case 22:
        v.setUint32(4, a + c0.aero, true);
        v.setUint32(8, used(b), true);
        for (let i = 0; i < 3; i++) set(i, used(g(i)));
        break;
      case 23:
        v.setUint32(4, a + c0.aero, true);
        break;
      case 30:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        set(0, node(Math.trunc(g(0))));
        if (g(1) >= 0) set(1, g(1) + c0.compartments);
        for (let i = 2; i < 5; i++) if (g(i) > 0) set(i, g(i) + c0.beams);
        break;
      case 31:
        n.compartments++;
        break;
      case 36:
      case 49:
        v.setUint32(4, node(a), true);
        break;
      case 37:
        n.groups++;
        break;
      case 38:
        v.setUint32(4, a + c0.groups, true);
        for (let i = 0; i < b; i++) set(i, g(i) + c0.beams);
        break;
      case 50:
        // The self-collision mode (16.3): no index; every craft the assembler sends carries it.
        break;
      case 65: // a rope
      case 86: // a beam's blast width
        v.setUint32(4, a + c0.beams, true);
        break;
      case 32:
        v.setUint32(8, b + (a === 0 ? c0.nodes : c0.beams), true);
        break;
      case 42: // a wheel's axle
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        break;
      case 33:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        maxPart = Math.max(maxPart, g(1));
        set(1, g(1) + c0.parts);
        break;
      default:
        if (!first) throw new Error(`a later craft has a command kind ${kind} this scene does not renumber`);
    }
    out.push(r);
  }
  n.parts += maxPart + 1;
  return { name, node0: c0.nodes, nodes: n.nodes - c0.nodes, beam0: c0.beams, beams: n.beams - c0.beams };
}

/** The records concatenated. */
export function joinBytes(records: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(records.reduce((s, r) => s + r.byteLength, 0));
  records.reduce((o, r) => (all.set(r, o), o + r.byteLength), 0);
  return all;
}

/** Collide flags on slots `start..start + count` of nodes or beams, 144 to a record. */
export function collideFrom(batch: CommandBatch, target: 'nodes' | 'beams', start: number, count: number): void {
  for (let k = 0; k < count; k += COLLIDE_SLOTS_PER_RECORD) {
    batch.setCollide(target, start + k, new Array<boolean>(Math.min(COLLIDE_SLOTS_PER_RECORD, count - k)).fill(true));
  }
}

/** A scene as command bytes. */
export interface Scene {
  name: string;
  steps: number;
  /** The commands before step 0. */
  setup: Uint8Array;
  /** Commands before step `s` (1 to `steps - 1`), if any. */
  script(step: number): Uint8Array | undefined;
  spans: Span[];
  /** Beam ends (two node numbers per beam) of the merged setup. */
  ends: Uint32Array;
  /** Node masses (kg), from the add-node records. */
  mass: Float64Array;
}

function summary(setup: Uint8Array): { ends: Uint32Array; mass: Float64Array } {
  const ends: number[] = [];
  const mass: number[] = [];
  for (let o = 0; o < setup.byteLength; o += COMMAND_BYTES) {
    const v = new DataView(setup.buffer, setup.byteOffset + o, COMMAND_BYTES);
    const kind = v.getUint32(0, true);
    if (kind === 2) ends.push(v.getUint32(4, true), v.getUint32(8, true));
    else if (kind === 1) mass.push(v.getFloat64(f(3), true) > 0 ? 1 / v.getFloat64(f(3), true) : 0);
  }
  return { ends: new Uint32Array(ends), mass: new Float64Array(mass) };
}

export function finish(name: string, steps: number, records: Uint8Array[], spans: Span[], script: (s: number) => Uint8Array | undefined): Scene {
  const setup = joinBytes(records);
  return { name, steps, setup, script, spans, ...summary(setup) };
}

/** Flat rock, 65 × 65 cells of 0.5 m from -16 m, friction 0.8 (`support/parts.rs rock()`). */
export function rockBytes(friction = 0.8): Uint8Array {
  const b = new CommandBatch();
  b.setTerrain(65, 65, -16, -16, 0.5, friction);
  return b.bytes.slice();
}

/** Contact friction and recovery, as 8.5 (`setContact`). */
export function contactBytes(friction: number, recovery: number): Uint8Array {
  const b = new CommandBatch();
  b.setContact(friction, recovery);
  return b.bytes.slice();
}

/** Compiles a craft file as the game sends it (segments, never-live rigid, hull, collide flags, coarse shapes). */
export function compiled(text: string): Uint8Array {
  const { craft } = loadCraft(text);
  const b = new CommandBatch();
  compileCraft(b, craft, { rigid: true, hull: true, collide: true });
  return b.bytes;
}

/** Lowest and highest y of a craft's nodes (node centre minus radius, and plus radius). */
function yRange(text: string): [number, number] {
  const { craft } = loadCraft(text);
  let lo = Infinity;
  let hi = -Infinity;
  for (const n of craft.nodes) {
    lo = Math.min(lo, n.y - n.radius);
    hi = Math.max(hi, n.y + n.radius);
  }
  return [lo, hi];
}

/** The craft file `text` moved to `place`, its lowest point at `y`. */
export function at(text: string, x: number, lowest: number, z: number, yaw = 0): string {
  const base = loadCraft(placeCraft(text, { x, y: 0, z, yaw }));
  const [lo] = yRange(placeCraft(text, { x, y: 0, z, yaw }));
  void base;
  return placeCraft(text, { x, y: lowest - lo, z, yaw });
}

/** The rover as a scene part: `compileRover` plus collide flags on every node and beam. */
function roverBytes(x: number, z: number, speed: number): { bytes: Uint8Array; r: Rover } {
  const r = rover({ ...ROVER_PARAMS, x, z });
  const b = new CommandBatch();
  compileRover(b, r);
  driveRover(b, r, speed, ROVER_CAP);
  return { bytes: b.bytes, r };
}

export function flagsAll(n: Counts, span: Span): Uint8Array {
  const b = new CommandBatch();
  collideFrom(b, 'nodes', span.node0, span.nodes);
  collideFrom(b, 'beams', span.beam0, span.beams);
  void n;
  return b.bytes.slice();
}

// --- Scene 1: the hopper dropped from 8 m onto the parked rover (benchmark B2) -------------------

export const HOPPER_FILE = 'hopper.craft.json';
/** The hopper's lowest point is this far above the rover's top at the start, m. */
export const DROP_HEIGHT = 8;
export const HOPPER_STEPS = 300;

/** The hopper's offset from the rover's centre (x, z), m: chosen so a leg and the frame meet. */
export const HOPPER_OFFSET: readonly [number, number] = [0, 0];

export function hopperOnRover(hopperText: string, offset: readonly [number, number] = HOPPER_OFFSET, steps = HOPPER_STEPS): Scene {
  const records: Uint8Array[] = [rockBytes(), contactBytes(0.5, 2)];
  const n = counts();
  const spans: Span[] = [];
  const parked = roverBytes(0, 0, 0);
  spans.push(append(records, parked.bytes, n, 'rover'));
  records.push(flagsAll(n, spans[0]!));
  const roverTop = 1.0;
  const text = at(hopperText, offset[0], roverTop + DROP_HEIGHT, offset[1]);
  const hopper = append(records, compiled(text), n, 'hopper');
  spans.push(hopper);
  return finish('hopper-on-rover', steps, records, spans, () => undefined);
}

// --- Scene 2: two rovers head-on ---------------------------------------------------------------

/**
 * The closing speed of each rover, m/s. The stated scene is 6 m/s, but a 6 m/s hit loads the frame to
 * about half its yield: the core's stiffness is scaled down (`STIFFNESS_SCALE`, 0.1) while yield force
 * stays real, so a member's yield strain is ten times real and the impact speed that yields it about
 * √10 times real (a bar yields at an impact speed of about c·ε_yield, with c ∝ √E and ε_yield ∝ 1/E).
 * 25 m/s is the low end of where both frames break, not just yield (plan 008, ER 2026-11-22).
 */
export const HEAD_ON_SPEED = 25;
/** Wheel radius 0.4 m: the rotor speed of a wheel rolling at the launch speed. */
export const HEAD_ON_ROTOR = HEAD_ON_SPEED / 0.4;
export const HEAD_ON_START = 4;
export const HEAD_ON_STEPS = 300;
/** The step the drives are set to hold the wheels still (the brakes), after the hit. */
export const HEAD_ON_BRAKE = 30;

/**
 * Two rovers at `±start` (rover b `dz` to the side) driven toward each other at `rotor` rad/s, on rock
 * of friction `friction`; the friction between the two craft is `friction` too, but no more than 0.5.
 */
export function headOn(rotor = HEAD_ON_ROTOR, start = HEAD_ON_START, steps = HEAD_ON_STEPS, friction = 0.8, dz = 0): Scene {
  const records: Uint8Array[] = [rockBytes(friction), contactBytes(Math.min(friction, 0.5), 2)];
  const n = counts();
  const spans: Span[] = [];
  const a = roverBytes(-start, 0, rotor);
  spans.push(append(records, a.bytes, n, 'rover-a'));
  const b = roverBytes(start, dz, -rotor);
  spans.push(append(records, b.bytes, n, 'rover-b'));
  for (const s of spans) records.push(flagsAll(n, s));
  return finish('head-on', steps, records, spans, () => undefined);
}

/**
 * The head-on pair launched: every node of rover a gets one step's force of `m·speed/dt` toward rover
 * b, and b's nodes `m·speedB/dt` toward a, so they start at speed only 4 m apart (a torque-capped drive
 * cannot reach 25 m/s in any run-up that fits the rock). The rotors hold the rolling speed `rotor`
 * until step `brake`, then hold the wheels still (no brake when `brake` is 0).
 */
export function headOnLaunched(speed = HEAD_ON_SPEED, start = HEAD_ON_START, steps = HEAD_ON_STEPS, friction = 0.8, speedB = speed, dz = 0, rotor = HEAD_ON_ROTOR, brake = HEAD_ON_BRAKE): Scene {
  const scene = headOn(rotor, start, steps, friction, dz);
  const batch = new CommandBatch();
  const a = scene.spans[0]!;
  const b = scene.spans[1]!;
  for (let i = 0; i < a.nodes; i++) batch.addForce(a.node0 + i, (scene.mass[a.node0 + i]! * speed) / DT, 0, 0);
  for (let i = 0; i < b.nodes; i++) batch.addForce(b.node0 + i, -(scene.mass[b.node0 + i]! * speedB) / DT, 0, 0);
  const stop = new CommandBatch();
  for (let k = 0; k < 8; k++) stop.setJointTarget(k, JOINT_ROTOR, 0, 0, ROVER_CAP);
  const held = stop.bytes.slice();
  return { ...scene, name: 'head-on', setup: joinBytes([scene.setup, batch.bytes]), script: (s) => (brake > 0 && s === brake ? held : undefined) };
}

/**
 * The momentum case: rover a at 25 m/s, rover b at 15 m/s and 0.3 m to the side, with friction zero
 * on the rock and between the craft. The rotors hold the wheels still, which is a force inside each
 * rover; the rock can only push up and gravity only pulls down, so the pair's horizontal momentum and
 * its angular momentum about the vertical axis have nothing outside them to change them. (Craft
 * friction would: it pushes two point masses sideways that sit apart along the contact normal, a
 * couple that real spheres would turn into spin and point masses cannot.)
 */
export function headOnFree(steps = 120): Scene {
  return { ...headOnLaunched(HEAD_ON_SPEED, HEAD_ON_START, steps, 0, 15, 0.3, 0, 0), name: 'head-on-free' };
}

// --- Scene 3: the plane flown into the tall rocket on its clamp ---------------------------------

export const PLANE_SPEED = 60;
export const PLANE_STEPS = 240;
/** The plane's centre of mass is this high, m, and starts this far before the rocket, m. */
export const PLANE_HEIGHT = 8;
export const PLANE_RANGE = 24;
/** The plane's side offset, m: its left wing crosses the rocket about a third out. */
export const PLANE_OFFSET = 3.5;

export function planeIntoRocket(planeText: string, rocketText: string, steps = PLANE_STEPS, offset = PLANE_OFFSET, height = PLANE_HEIGHT): Scene {
  const records: Uint8Array[] = [rockBytes()];
  const n = counts();
  const spans: Span[] = [];
  const flight = preparePlaneFlight(planeText, { speed: PLANE_SPEED, height, sleeping: false });
  const hit = new CommandBatch();
  compileCollide(hit, flight.craft);
  spans.push(append(records, joinBytes([flight.setup.bytes, hit.bytes]), n, 'plane', [offset, 0, -PLANE_RANGE]));
  const rocket = append(records, compiled(rocketText), n, 'rocket');
  spans.push(rocket);
  const clamp = new CommandBatch();
  for (const i of prepareTallRocket(rocketText).clamp) clamp.setInvMass(rocket.node0 + i, 0);
  records.push(clamp.bytes.slice());
  return finish('plane-into-rocket', steps, records, spans, () => undefined);
}

// --- Measurement --------------------------------------------------------------------------------

/**
 * One yield or break after the first craft contact: step, beam, craft index, where its midpoint was,
 * and `low`, the height of its lower end (m). `dist` is where on the craft it happened: the distance
 * from that craft's touching node to the beam's nearest point, both taken in the shape the craft had
 * at the first contact step (so a piece flying off does not count as far). `world` is the same
 * distance taken from the contact point at the event step.
 */
export interface Hit {
  kind: number;
  step: number;
  beam: number;
  craft: number;
  dist: number;
  world: number;
  low: number;
  at: [number, number, number];
}

/** What a run saw. */
export interface Metrics {
  /** First `EVENT_CONTACT_BEGAN` between two craft: step, the closest node pair (one in craft 0, one in craft 1) and its midpoint. */
  contactStep: number;
  contact: [number, number, number] | null;
  touch: [number, number];
  /** Every node's position at the contact step. */
  shape: Float64Array | null;
  /** Yield and break events from the contact on (see `Hit`). Events before it are counted in `before`. */
  hits: Hit[];
  before: number;
  freezes: number;
  splits: number;
  breaches: { step: number; compartment: number; area: number }[];
  /** Per step: centre of mass (x, y, z) of craft `k`. */
  com: Float64Array[];
  /** Fastest node over the run, from its move over one step, m/s (the core clamps at 1000). */
  fastest: number;
  ms: number;
  hash: bigint;
}

function craftOf(scene: Scene, node: number): number {
  return scene.spans.findIndex((s) => node >= s.node0 && node < s.node0 + s.nodes);
}

/**
 * Runs `scene` in `core`, recording it (checkpoint every 60 steps) and measuring it; `each` sees the
 * world after every step, before it is freed.
 */
export function runScene(core: Core, scene: Scene, each?: (world: World, step: number) => void): { recording: Recording; metrics: Metrics } {
  const world = new World(core);
  const rec = new Recorder(world);
  const setup = CommandBatch.fromBytes(scene.setup);
  if (rec.setup(setup).rejected !== 0) throw new Error(`${scene.name}: a setup command was rejected`);
  const m: Metrics = { contactStep: -1, contact: null, touch: [-1, -1], shape: null, hits: [], before: 0, freezes: 0, splits: 0, breaches: [], com: scene.spans.map(() => new Float64Array(3 * scene.steps)), fastest: 0, ms: 0, hash: 0n };
  const t0 = performance.now();
  let last = world.positions();
  for (let s = 0; s < scene.steps; s++) {
    const bytes = s === 0 ? undefined : scene.script(s);
    rec.step(bytes === undefined ? undefined : CommandBatch.fromBytes(bytes));
    const p = world.positions();
    for (let i = 0; 3 * i < p.length; i++) {
      const v = Math.hypot(p[3 * i]! - last[3 * i]!, p[3 * i + 1]! - last[3 * i + 1]!, p[3 * i + 2]! - last[3 * i + 2]!) / DT;
      if (v > m.fastest) m.fastest = v;
    }
    last = p;
    const events = world.events();
    const touch = events.find((e: CoreEvent) => e.kind === EVENT_CONTACT_BEGAN);
    if (m.contact === null && touch !== undefined && scene.spans.length >= 2) {
      m.contactStep = s;
      const pair = closestPair(scene, p);
      m.contact = pair.mid;
      m.touch = pair.nodes;
      m.shape = p.slice();
    }
    for (const e of events) {
      if (e.kind === EVENT_FREEZE) m.freezes++;
      else if (e.kind === EVENT_SPLIT) m.splits++;
      else if (e.kind === EVENT_COMPARTMENT_BREACHED) m.breaches.push({ step: s, compartment: e.index, area: e.value });
      else if ((e.kind === EVENT_YIELD || e.kind === EVENT_BREAK) && m.shape === null) m.before++;
      else if (e.kind === EVENT_YIELD || e.kind === EVENT_BREAK) {
        const a = scene.ends[2 * e.index]!;
        const b = scene.ends[2 * e.index + 1]!;
        const at: [number, number, number] = [0, 1, 2].map((k) => (p[3 * a + k]! + p[3 * b + k]!) / 2) as [number, number, number];
        const pa: [number, number, number] = [p[3 * a]!, p[3 * a + 1]!, p[3 * a + 2]!];
        const pb: [number, number, number] = [p[3 * b]!, p[3 * b + 1]!, p[3 * b + 2]!];
        const craft = craftOf(scene, a);
        const q = m.shape!;
        const node = (i: number): [number, number, number] => [q[3 * i]!, q[3 * i + 1]!, q[3 * i + 2]!];
        const dist = toSegment(node(m.touch[Math.min(craft, 1)]!), node(a), node(b));
        m.hits.push({ kind: e.kind, step: s, beam: e.index, craft, dist, world: toSegment(m.contact!, pa, pb), low: Math.min(pa[1], pb[1]), at });
      }
    }
    for (const [k, span] of scene.spans.entries()) {
      let mass = 0;
      const c = [0, 0, 0];
      for (let i = span.node0; i < span.node0 + span.nodes; i++) {
        const w = scene.mass[i]!;
        mass += w;
        for (let d = 0; d < 3; d++) c[d]! += w * p[3 * i + d]!;
      }
      for (let d = 0; d < 3; d++) m.com[k]![3 * s + d] = c[d]! / mass;
    }
    each?.(world, s);
  }
  m.ms = (performance.now() - t0) / scene.steps;
  const recording = rec.finish();
  m.hash = recording.finalHash;
  world.free();
  return { recording, metrics: m };
}

/** Distance from `c` to the segment `a`–`b`. */
export function toSegment(c: readonly number[], a: readonly number[], b: readonly number[]): number {
  const d = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const e = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  const dd = d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]!;
  const t = dd > 0 ? Math.min(1, Math.max(0, (d[0]! * e[0]! + d[1]! * e[1]! + d[2]! * e[2]!) / dd)) : 0;
  return Math.hypot(e[0]! - t * d[0]!, e[1]! - t * d[1]!, e[2]! - t * d[2]!);
}

/** The closest pair of nodes, one in each of the first two craft, and the midpoint. */
function closestPair(scene: Scene, p: Float64Array): { nodes: [number, number]; mid: [number, number, number] } {
  const a = scene.spans[0]!;
  const b = scene.spans[1]!;
  let best = Infinity;
  let mid: [number, number, number] = [0, 0, 0];
  let nodes: [number, number] = [-1, -1];
  for (let i = a.node0; i < a.node0 + a.nodes; i++) {
    for (let j = b.node0; j < b.node0 + b.nodes; j++) {
      const d = Math.hypot(p[3 * i]! - p[3 * j]!, p[3 * i + 1]! - p[3 * j + 1]!, p[3 * i + 2]! - p[3 * j + 2]!);
      if (d < best) {
        best = d;
        mid = [0, 1, 2].map((k) => (p[3 * i + k]! + p[3 * j + k]!) / 2) as [number, number, number];
        nodes = [i, j];
      }
    }
  }
  return { nodes, mid };
}

// --- Scene 4: the raft rammed by a tank in still water ------------------------------------------

/**
 * The tank's speed, m/s. The stated 5 m/s breaks nothing, for the reason given at `HEAD_ON_SPEED`:
 * the raft's hull first breaches at 18 m/s. At 30 m/s, with the tank riding low (`RAM_DEPTH`), both
 * craft break a member at the contact and the hole is under the waterline, so the compartment floods
 * (28 m/s to 32 m/s and a depth of 1.05 m to 1.15 m all do the same).
 */
export const RAM_SPEED = 30;
/** Height of the tank's bottom ring, m (the water is at 0): low enough that the hole it tears is under water. */
export const RAM_DEPTH = -1.1;
export const RAM_STEPS = 300;
export const RAM_RANGE = 3;

/**
 * The raft in still water and a lone tank `range` m before it on its axis x, given `speed` toward it by
 * a one-step force (m·v/dt on every node). The tank floats low (its bottom ring at `y`).
 */
export function raftRammed(raftText: string, steps = RAM_STEPS, speed = RAM_SPEED, range = RAM_RANGE, y = RAM_DEPTH, z = 1.4): Scene {
  const water = new CommandBatch();
  addSea(water, 0);
  const records: Uint8Array[] = [water.bytes.slice(), contactBytes(0.5, 2)];
  const n = counts();
  const spans: Span[] = [];
  spans.push(append(records, compiled(raftText), n, 'raft'));
  const tankText = placeCraft(onePartCraft('tank', TANK), { x: -0.55 - range, y, z, yaw: 0 });
  spans.push(append(records, compiled(tankText), n, 'tank'));
  const scene = finish('raft-rammed', steps, records, spans, () => undefined);
  const b = new CommandBatch();
  const t = spans[1]!;
  for (let i = 0; i < t.nodes; i++) b.addForce(t.node0 + i, (scene.mass[t.node0 + i]! * speed) / DT, 0, 0);
  return { ...scene, setup: joinBytes([scene.setup, b.bytes]) };
}

// --- Fixtures -----------------------------------------------------------------------------------

/**
 * The scenes `scripts/collision-recordings.mjs` writes to `test/fixtures/` and the tests replay:
 * `scene` runs one, given the core and a reader of fixture files by name.
 */
export const COLLISION_FIXTURES: readonly { file: string; scene: (core: Core, fixture: (name: string) => string) => ReturnType<typeof runScene> }[] = [
  { file: 'collide-hopper.rcrd', scene: (core, fixture) => runScene(core, hopperOnRover(fixture(HOPPER_FILE))) },
  { file: 'collide-head-on.rcrd', scene: (core) => runScene(core, headOnLaunched()) },
  { file: 'collide-head-on-free.rcrd', scene: (core) => runScene(core, headOnFree()) },
];
