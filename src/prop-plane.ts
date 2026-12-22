/**
 * Purpose: plan 039, phase 39.9: a small propeller plane of live beams on the same rotor part as the
 * helicopters, turned to face forward. It flies on the core's wing strips under a simple host pilot,
 * or stands on its gear held by chocks while its propeller blows on what is behind it.
 * Value: a propeller that hits the ground shatters, throws its blades and twists the airframe by the
 * code a helicopter's rotor uses, and its blast pushes the same characters and loose things.
 *
 * The plane faces +x, up is +y and its right wing is +z. About 1,100 kg, 10 m of span, a 2.4 m propeller.
 * Host maths: `+ - * /`, `sqrt` and `rotor.ts`'s sine, so a run's commands are the same bytes
 * everywhere, and its recording replays with no pilot.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { EVENT_BREAK } from './core.ts';
import { prepareFlight, type Flight } from './flight.ts';
import { Frame, massCentre } from './helicopter.ts';
import { partNodes } from './landing.ts';
import type { CustomAero, CustomParams } from './parts/custom.ts';
import { Recorder, type Recording } from './recording.ts';
import { RHO0, sinCos, SpinningRotor, type V3 } from './rotor.ts';
import { addCouple, blowStreams, buildScene, joinedTo, RotorRig, takeKick, type MountedRotor, type RotorScene, type RotorSceneBuilder } from './rotor-rig.ts';
import { flatTerrain, heightAt, type Terrain } from './terrain.ts';
import { World } from './world.ts';

const DT = 1 / 60;
const G = 9.81;
/** Cruise speed, m/s. */
export const PROP_CRUISE = 48;
/** The propeller **[assumption]**: a 2.4 m, three-blade propeller with 8 kN of static thrust. */
export const PROPELLER = { radius: 1.2, blades: 3, bladeMass: 6, maxThrust: 8000, tipSpeed: 250, wakeRadii: 15 } as const;
/** Height of the propeller shaft over the wheels, m. */
const SHAFT = 1.6;
/** Largest control deflection, radians. */
const MAX_DEFLECTION = 0.35;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => mul(a, 1 / Math.sqrt(dot(a, a)));
const at = (p: Float64Array, i: number): V3 => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];
const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));

/** Which way each strip's deflection goes for a positive control (nose up, roll right, nose left). */
interface Strip {
  element: number;
  control: 'elevator' | 'aileron' | 'rudder';
  sign: number;
}

