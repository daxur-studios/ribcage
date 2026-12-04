/**
 * Plan 016, phase 16.4: the fold sweep. A wing plate hinged at its root swings about a vertical
 * hinge into a fuselage longeron of the same vessel.
 *
 * - The wing: two rows of five nodes (y = 0 and y = 1, z = 0 to 2 m every 0.5 m), joined along each
 *   row, across, and by one diagonal per bay; the two root nodes (z = 0) are pinned, so the root
 *   line is the hinge (the y axis). Five kilograms a node, radius 0.1 m.
 * - The longeron: three pinned nodes along y (y = -0.5, 0.5, 1.5) at 1.25 m from the hinge, 60
 *   degrees round from the wing, joined by two capsules. Its middle sphere meets a wing diagonal,
 *   its capsules cross the wing's root-to-tip rows, and two wing spheres pass either side of them.
 * - A non-colliding tether between the two pinned roots makes one vessel; the wing is part 1, the
 *   longeron part 0, and self collision is forced on.
 * - The wing starts `from` radians round from its rest line (0: flat, 60 degrees short of the
 *   longeron). At step 0 every wing node gets the velocity of a rotation of `omega` rad/s about the hinge (one
 *   impulse), then gravity and the contact. `1x` is 1.5 rad/s, the fastest driven fold in the
 *   catalogue scenes (src/mech-scenes.ts).
 *
 * The host reads, each step, the side of each wing capsule against each longeron capsule (the
 * sign of their triple product, which flips only when one centre line passes the other). A
 * crossing is a flip with the closest points inside both segments; a pair crossed an odd number of
 * times by the end is on the far side. The deepest penetration of any
 * wing-longeron pair is read too. (Wing spheres can go round a longeron end, and the wing, a flat
 * truss, wraps round the longeron: neither is a crossing.)
 */
import { CommandBatch, SELF_FORCED } from '../src/commands.ts';
import { EVENT_BREAK, type Core } from '../src/core.ts';
import { World } from '../src/world.ts';
import { Recorder, encodeRecording } from '../src/recording.ts';

/** `1x` of the sweep: rad/s. */
export const FOLD_OMEGA = 1.5;

/** What `foldSweep` measured. */
export interface FoldRun {
  /** Deepest penetration of any wing-longeron pair (two radii minus the distance), over the run, metres. */
  excess: number;
  /** Times a wing capsule's centre line passed a longeron capsule's inside both, over the run. */
  crossings: number;
  /** Wing-longeron capsule pairs crossed an odd number of times by the end: left on the far side. */
  farSide: number;
  /** Most self pairs the core listed on any step. */
  pairs: number;
  /** Largest per-step self impulse, N s. */
  selfImpulse: number;
  /** Beams broken at the end. */
  broken: number;
  hash: string;
  /** The run as a recording, when `record` was asked for. */
  recording?: Uint8Array;
}

type V3 = [number, number, number];

const R = 0.1;
const MASS = 5;
const SPEC = { compliance: 1e-7, damping: 0.5, yieldStrain: 0.05, breakStrain: 0.2 };
const ROWS = 2;
const SPAN = 5;
const node = (row: number, j: number): number => row * SPAN + j;
/** The longeron: its distance from the hinge, its angle round from the wing, its ends' y. */
const BAR_RADIUS = 1.25;
const BAR_ANGLE = Math.PI / 3;
const BAR_Y: [number, number] = [-0.5, 1.5];

