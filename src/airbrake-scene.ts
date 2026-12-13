/**
 * Purpose: plan 023, phase 23.5: "Airbrake". The reference plane flies its air start at cruise
 * speed with an airbrake panel hinged on top of its fuselage. The host opens the panel by a servo
 * target, holds it, then stows it. The same flight with the panel left stowed is the baseline.
 * Value: the roadmap's airbrake check: the extra deceleration over the baseline equals the plate's
 * drag at the angle the panel is measured at, divided by the plane's mass, and it stows again.
 *
 * The prediction uses only what is measured: the panel's node positions give the plate normal, the
 * aero view gives the air velocity at the plate, and `q A C_N(a) sin a` is the plate's drag along
 * the flow (no friction: `C_f` is 0). It is the drag of whichever angle the panel really reached,
 * not the commanded angle.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { DT, GRAVITY, preparePlaneFlight, type PlaneFlight } from './plane-flight.ts';
import { addAirbrake, driveAirbrake, type AirbrakeParts, type AirbrakeSpec } from './parts/airbrake.ts';
import { chuteBase } from './parts/chute.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';

type V3 = [number, number, number];

/** The plane's airbrake: 0.5 m wide (the fuselage's top edge) by 1.2 m, opening to 60 degrees. */
export const PLANE_AIRBRAKE: AirbrakeSpec = {
  chord: 1.2,
  nodeMass: 5,
  open: (60 * Math.PI) / 180,
  rate: 3,
  cap: 20000,
  limit: (80 * Math.PI) / 180,
};

/**
 * Timeline, in steps: open at `deploy` (the panel reaches its angle about 18 steps later), measure
 * over `window`, stow at `stow`, check stowed at `end`. The window is the third of a second after
 * the panel settles: later, the plane's own pitch response to the brake adds drag of its own (the
 * gap grows from about -2% to +5% over the next half second, ER 023, 23.5).
 */
export const AIRBRAKE_PLAN = { deploy: 60, window: [80, 100] as const, stow: 150, end: 240 } as const;

/** Fuselage hinge: the top edge of the second ring from the nose, panel lying aft along the top. */
const HINGE_RING = 2;

export interface AirbrakeRun {
  /** Hinge angle per step, radians. */
  angle: number[];
  /** The plane-and-panel centre of mass velocity per step, m/s. */
  velocity: V3[];
  /** Predicted plate drag per step, newtons, from the measured panel and flow. */
  plateDrag: number[];
  /** Plane plus panel mass, kg. */
  mass: number;
  hash: bigint;
  recording: Recording;
  parts: AirbrakeParts;
  joint: number;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** A plate's normal coefficient at angle `a` to the flow (the core's `plate_cn`). */
export const plateCn = (a: number): number => 1.2 * Math.sin(a) * (1 + 0.67 * Math.cos(a));

/** The fuselage's top hinge nodes, a node below them, and the stowed directions, from the flown craft. */
function mountOf(flight: PlaneFlight): { hinge: [number, number]; ref: number; aft: V3; up: V3 } {
  const craft = flight.craft;
  const fus = craft.tree.find((t) => t.id === 'fuselage');
  if (!fus) throw new Error('the plane has no fuselage');
  // The fuselage is a square truss: rings of four nodes, nose first (z falling).
  const ids = [...new Set(fus.nodeOf)].sort((a, b) => a - b);
  const ring = (k: number) => ids.slice(4 * k, 4 * k + 4);
  const at = (i: number): V3 => [craft.nodes[i]!.x, craft.nodes[i]!.y, craft.nodes[i]!.z];
  const mid = (r: number[]): V3 => r.map(at).reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4, s[2] + p[2] / 4], [0, 0, 0] as V3);
  const here = ring(HINGE_RING);
  const next = ring(HINGE_RING + 1);
  const aft = unit(sub(mid(next), mid(here)));
  const c = mid(here);
  // Up: out of the fuselage on the side of the two nodes highest across the axis.
  const byUp = [...here].sort((a, b) => at(b)[1] - at(a)[1]);
  const top = byUp.slice(0, 2).sort((a, b) => at(a)[0] - at(b)[0]) as [number, number];
  const toTop = sub(mid([top[0], top[1], top[0], top[1]]), c);
  const up = unit(sub(toTop, aft.map((v) => v * dot(toTop, aft)) as V3));
  return { hinge: top, ref: byUp[2]!, aft, up };
}

/**
 * Builds the flight: the plane's air start with the panel added stowed, its servo holding 0. Only
 * the panel's nodes are added to the plane's launch, at the same speed.
 */
export function prepareAirbrake(core: Core, craftText: string): { flight: PlaneFlight; setup: CommandBatch; parts: AirbrakeParts; joint: number; mass: number } {
  const flight = preparePlaneFlight(craftText);
  const mount = mountOf(flight);
  const setup = flight.setup;
  const probe = new World(core);
  let parts: AirbrakeParts;
  let joint: number;
  try {
    const result = probe.apply(setup);
    if (result.rejected > 0) throw new Error(`${result.rejected} plane records refused`);
    const pos = probe.positions();
    const at = (i: number): V3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
    const base = chuteBase(probe, setup, result);
    const extra = new CommandBatch();
    parts = addAirbrake(extra, base, { ...mount, at: [at(mount.hinge[0]), at(mount.hinge[1])] }, PLANE_AIRBRAKE);
    const added = probe.apply(extra);
    if (added.rejected > 0) throw new Error(`${added.rejected} airbrake records refused`);
    joint = added.results[parts.jointRecord]!;
    // The same records go into the real setup after the plane's.
    parts = addAirbrake(setup, base, { ...mount, at: [at(mount.hinge[0]), at(mount.hinge[1])] }, PLANE_AIRBRAKE);
  } finally {
    probe.free();
  }
  driveAirbrake(setup, joint, PLANE_AIRBRAKE, false);
  const m = PLANE_AIRBRAKE.nodeMass;
  for (const n of parts.nodes) setup.addForce(n, 0, m * GRAVITY, (m * flight.speed) / DT);
  return { flight, setup, parts, joint, mass: flight.mass + 4 * m };
}