/** The airframe: five fuselage frames, two strut-braced wings, a tail, a tricycle gear and the engine. */
function airframe(): { params: CustomParams; strips: Strip[]; feet: string[]; frames: string[][]; skins: string[][] } {
  const f = new Frame();
  const A = 0.0005;
  const T = 0.0003;
  /** Wing members: carbon, stiff and brittle, so a wing that hits something snaps. */
  const C = 0.00012;
  const corners = ['tl', 'tr', 'br', 'bl'];
  const skins: string[][] = [];
  /** Every pair between two sections, and each section's own ring and diagonals. */
  const bay = (a: string[], b: string[], area: number, material?: 'carbon') => {
    for (const p of a) for (const q of b) f.m(p, q, area, material);
  };
  const ring = (r: string[], area: number, material?: 'carbon') => {
    for (const [i, p] of r.entries()) for (const q of r.slice(i + 1)) f.m(p, q, area, material);
  };
  // Fuselage frames from the firewall aft: x, half size, node mass.
  const shape = [[1.5, 0.5, 45], [0.35, 0.5, 38], [-1.25, 0.5, 30], [-2.8, 0.36, 10], [-4.8, 0.2, 8]] as const;
  const frames = shape.map(([x, h, m], k) => corners.map((c) => f.p(`f${k}${c}`, [x, SHAFT + (c[0] === 't' ? h : -h), c[1] === 'l' ? -h : h], m)));
  for (const [k, r] of frames.entries()) {
    ring(r, k > 2 ? T : A);
    if (k > 0) {
      const q = frames[k - 1]!;
      bay(q, r, k > 2 ? T : A);
      for (let j = 0; j < 4; j++) skins.push([q[j]!, q[(j + 1) % 4]!, r[(j + 1) % 4]!, r[j]!]);
    }
  }
  // The engine: a block inside the firewall bay and the propeller hub ahead of it.
  f.p('eng', [1.0, SHAFT, 0], 70);
  f.p('prop', [2.2, SHAFT, 0], 50 + PROPELLER.blades * PROPELLER.bladeMass);
  for (const c of [...frames[0]!, ...frames[1]!]) f.m('eng', c, A);
  for (const c of frames[0]!) f.m('prop', c, A);
  f.m('eng', 'prop', A);
  // Gear: a nose leg and two main legs behind the mass centre, each foot braced to four corners.
  f.p('gn', [1.5, 0, 0], 20);
  for (const c of ['f0bl', 'f0br', 'f1bl', 'f1br']) f.m('gn', c, A);
  for (const [s, z] of [['l', -1.2], ['r', 1.2]] as const) {
    f.p(`g${s}`, [-0.6, 0, z], 25);
    for (const c of ['f1bl', 'f1br', 'f2bl', 'f2br', `f2t${s}`]) f.m(`g${s}`, c, A);
  }
  const aero: CustomAero[] = [];
  const strips: Strip[] = [];
  // Wings: spars along the leading and trailing edges, in line with frames 1 and 2, top and bottom booms.
  // The front spar sits 0.1 m higher: 3.6 degrees of incidence.
  const chord = 1.6;
  const stationZ = [0.5, 1.9, 3.4, 5];
  const aspect = 100 / (10 * chord);
  for (const [s, side] of [['l', -1], ['r', 1]] as const) {
    let prev = [`f1t${s}`, `f1b${s}`, `f2t${s}`, `f2b${s}`];
    for (let k = 1; k < stationZ.length; k++) {
      const z = side * stationZ[k]!;
      const m = [14, 13, 12][k - 1]!;
      const here = [f.p(`w${s}${k}ft`, [0.35, 2.2, z], m), f.p(`w${s}${k}fb`, [0.35, 1.96, z], m), f.p(`w${s}${k}rt`, [-1.25, 2.1, z], m), f.p(`w${s}${k}rb`, [-1.25, 1.86, z], m)];
      ring(here, C, 'carbon');
      bay(prev, here, C, 'carbon');
      const outer = k === stationZ.length - 1;
      skins.push([prev[0]!, here[0]!, here[2]!, prev[2]!]);
      if (k > 1) skins.push([prev[1]!, here[1]!, here[3]!, prev[3]!]);
      // Three parts front to one rear puts the lift at a quarter chord.
      const nodes = [...prev, ...here].map((point, i) => ({ point, weight: i % 4 < 2 ? 3 : 1 }));
      // The incidence is read between the booms of the outer section; span runs so that lift is +y.
      const frame = side > 0 ? [here[2]!, here[0]!, here[0]!, prev[0]!] : [here[2]!, here[0]!, prev[0]!, here[0]!];
      const width = stationZ[k]! - (k === 1 ? 0 : stationZ[k - 1]!);
      if (outer) strips.push({ element: aero.length, control: 'aileron', sign: -side });
      aero.push({ kind: 'strip', segment: 0, coef: [width * chord, aspect, 0.02, outer ? 0.5 : 0, 0.008], nodes, frame, ...(outer ? { control: 'aileron' as const } : {}) });
      prev = here;
    }
  }
  // Tailplane halves and a fin, each two spars braced over the last bay's corners.
  const last = frames[4]!;
  const tailplane = (id: string, tipFront: V3, tipRear: V3, area: number, aspectRatio: number, control: 'elevator' | 'rudder', root: [string, string], side: number) => {
    const a = f.p(`${id}f`, tipFront, 7);
    const b = f.p(`${id}r`, tipRear, 7);
    skins.push([root[0], a, b, root[0]]);
    f.m(a, b, T);
    for (const c of last) {
      f.m(a, c, T);
      f.m(b, c, T);
    }
    for (const c of frames[3]!) f.m(a, c, T);
    strips.push({ element: aero.length, control, sign: control === 'elevator' ? -1 : 1 });
    aero.push({ kind: 'strip', segment: 0, coef: [area, aspectRatio, 0.02, 0.6, 0.008], nodes: [a, b, ...last].map((point) => ({ point, weight: 1 })), frame: side > 0 ? [b, a, a, root[0]] : [b, a, root[0], a], control });
  };
  tailplane('tr', [-4.3, SHAFT, 1.7], [-5.1, SHAFT, 1.7], 1.5, 4, 'elevator', ['f4tr', 'f4br'], 1);
  tailplane('tl', [-4.3, SHAFT, -1.7], [-5.1, SHAFT, -1.7], 1.5, 4, 'elevator', ['f4tl', 'f4bl'], -1);
  // The fin's normal is chord x span = x × y = +z: a positive deflection pushes the tail right, the nose left.
  tailplane('fn', [-4.4, SHAFT + 1.5, 0], [-5.1, SHAFT + 1.5, 0], 1.3, 2, 'rudder', ['f4tl', 'f4tr'], -1);
  // The fuselage's own drag and side force.
  const body = frames.slice(0, 4).flat();
  aero.push({ kind: 'station', segment: 0, coef: [1, 0.35, 0.3, 5, 0], nodes: body.map((point) => ({ point, weight: 1 })), frame: ['f3tl', 'f0tl'] });
  return {
    params: { material: 'aluminium', points: f.points, members: f.members, aero, thrusters: [{ tail: 'eng', head: 'prop', maxThrust: PROPELLER.maxThrust }] },
    strips,
    feet: ['gn', 'gl', 'gr'],
    frames,
    skins,
  };
}

