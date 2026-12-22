/**
 * Purpose: plan 039, phase 39.9: the rotors of one craft and everything they touch. It runs, each step,
 * what `rotor.ts` offers for a single rotor: the blade strikes and the blade pieces' bookkeeping. The
 * wash is the core's: `buildScene` gives bodies drag and `blowStreams` makes the thrusters blow. `HeliSim` and `PropPlaneSim` both fly on it.
 * Value: a helicopter's rotor and a plane's propeller crash and blow by the same code, so a consuming
 * game mounts either on its own craft by giving the nodes at the shaft's ends.
 */

import { CMD_ADD_AERO_ELEMENT, COMMAND_BYTES, type CommandBatch } from './commands.ts';
import { AERO_DRAG } from './parts/aero.ts';
import type { World } from './world.ts';
import { findHits, KICK_SECONDS, strike, type BladePiece, type RotorFrame, type SpinningRotor, type StrikeResult, type V3 } from './rotor.ts';

const DT = 1 / 60;
/** Node radius of a blade piece, m (as `rotor.ts` adds them). */
const PIECE_RADIUS = 0.06;
/** A blade's chord as a share of its radius, and a tumbling blade's drag coefficient **[assumption]**. */
const BLADE_CHORD = 0.08;
const PIECE_CD = 0.6;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => mul(a, 1 / Math.sqrt(dot(a, a)));
const at = (p: Float64Array, i: number): V3 => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];

/** A node a scene adds beside the craft: its mass and radius, and its drag area, m², for any wind to push (0 for none). */
export interface SceneBody {
  node: number;
  mass: number;
  radius: number;
  area: number;
}

/** What a scene added: every node it made, whether everything collides, and commands for each step. */
export interface RotorScene {
  bodies: SceneBody[];
  /** Make every node (craft and scene) a collision surface, so the craft can hit what stands round it. */
  collide?: boolean;
  /** One past the last node the scene added, when some of its nodes are not in `bodies`. */
  nodeEnd?: number;
  script?: (step: number, batch: CommandBatch) => void;
  /** The bodies' drag elements, `[first, end)`; `buildScene` fills it in. */
  drag?: [number, number];
}

/** Adds a scene's things to the setup after the craft; `first` is where its numbering starts. */
export type RotorSceneBuilder = (batch: CommandBatch, first: { node: number; segment: number; joint: number; character: number }) => RotorScene;

/** How many aero elements a batch adds. */
export function elementsIn(batch: CommandBatch): number {
  const { bytes } = batch;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let n = 0;
  for (let o = 0; o < bytes.byteLength; o += COMMAND_BYTES) if (v.getUint32(o, true) === CMD_ADD_AERO_ELEMENT) n++;
  return n;
}

/** Gives a node drag, so every wind pushes it: weather, storms and engine streams alike. */
export function addDrag(batch: CommandBatch, element: number, node: number, area: number): void {
  batch.addAeroElement(AERO_DRAG, [area]);
  batch.addAeroNode(element, node, 1);
}

/** Makes each rotor's thruster blow its wash. `craftNodes` is the craft's node count, from node 0: it does not feel its own. */
export function blowStreams(setup: CommandBatch, rotors: readonly { thruster: number; spin: SpinningRotor }[], craftNodes: number): void {
  for (const r of rotors) setup.setStream(r.thruster, { radius: r.spin.d.radius, reach: r.spin.d.wakeRadii, craft: { first: 0, count: craftNodes } });
}

/** Builds a scene into a craft's setup and, when it asks, turns contact on for every node and the craft's beams. */
export function buildScene(setup: CommandBatch, craftNodes: number, craftBeams: number, build: RotorSceneBuilder): RotorScene {
  const scene = build(setup, { node: craftNodes, segment: 0, joint: 0, character: 0 });
  const from = elementsIn(setup);
  let element = from;
  for (const b of scene.bodies) if (b.area > 0) addDrag(setup, element++, b.node, b.area);
  scene.drag = [from, element];
  if (scene.collide) {
    const total = Math.max(craftNodes, scene.nodeEnd ?? 0, ...scene.bodies.map((b) => b.node + 1));
    setup.setContact(0.9, 2);
    setup.allCollide('nodes', Array.from({ length: total }, () => true));
    setup.allCollide('beams', Array.from({ length: craftBeams }, () => true));
  }
  return scene;
}