/** Runs the scene; `deploy` false is the baseline (the panel stays stowed). */
export function runAirbrake(core: Core, craftText: string, deploy: boolean, onSecond?: (s: number) => void): AirbrakeRun {
  const { flight, setup, parts, joint, mass } = prepareAirbrake(core, craftText);
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    const applied = rec.setup(setup);
    if (applied.rejected > 0) throw new Error(`${applied.rejected} setup records refused`);
    const masses = [...flight.craft.nodes.map((n) => n.mass), ...parts.nodes.map(() => PLANE_AIRBRAKE.nodeMass)];
    const index = [...flight.craft.nodes.keys(), ...parts.nodes];
    const centre = (p: Float64Array): V3 => {
      const c: V3 = [0, 0, 0];
      for (const [k, i] of index.entries()) for (let d = 0; d < 3; d++) c[d] += masses[k]! * p[3 * i + d]!;
      return [c[0] / mass, c[1] / mass, c[2] / mass];
    };
    const angle: number[] = [];
    const velocity: V3[] = [];
    const plateDrag: number[] = [];
    let before = centre(world.positions());
    const [h0, h1, f0] = parts.nodes;
    for (let s = 0; s < AIRBRAKE_PLAN.end; s++) {
      const batch = new CommandBatch();
      if (deploy && s === AIRBRAKE_PLAN.deploy) driveAirbrake(batch, joint, PLANE_AIRBRAKE, true);
      if (deploy && s === AIRBRAKE_PLAN.stow) driveAirbrake(batch, joint, PLANE_AIRBRAKE, false);
      rec.step(batch);
      const pos = world.positions();
      const now = centre(pos);
      velocity.push([(now[0] - before[0]) / DT, (now[1] - before[1]) / DT, (now[2] - before[2]) / DT]);
      before = now;
      angle.push(world.joints().angle[joint]!);
      // The plate's drag from the measured panel and the measured flow at the plate.
      const at = (i: number): V3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
      const n = unit(cross(sub(at(h1), at(h0)), sub(at(f0), at(h0))));
      const flow = world.aero().flow;
      const u: V3 = [flow[3 * parts.plate]!, flow[3 * parts.plate + 1]!, flow[3 * parts.plate + 2]!];
      const speed = Math.hypot(...u);
      const un = Math.abs(dot(u, n));
      const a = Math.atan2(un, Math.sqrt(Math.max(0, speed * speed - un * un)));
      plateDrag.push(0.5 * 1.225 * speed * speed * parts.area * plateCn(a) * Math.sin(a));
      if (onSecond && (s + 1) % 60 === 0) onSecond((s + 1) / 60);
    }
    return { angle, velocity, plateDrag, mass, hash: world.stateHash, recording: rec.finish(), parts, joint };
  } finally {
    world.free();
  }
}

/** The check: extra deceleration over the baseline in the window, against the predicted plate drag over mass. */
export interface AirbrakeCheck {
  /** Mean hinge angle in the window, degrees. */
  angleDeg: number;
  /** Extra deceleration over the baseline along the flight path, m/s². */
  measured: number;
  /** Mean of (plate drag deployed minus plate drag of the stowed baseline) over the mass, m/s². */
  predicted: number;
  /** Hinge angle at the end, after stowing, degrees. */
  stowedDeg: number;
  /** The plate's drag at the end over its mean drag in the window (deployed run). */
  stowedShare: number;
}

/** Compares a deployed run with its baseline. */
export function checkAirbrake(open: AirbrakeRun, base: AirbrakeRun): AirbrakeCheck {
  const [w0, w1] = AIRBRAKE_PLAN.window;
  // Deceleration from the forces other than gravity: the plane's climb or dive in the window
  // trades speed for height, which no airbrake does, so gravity's share along the path is taken out.
  const decel = (r: AirbrakeRun, s0: number, s1: number): number => {
    const v0 = r.velocity[s0]!;
    const v1 = r.velocity[s1]!;
    const dir = unit([v0[0] + v1[0], v0[1] + v1[1], v0[2] + v1[2]]);
    return -dot(sub(v1, v0), dir) / ((s1 - s0) * DT) - GRAVITY * dir[1];
  };
  const mean = (xs: number[], s0: number, s1: number) => xs.slice(s0 + 1, s1 + 1).reduce((a, b) => a + b, 0) / (s1 - s0);
  const end = AIRBRAKE_PLAN.end - 1;
  return {
    angleDeg: (mean(open.angle, w0, w1) * 180) / Math.PI,
    measured: decel(open, w0, w1) - decel(base, w0, w1),
    predicted: (mean(open.plateDrag, w0, w1) - mean(base.plateDrag, w0, w1)) / open.mass,
    stowedDeg: (open.angle[end]! * 180) / Math.PI,
    stowedShare: open.plateDrag[end]! / mean(open.plateDrag, w0, w1),
  };
}