/** The mass centre of the plane as drawn, for tuning its balance. */
export function propPlaneBalance(): { centre: V3; mass: number } {
  const { points } = airframe().params;
  return { centre: massCentre(points), mass: points.reduce((a, p) => a + p.mass, 0) };
}

/** The craft file text of the plane, wheels at height `y` over the origin's ground, at `x`. */
export function propPlaneCraft(x = 0, y = 0.06): string {
  return JSON.stringify({ format: 'ribcage-craft', version: 5, root: 'plane', place: { x, y, z: 0, yaw: 0, pitch: 0 }, parts: [{ id: 'plane', type: 'custom', params: airframe().params }], joins: [] });
}

/** The plane's motion: mass centre, velocity and body axes. */
export interface PropPlaneState {
  centre: V3;
  velocity: V3;
  speed: number;
  fwd: V3;
  up: V3;
  right: V3;
}

export interface PropPlaneOptions {
  /** `'held'`: on its wheels, chocked, engine idling. `'fly'`: in the air at cruise. */
  mode: 'held' | 'fly';
  /** Where the plane starts along x, m. */
  x?: number;
  /** Height of the wheels at an air start, m. */
  height?: number;
  scene?: RotorSceneBuilder;
}

/** The propeller once built. */
interface Propeller extends MountedRotor {
  thruster: number;
  feet: number[];
}

/**
 * The plane one step at a time. Held: `throttle` (0 to 1) runs the engine up. Flying: the pilot holds
 * `slope`, the climb angle in radians, wings level and heading straight, at cruise speed.
 * After its propeller is gone the pilot lets go of everything.
 */