/** A rotor on a craft: its spin and the nodes at its shaft's ends (thrust runs tail to head). */
export interface MountedRotor {
  spec: { name: string };
  tail: number;
  head: number;
  spin: SpinningRotor;
  /** Whether the rotor head is still joined to the craft. */
  attached: boolean;
  /** Twist from a strike still to give the airframe, N·m along the axis, and for how many more steps. */
  kick: number;
  kickSteps: number;
  /** Nodes inside the blade circle at spawn (the head itself): never struck. */
  own: Set<number>;
}

/** Whether node `goal` is still joined to any node of `from` by unbroken beams. */
export function joinedTo(craft: { nodes: readonly unknown[]; beams: readonly { a: number; b: number }[] }, broken: ReadonlySet<number>, from: readonly number[], goal: number): boolean {
  const next: number[][] = Array.from({ length: craft.nodes.length }, () => []);
  for (const [i, b] of craft.beams.entries()) {
    if (broken.has(i)) continue;
    next[b.a]!.push(b.b);
    next[b.b]!.push(b.a);
  }
  const seen = new Uint8Array(craft.nodes.length);
  const stack = [...from];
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

/** Takes the next step's share of a strike's twist, N·m along the axis. */
export function takeKick(r: MountedRotor): number {
  if (r.kickSteps <= 0) return 0;
  r.kickSteps--;
  return r.kick;
}

/** A pure couple of `Q` N·m about `axis`, shared over `feet` by their distance from it. */
export function addCouple(batch: CommandBatch, pos: Float64Array, feet: readonly number[], axis: V3, Q: number): void {
  let c: V3 = [0, 0, 0];
  for (const f of feet) c = add(c, at(pos, f));
  c = mul(c, 1 / feet.length);
  const rr: V3[] = feet.map((f) => {
    const d = sub(at(pos, f), c);
    return sub(d, mul(axis, dot(d, axis)));
  });
  const sum = rr.reduce((a, d) => a + dot(d, d), 0);
  if (!(sum > 0)) return;
  // F_i = Q (axis x r_i) / Σ|r|²: sums to zero, moment Σ r_i x F_i = Q axis.
  for (const [k, f] of feet.entries()) {
    const F = mul(cross(axis, rr[k]!), Q / sum);
    batch.addForce(f, F[0], F[1], F[2]);
  }
}

/** The rotors of one craft and what their blades can hit. */
export class RotorRig {
  readonly rotors: readonly MountedRotor[];
  pos: Float64Array;
  /** Positions a step earlier, for velocities. */
  prev: Float64Array;
  /** Every node's mass and radius, the craft's then the scene's and the blade pieces'. */
  readonly mass: number[];
  readonly radius: number[];
  /** Nodes the blades may hit: the craft's own, then the scene's. */
  readonly targets: number[] = [];
  /** Blade pieces thrown off shattered rotors, and every strike, with the step it happened at. */
  readonly pieces: BladePiece[] = [];
  readonly strikes: (StrikeResult & { rotor: string; step: number })[] = [];
  readonly ground: (x: number, z: number) => number;
  readonly #collide: boolean;
  readonly #drag: readonly [number, number];

  constructor(rotors: readonly MountedRotor[], nodes: readonly { mass: number; radius: number }[], scene: RotorScene | null, pos: Float64Array, ground: (x: number, z: number) => number) {
    this.rotors = rotors;
    this.pos = this.prev = pos;
    this.ground = ground;
    this.#collide = scene?.collide ?? false;
    this.#drag = scene?.drag ?? [0, 0];
    this.mass = nodes.map((n) => n.mass);
    this.radius = nodes.map((n) => n.radius);
    for (let i = 0; i < nodes.length; i++) this.targets.push(i);
    for (const b of scene?.bodies ?? []) {
      this.mass[b.node] = b.mass;
      this.radius[b.node] = b.radius;
      this.targets.push(b.node);
    }
    // A rotor never strikes its own head: whatever sits in its circle at spawn.
    for (const r of rotors) {
      r.own.add(r.head);
      r.own.add(r.tail);
      for (const hit of findHits(this.frameOf(r), r.spin.d.radius, pos, this.radius, this.targets, () => -1e9)) r.own.add(hit.node);
    }
  }

  /** Where a rotor's hub is, which way it thrusts and how fast the hub moves. */
  frameOf(r: MountedRotor): RotorFrame {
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

  /** Takes the positions after a step. */
  moved(pos: Float64Array): void {
    this.prev = this.pos;
    this.pos = pos;
  }

  /** Checks each spinning rotor's blades against the ground and the targets; `next` is where new nodes, beams and aero elements start. */
  strike(batch: CommandBatch, step: number, next: { node: number; beam: number; element: number }): void {
    if (!this.rotors.some((r) => r.spin.intact)) return;
    const w = { ...next };
    const vel = this.velocities();
    for (const r of this.rotors) {
      if (!r.spin.intact) continue;
      const d = r.spin.d;
      const f = this.frameOf(r);
      const hits = findHits(f, d.radius, this.pos, this.radius, this.targets.filter((n) => !r.own.has(n)), this.ground, vel);
      if (hits.length === 0) continue;
      const res = strike(r.spin, f, hits, r.head, { pos: this.pos, vel, mass: this.mass, nextNode: w.node, nextBeam: w.beam, ground: this.ground, dt: DT }, batch);
      if (!res) continue;
      this.strikes.push({ ...res, rotor: r.spec.name, step });
      if (!res.shattered) continue;
      // A rotor still on its mast twists the airframe as its blades stop; a torn-off one has nothing to twist.
      r.kickSteps = r.attached ? Math.round(KICK_SECONDS / DT) : 0;
      r.kick = r.attached ? res.kick / KICK_SECONDS : 0;
      this.mass[r.head] = Math.max(0.25 * this.mass[r.head]!, this.mass[r.head]! - d.blades * d.bladeMass);
      for (const piece of res.pieces) {
        this.pieces.push(piece);
        for (const n of piece.nodes) {
          this.mass[n] = d.bladeMass / piece.nodes.length;
          this.radius[n] = PIECE_RADIUS;
          addDrag(batch, w.element++, n, (PIECE_CD * BLADE_CHORD * d.radius * d.radius) / piece.nodes.length);
        }
        if (this.#collide) {
          batch.setCollide('nodes', piece.nodes[0]!, piece.nodes.map(() => true));
          batch.setCollide('beams', piece.beams[0]!, piece.beams.map(() => true));
        }
        w.node += piece.nodes.length;
        w.beam += piece.beams.length;
      }
    }
  }

  /** Force of the air on the scene's people and boxes on the last step, N, summed over their nodes (0 before the first step). */
  windForce(world: World): number {
    const { force } = world.aero();
    let sum = 0;
    for (let e = this.#drag[0]; e < Math.min(this.#drag[1], force.length / 3); e++) sum += Math.sqrt(force[3 * e]! ** 2 + force[3 * e + 1]! ** 2 + force[3 * e + 2]! ** 2);
    return sum;
  }

  /** Farthest blade piece from a point, horizontal metres (0 with none). */
  farthestPiece(from: V3): number {
    let far = 0;
    for (const piece of this.pieces) for (const n of piece.nodes) far = Math.max(far, Math.sqrt((this.pos[3 * n]! - from[0]) ** 2 + (this.pos[3 * n + 2]! - from[2]) ** 2));
    return far;
  }
}
