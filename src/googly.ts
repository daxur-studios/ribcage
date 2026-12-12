/**
 * Purpose: plan 028, phase 28.8: googly eyes. Each eye is a white disc on a head with a pupil, a
 * small damped weight on a soft spring to the middle of the disc, that the head's acceleration pushes
 * round and that bounces off the rim. A still head's eyes look straight ahead, however it is tilted;
 * in a fall the pupils float up, and they slam down on landing. Drawn only: the eyes read node positions and write nothing to the sim, so no
 * hash sees them. Call {@link GooglyEyes.step} once after each sim step, never once per drawn frame,
 * and the eyes look the same at any frame rate.
 */

import type { Cat } from './parts/cat.ts';
import type { Walker } from './parts/walker.ts';

export type Vec3 = [number, number, number];

/** Where one eye sits. */
export interface EyeMount {
  /** The eye hangs off the mean of these nodes. */
  anchor: readonly number[];
  /** A torso's eight nodes (bit 0 across, bit 1 up, bit 2 forward): they give the directions. */
  torso: readonly number[];
  /** Offset from the anchor in the head's own directions, metres. */
  across: number;
  up: number;
  forward: number;
  /** Radii of the white disc and the pupil, metres. */
  radius: number;
  pupil: number;
}

export interface Eye {
  mount: EyeMount;
  /** The disc's centre and directions in the world, as of the last step. */
  centre: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  /** The pupil's centre in the disc's plane (right, up), metres, and its speed there, m/s. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** The disc's centre one and two steps ago, for the acceleration. */
  past: Vec3[];
}

const DT = 1 / 60;
/** The pupil is stepped in finer pieces than the sim, so that it does not jump across the eye. */
const SUBSTEPS = 4;
/** The spring back to the middle, per second squared: loose, about 1.8 swings a second. */
const PULL = 120;
/** Share of the pupil's speed lost, per second. */
const DRAG = 3;
/** Speed kept in a bounce off the rim; a hit slower than `REST_SPEED` m/s does not bounce. */
const BOUNCE = 0.6;
const REST_SPEED = 0.1;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};

function mean(p: Float64Array, nodes: readonly number[]): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (const n of nodes) {
    out[0] += p[3 * n]!;
    out[1] += p[3 * n + 1]!;
    out[2] += p[3 * n + 2]!;
  }
  return [out[0] / nodes.length, out[1] / nodes.length, out[2] / nodes.length];
}

/** Puts the eye where the nodes are now. */
function place(eye: Eye, p: Float64Array): void {
  const { mount } = eye;
  const t = mount.torso;
  const right = unit(sub(mean(p, [t[1]!]), mean(p, [t[0]!])));
  const up = unit(sub(mean(p, [t[2]!]), mean(p, [t[0]!])));
  const forward: Vec3 = [
    right[1] * up[2] - right[2] * up[1],
    right[2] * up[0] - right[0] * up[2],
    right[0] * up[1] - right[1] * up[0],
  ];
  const c = mean(p, mount.anchor);
  for (let k = 0; k < 3; k++) c[k]! += mount.across * right[k]! + mount.up * up[k]! + mount.forward * forward[k]!;
  eye.right = right;
  eye.up = up;
  eye.forward = forward;
  eye.centre = c;
}

export class GooglyEyes {
  readonly eyes: Eye[];

  constructor(mounts: readonly EyeMount[]) {
    this.eyes = mounts.map((mount) => ({ mount, centre: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], x: 0, y: 0, vx: 0, vy: 0, past: [] }));
  }

  /** Moves the pupils on by one sim step, from the node positions after it. */
  step(p: Float64Array): void {
    for (const eye of this.eyes) {
      place(eye, p);
      const [before, earlier] = eye.past;
      // What the pupil feels in the eye's own frame: the eye's acceleration, the other way. Gravity is
      // left out on purpose, so that the pupil rests in the middle and not at the bottom.
      const push: Vec3 = [0, 0, 0];
      if (before && earlier) {
        for (let k = 0; k < 3; k++) push[k]! -= (eye.centre[k]! - 2 * before[k]! + earlier[k]!) / (DT * DT);
      }
      eye.past = before ? [eye.centre, before] : [eye.centre];
      roll(eye, dot(push, eye.right), dot(push, eye.up));
    }
  }
}

function roll(eye: Eye, ax: number, ay: number): void {
  const room = eye.mount.radius - eye.mount.pupil;
  const h = DT / SUBSTEPS;
  const keep = Math.exp(-DRAG * h);
  for (let i = 0; i < SUBSTEPS; i++) {
    eye.vx = (eye.vx + (ax - PULL * eye.x) * h) * keep;
    eye.vy = (eye.vy + (ay - PULL * eye.y) * h) * keep;
    eye.x += eye.vx * h;
    eye.y += eye.vy * h;
    const r = Math.hypot(eye.x, eye.y);
    if (r <= room) continue;
    const nx = eye.x / r;
    const ny = eye.y / r;
    eye.x = nx * room;
    eye.y = ny * room;
    const out = eye.vx * nx + eye.vy * ny;
    if (out <= 0) continue;
    const back = out * (out > REST_SPEED ? 1 + BOUNCE : 1);
    eye.vx -= back * nx;
    eye.vy -= back * ny;
  }
}

/** A walker's two eyes, on its head. `forward` is how far the face is ahead of the head's middle. */
export function walkerEyes(walker: Walker, forward = 0.11): EyeMount[] {
  return [1, -1].map((side) => ({ anchor: [walker.head], torso: walker.torso, across: side * 0.045, up: 0.015, forward, radius: 0.036, pupil: 0.017 }));
}

/** The cat's two eyes, on the front of its torso, which is all the face it has. */
export function catEyes(cat: Cat): EyeMount[] {
  const front = cat.torso.slice(4, 8);
  return [1, -1].map((side) => ({ anchor: front, torso: cat.torso, across: side * 0.03, up: 0.02, forward: 0.025, radius: 0.026, pupil: 0.012 }));
}