export class PropPlaneSim {
  readonly flight: Flight;
  readonly world: World;
  readonly rig: RotorRig;
  readonly prop: Propeller;
  readonly mode: 'held' | 'fly';
  readonly scene: RotorScene | null;
  readonly mass: number;
  readonly broken = new Set<number>();
  /** Quads of nodes (a triangle repeats one) that make the plane's outer skin, for drawing. */
  readonly skins: number[][];
  readonly terrain: Terrain;
  /** Engine demand while held, 0 to 1. */
  throttle = 0;
  /** Climb angle the pilot flies, radians (negative dives). */
  slope = 0;
  tick = 0;
  breaks = 0;
  readonly #strips: Strip[];
  readonly #frames: number[][];
  readonly #rec: Recorder;
  #prev: PropPlaneState;
  /** Slow trims the pilot learns: pitch above the path, radians, and thrust, N. */
  #alpha = 0.02;
  #cruise = 1500;

  constructor(core: Core, options: PropPlaneOptions) {
    this.mode = options.mode;
    const frame = airframe();
    const x = options.x ?? 0;
    this.terrain = flatTerrain(201, 201, -400, -400, 4);
    this.flight = prepareFlight(propPlaneCraft(x, this.mode === 'fly' ? (options.height ?? 60) : 0.06), this.terrain, { rigid: false, aero: true });
    const craft = this.flight.loaded.craft;
    const nodes = partNodes(craft, 'plane');
    const ids = new Map(frame.params.points.map((p, i) => [p.id, nodes[i]!]));
    const node = (id: string) => ids.get(id)!;
    this.#strips = frame.strips;
    this.skins = frame.skins.map((q) => q.map(node));
    this.#frames = frame.frames.map((r) => r.map(node));
    this.mass = craft.nodes.reduce((a, n) => a + n.mass, 0);
    const setup = this.flight.setup;
    let count = craft.nodes.length;
    if (this.mode === 'held') {
      // Chocks: each wheel tied to three fixed points in the ground round it.
      for (const id of frame.feet) {
        const p = craft.nodes[node(id)]!;
        for (const [dx, dy, dz] of [[-0.5, 0, 0], [0.25, 0, 0.45], [0.25, 0, -0.45]] as const) {
          setup.addNode(p.x + dx, p.y + dy, p.z + dz, 0, 0.02);
          setup.addBeam(node(id), count++, { rest: Math.sqrt(dx * dx + dy * dy + dz * dz), compliance: 1e-7, damping: 500, yieldStrain: 1, breakStrain: 2 });
        }
      }
    } else {
      // The air start: one step's force gives every node cruise speed and holds its weight.
      for (const [i, n] of craft.nodes.entries()) setup.addForce(i, (n.mass * PROP_CRUISE) / DT, n.mass * G, 0);
    }
    this.scene = options.scene ? buildScene(setup, count, craft.beams.length, options.scene) : null;
    const spin = new SpinningRotor({ ...PROPELLER, sense: 1 });
    blowStreams(setup, [{ thruster: 0, spin }], craft.nodes.length);
    this.world = new World(core);
    this.#rec = new Recorder(this.world);
    const res = this.#rec.setup(setup);
    if (res.rejected > 0) {
      this.world.free();
      throw new Error(`${res.rejected} setup records refused`);
    }
    this.prop = { spec: { name: 'propeller' }, thruster: 0, tail: node('eng'), head: node('prop'), feet: [...this.#frames[0]!, ...this.#frames[1]!], spin, attached: true, kick: 0, kickSteps: 0, own: new Set() };
    this.rig = new RotorRig([this.prop], craft.nodes, this.scene, this.world.positions(), (px, pz) => heightAt(this.terrain, px, pz));
    this.#prev = this.state();
  }

  get pos(): Float64Array {
    return this.rig.pos;
  }

  /** Reads the plane's motion from its fuselage and node masses. */
  state(): PropPlaneState {
    const { pos, prev } = this.rig;
    let c: V3 = [0, 0, 0];
    let v: V3 = [0, 0, 0];
    let m = 0;
    for (let i = 0; i < this.flight.loaded.craft.nodes.length; i++) {
      const w = this.rig.mass[i]!;
      const p = at(pos, i);
      c = add(c, mul(p, w));
      v = add(v, mul(sub(p, at(prev, i)), w / DT));
      m += w;
    }
    const mid = (r: number[]) => mul(r.reduce<V3>((a, n) => add(a, at(pos, n)), [0, 0, 0]), 1 / r.length);
    const fwd = unit(sub(mid(this.#frames[0]!), mid(this.#frames[3]!)));
    // Frame corners run top left, top right, bottom right, bottom left.
    const [tl, tr, br, bl] = this.#frames[1]!.map((n) => at(pos, n)) as [V3, V3, V3, V3];
    let right = sub(add(tr, br), add(tl, bl));
    right = unit(sub(right, mul(fwd, dot(right, fwd))));
    const velocity = mul(v, 1 / m);
    return { centre: mul(c, 1 / m), velocity, speed: Math.sqrt(dot(velocity, velocity)), fwd, up: cross(right, fwd), right };
  }

  /** The pilot: elevator, ailerons and rudder for the path, and the thrust wanted. */
  #fly(batch: CommandBatch, s: PropPlaneState): number {
    const lost = !this.prop.spin.intact;
    let elevator = 0;
    let aileron = 0;
    let rudder = 0;
    let want = 0;
    if (!lost && this.tick > 0) {
      // Body rates from how the axes move.
      const q = dot(sub(s.fwd, this.#prev.fwd), s.up) / DT;
      const roll = dot(sub(s.up, this.#prev.up), s.right) / DT;
      const yawRight = dot(sub(s.fwd, this.#prev.fwd), s.right) / DT;
      const climb = s.velocity[1] / Math.max(1, s.speed);
      const [goal] = sinCos(this.slope);
      this.#alpha = Math.max(-0.1, Math.min(0.2, this.#alpha + clamp(goal - climb, 0.1) * 0.8 * DT));
      const [pitch] = sinCos(this.slope + this.#alpha + clamp(goal - climb, 0.15));
      elevator = clamp(1.2 * (pitch - s.fwd[1]) - 0.35 * q, MAX_DEFLECTION);
      aileron = clamp(0.8 * s.right[1] - 0.2 * roll, MAX_DEFLECTION);
      rudder = clamp(0.8 * s.fwd[2] + 0.3 * yawRight, MAX_DEFLECTION);
      const slow = PROP_CRUISE - s.speed;
      this.#cruise = Math.max(0, Math.min(PROPELLER.maxThrust, this.#cruise + 150 * slow * DT));
      want = Math.max(0, this.#cruise + this.mass * 0.6 * slow);
    }
    const controls = { elevator, aileron, rudder };
    for (const e of this.#strips) batch.setAeroDeflection(e.element, e.sign * controls[e.control]);
    return want;
  }

  step(): void {
    const batch = new CommandBatch();
    this.rig.strike(batch, this.tick, { node: this.world.nodeCount, beam: this.world.beamCount, element: this.world.aeroCount });
    this.scene?.script?.(this.tick, batch);
    const s = this.state();
    const want = this.mode === 'fly' ? this.#fly(batch, s) : this.throttle * PROPELLER.maxThrust;
    const r = this.prop;
    r.spin.powered = r.attached;
    const f = this.rig.frameOf(r);
    const T = r.spin.deliver(r.attached ? want : 0, RHO0, DT, dot(s.velocity, f.axis));
    batch.setThrottle(r.thruster, T / PROPELLER.maxThrust);
    const Q = takeKick(r) - r.spin.motorTorque;
    if (Q !== 0) addCouple(batch, this.pos, r.feet, f.axis, Q);
    this.#prev = s;
    this.#rec.step(batch);
    let changed = false;
    for (const e of this.world.events()) if (e.kind === EVENT_BREAK) {
      this.breaks++;
      this.broken.add(e.index);
      changed = true;
    }
    if (changed) r.attached = joinedTo(this.flight.loaded.craft, this.broken, this.#frames[2]!, r.head);
    this.rig.moved(this.world.positions());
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