function geometry(from: number): { nodes: V3[]; beams: [number, number][]; wingNodes: number; wingBeams: number } {
  const nodes: V3[] = [];
  for (let row = 0; row < ROWS; row++) for (let j = 0; j < SPAN; j++) nodes.push([0.5 * j * Math.sin(from), row, 0.5 * j * Math.cos(from)]);
  const beams: [number, number][] = [];
  for (let row = 0; row < ROWS; row++) for (let j = 0; j + 1 < SPAN; j++) beams.push([node(row, j), node(row, j + 1)]);
  for (let j = 1; j < SPAN; j++) beams.push([node(0, j), node(1, j)]);
  for (let j = 0; j + 1 < SPAN; j++) beams.push([node(0, j), node(1, j + 1)]);
  const wingNodes = nodes.length;
  const wingBeams = beams.length;
  for (const y of [BAR_Y[0], 0.5, BAR_Y[1]]) nodes.push([BAR_RADIUS * Math.sin(BAR_ANGLE), y, BAR_RADIUS * Math.cos(BAR_ANGLE)]);
  beams.push([wingNodes, wingNodes + 1], [wingNodes + 1, wingNodes + 2]);
  return { nodes, beams, wingNodes, wingBeams };
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const at = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Closest parameters of two segments (both clamped), for non-parallel ones; null when parallel. */
function closest(p0: V3, p1: V3, q0: V3, q1: V3): [number, number] | null {
  const d1 = sub(p1, p0);
  const d2 = sub(q1, q0);
  const r = sub(p0, q0);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const b = dot(d1, d2);
  const c = dot(d1, r);
  const f = dot(d2, r);
  const den = a * e - b * b;
  if (den < 1e-9 * a * e) return null;
  return [(b * f - c * e) / den, (a * f - b * c) / den];
}

/** The fold at `k` times `FOLD_OMEGA`, for `steps` steps, from `from` radians round. */
export function foldSweep(core: Core, k: number, { steps = 120, from = 0, record = false } = {}): FoldRun {
  const omega = FOLD_OMEGA * k;
  const g = geometry(from);
  const world = new World(core);
  try {
    const setup = new CommandBatch();
    for (const [i, [x, y, z]] of g.nodes.entries()) setup.addNode(x, y, z, i >= g.wingNodes || (x === 0 && z === 0) ? 0 : 1 / MASS, R);
    for (const [a, b] of g.beams) setup.addBeam(a, b, { rest: Math.hypot(...sub(g.nodes[a]!, g.nodes[b]!)), ...SPEC });
    setup.addBeam(node(0, 0), g.wingNodes, { rest: Math.hypot(...sub(g.nodes[node(0, 0)]!, g.nodes[g.wingNodes]!)), ...SPEC });
    setup.allCollide('nodes', g.nodes.map(() => true));
    setup.allCollide('beams', [...g.beams.map(() => true), false]);
    setup.setPartTags(0, g.wingNodes, 1);
    setup.setPartTags(g.wingNodes, g.nodes.length - g.wingNodes, 0);
    setup.setSelfCollide(SELF_FORCED);
    const rec = record ? new Recorder(world) : null;
    if ((rec ? rec.setup(setup) : world.apply(setup)).rejected > 0) throw new Error('fold: setup refused');
    const launch = new CommandBatch();
    // v = omega x r with omega = (0, w, 0) and r = (x, y, z): v = (w z, 0, -w x).
    for (let i = 0; i < g.wingNodes; i++) {
      const [x, , z] = g.nodes[i]!;
      if (x !== 0 || z !== 0) launch.addForce(i, (MASS * omega * z) / (1 / 60), 0, (MASS * -omega * x) / (1 / 60));
    }
    if (!rec) world.apply(launch);

    const wing = (n: number): boolean => n < g.wingNodes;
    const wingCaps = g.beams.slice(0, g.wingBeams).map((b, idx) => [idx, ...b] as [number, number, number]);
    const bodyCaps = g.beams.slice(g.wingBeams).map((b, idx) => [g.wingBeams + idx, ...b] as [number, number, number]);
    // The side of each wing capsule against each longeron capsule: the sign of the triple product
    // of the two segments and the line between their starts. It flips only when one centre line
    // passes the other's, which is a crossing if the closest points are inside both segments.
    const sides = new Map<string, number>();
    const start = new Map<string, number>();
    const side = (P0: V3, P1: V3, Q0: V3, Q1: V3): number => {
      const u = sub(P1, P0);
      const v = sub(Q1, Q0);
      const w = sub(Q0, P0);
      return Math.sign(u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]));
    };
    // Two near-parallel segments (less than 30 degrees apart) pass each other side by side without
    // crossing: their side is not read.
    const skew = (P0: V3, P1: V3, Q0: V3, Q1: V3): boolean => {
      const u = sub(P1, P0);
      const v = sub(Q1, Q0);
      const x: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      return dot(x, x) > 0.25 * dot(u, u) * dot(v, v);
    };
    for (const [c, a, b] of wingCaps) for (const [e, u, v] of bodyCaps) start.set(`${c}/${e}`, side(g.nodes[a]!, g.nodes[b]!, g.nodes[u]!, g.nodes[v]!));
    for (const [key, v] of start) sides.set(key, v);
    const inside = new Map<string, boolean>();
    const crossed = new Map<string, boolean>();
    let excess = 0;
    let crossings = 0;
    let pairs = 0;
    let selfImpulse = 0;
    let broken = 0;
    for (let s = 0; s < steps; s++) {
      if (rec) rec.step(s === 0 ? launch : undefined);
      else world.step();
      for (const e of world.events()) if (e.kind === EVENT_BREAK) broken++;
      const pos = world.positions();
      const p = (i: number): V3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
      const st = world.selfStats();
      pairs = Math.max(pairs, st.pairs);
      selfImpulse = Math.max(selfImpulse, st.impulse);
      const read = (d: V3): void => {
        excess = Math.max(excess, 2 * R - Math.hypot(...d));
      };
      for (let i = 0; i < g.nodes.length; i++) {
        for (const [, a, b] of wing(i) ? bodyCaps : wingCaps) {
          if (i === a || i === b) continue;
          const A = p(a);
          const ab = sub(p(b), A);
          const t = Math.min(1, Math.max(0, dot(sub(p(i), A), ab) / dot(ab, ab)));
          read(sub(p(i), at(A, p(b), t)));
        }
      }
      for (const [, a, b] of wingCaps) {
        for (const [, u, v] of bodyCaps) {
          const st2 = closest(p(a), p(b), p(u), p(v));
          if (!st2) continue;
          const [ss, tt] = st2.map((x) => Math.min(1, Math.max(0, x))) as [number, number];
          read(sub(at(p(u), p(v), tt), at(p(a), p(b), ss)));
        }
      }
      for (const [c, a, b] of wingCaps) {
        for (const [e, u, v] of bodyCaps) {
          const key = `${c}/${e}`;
          const st2 = closest(p(a), p(b), p(u), p(v));
          const inNow = !!st2 && skew(p(a), p(b), p(u), p(v)) && st2[0] >= 0 && st2[0] <= 1 && st2[1] >= 0 && st2[1] <= 1;
          const sg = side(p(a), p(b), p(u), p(v));
          if (sg !== 0 && sg !== sides.get(key) && (inNow || inside.get(key))) {
            crossings++;
            crossed.set(key, !crossed.get(key));
          }
          if (sg !== 0) sides.set(key, sg);
          inside.set(key, inNow);
        }
      }
    }
    const farSide = [...crossed.values()].filter(Boolean).length;
    return { excess, crossings, farSide, pairs, selfImpulse, broken, hash: world.stateHash.toString(16), recording: rec ? encodeRecording(rec.finish()) : undefined };
  } finally {
    world.free();
  }
}
