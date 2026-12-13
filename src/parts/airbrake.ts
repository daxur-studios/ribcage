/**
 * Purpose: plan 023, phase 23.5: the airbrake as core commands. A flat panel of four nodes hinged
 * on two craft nodes by an ordinary hinge joint, with an aero plate over the panel's own nodes.
 * Deploy and stow are servo targets on the joint; the plate's deploy fraction stays at 1, so its
 * drag follows the panel only because the plate's frame is the panel's nodes and they turn.
 * Value: one builder for every scene and for a consuming game; no aero code reads a joint angle.
 *
 * The panel lies stowed along the craft surface: its hinge edge on the two craft hinge nodes, its
 * free edge `chord` metres along `aft` from them. A positive servo angle lifts the free edge away
 * from the surface (the builder picks the joint's node order so this holds for any `up`).
 */

import { AERO_PLATE } from './aero.ts';
import { type CommandBatch, JOINT_SERVO } from '../commands.ts';
import type { ChuteBase } from './chute.ts';

type V3 = readonly [number, number, number];

/** The panel and its drive. */
export interface AirbrakeSpec {
  /** Panel length from the hinge to the free edge, metres. */
  chord: number;
  /** Mass of each of the four panel nodes, kg. */
  nodeMass: number;
  /** Open angle the deploy command drives to, radians (0 to the limit). */
  open: number;
  /** Servo slew rate, rad/s. */
  rate: number;
  /** Servo torque cap, newton-metres. */
  cap: number;
  /** Hinge limit past the open angle, radians (the joint's max). */
  limit: number;
}

/** World counts before the airbrake's records (the chute's counts: nodes, beams, aero elements, break groups). */
export type AirbrakeBase = ChuteBase;

/** The hinge on the craft: two nodes on the axis and one reference node off it, with their positions now. */
export interface AirbrakeMount {
  hinge: readonly [number, number];
  ref: number;
  at: readonly [V3, V3];
  /** Unit direction from the hinge line to the panel's free edge, stowed. */
  aft: V3;
  /** Unit direction out of the craft surface (the side the panel opens to). */
  up: V3;
}

/** Indices of a built airbrake. */
export interface AirbrakeParts {
  /** Record position of the joint in the batch (the core's result there is the joint index). */
  jointRecord: number;
  plate: number;
  /** Hinge-edge nodes then free-edge nodes, in hinge order. */
  nodes: [number, number, number, number];
  firstBeam: number;
  beams: number;
  /** Panel area, m² (the hinge width times the chord). */
  area: number;
}

/** Panel beam compliance and damping: a stiff light panel, as the canopy (`chute.ts`). */
const PANEL_COMPLIANCE = 1e-8;
const PANEL_DAMPING = 100;
const UNBREAKABLE = 10;
const NODE_RADIUS = 0.05;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The panel's shape, for any hinged panel (the airbrake, a flap). */
export interface PanelShape {
  /** Panel length from the hinge to the free edge, metres. */
  chord: number;
  /** Mass of each of the four panel nodes, kg. */
  nodeMass: number;
  /** Hinge limit either way, radians. */
  limit: number;
}

/** A built panel, before its aero element. */
export interface HingedPanel {
  jointRecord: number;
  /** Hinge-edge nodes then free-edge nodes, in hinge order. */
  nodes: [number, number, number, number];
  firstBeam: number;
  beams: number;
  /** Panel area, m². */
  area: number;
}

/**
 * Appends a flat panel of four nodes on `mount`'s hinge, lying `chord` metres along `aft`, with an
 * ordinary hinge joint (limits ±`limit`). The panel's hinge nodes come out ordered so that a
 * positive joint angle moves the free edge towards `up`. No aero element and no drive.
 */
export function addHingedPanel(batch: CommandBatch, base: AirbrakeBase, mount: AirbrakeMount, spec: PanelShape): HingedPanel {
  // Order the hinge so that a positive turn about h0 -> h1 lifts the free edge along `up`: the
  // free edge moves along axis x aft, which must point along up.
  const [p0, p1] = mount.at;
  const flip = dot(cross(sub(p1, p0), mount.aft), mount.up) < 0;
  const [c0, c1] = flip ? [mount.hinge[1], mount.hinge[0]] : mount.hinge;
  const [q0, q1] = flip ? [p1, p0] : [p0, p1];
  const inv = 1 / spec.nodeMass;
  const t = (p: V3): V3 => [p[0] + mount.aft[0] * spec.chord, p[1] + mount.aft[1] * spec.chord, p[2] + mount.aft[2] * spec.chord];
  const pts: V3[] = [q0, q1, t(q0), t(q1)];
  for (const p of pts) batch.addNode(p[0], p[1], p[2], inv, NODE_RADIUS);
  const nodes = [0, 1, 2, 3].map((k) => base.nodes + k) as [number, number, number, number];
  const [h0, h1, f0, f1] = nodes;
  const width = Math.hypot(...sub(q1, q0));
  const diag = Math.hypot(width, spec.chord);
  const beam = (a: number, b: number, rest: number) =>
    batch.addBeam(a, b, { rest, compliance: PANEL_COMPLIANCE, damping: PANEL_DAMPING, yieldStrain: UNBREAKABLE, breakStrain: UNBREAKABLE });
  beam(h0, h1, width);
  beam(f0, f1, width);
  beam(h0, f0, spec.chord);
  beam(h1, f1, spec.chord);
  beam(h0, f1, diag);
  beam(h1, f0, diag);
  // Craft hinge nodes pinned to the panel's hinge nodes; the panel's free node is its reference.
  const jointRecord = batch.addJoint(c0, c1, mount.ref, h0, h1, f0, -spec.limit, spec.limit);
  return { jointRecord, nodes, firstBeam: base.beams, beams: 6, area: width * spec.chord };
}

/**
 * Appends a stowed airbrake on `mount` to `batch`, the records landing on a world with counts
 * `base`. The servo starts holding the stowed angle (0).
 */
export function addAirbrake(batch: CommandBatch, base: AirbrakeBase, mount: AirbrakeMount, spec: AirbrakeSpec): AirbrakeParts {
  const panel = addHingedPanel(batch, base, mount, spec);
  const { nodes, area } = panel;
  const [h0, h1, f0] = nodes;
  // The plate on the panel's four nodes. Frame: span h0 -> h1, chord h0 -> f0. No friction.
  const plate = base.elements;
  batch.addAeroElement(AERO_PLATE, [area, 0]);
  for (const n of nodes) batch.addAeroNode(plate, n, 1);
  batch.setAeroFrame(plate, [h0, h1, h0, f0]);
  batch.setAeroDeflection(plate, 1);
  return { jointRecord: panel.jointRecord, plate, nodes, firstBeam: panel.firstBeam, beams: panel.beams, area };
}

/** Appends the drive for joint `joint`: open to `spec.open` (`deploy`) or back to 0. */
export function driveAirbrake(batch: CommandBatch, joint: number, spec: AirbrakeSpec, deploy: boolean): void {
  batch.setJointTarget(joint, JOINT_SERVO, deploy ? spec.open : 0, spec.rate, spec.cap);
}
