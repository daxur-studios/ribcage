/**
 * Purpose: plan 023, phase 23.6: control surfaces that move. A flap, aileron or body flap is a
 * hinged panel (the airbrake's, `addHingedPanel`) driven by a servo, carrying its own wing strip
 * on its own four nodes with deflection 0 and no flap effectiveness. The strip turns because the
 * panel's nodes turn: no aero code reads a joint angle.
 * Value: a surface that can jam, flutter, or be torn off, where a number on a strip cannot.
 *
 * No area is counted twice: the wing strip in front of a panel loses the panel's area
 * (`shortenStrip`), so a panel at 0 degrees lifts with its wing as the one strip did.
 *
 * The strip's frame is `[TE, LE, root, tip]` on the panel: the leading edge is the hinge edge and
 * the span runs so that the strip's lift side is away from `up` (`up` is the side a positive angle
 * moves the trailing edge to, the pressure side). Weights are 3 on each hinge node and 1 on each
 * trailing node, the wing's quarter-chord rule.
 *
 * A flat four-node panel has no stiffness out of its plane, so a panel driven at one end of its
 * hinge twists: its far trailing node lags and flutters. A second servo joint on the same hinge,
 * measuring at the far trailing node, drives the panel at both ends, as real surfaces have an
 * actuator at each end. `driveControlPanel` drives both; tearing the panel off takes both pins.
 */

type V3 = readonly [number, number, number];
const sub3 = (a: V3, b: V3): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: V3, b: V3): [number, number, number] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

import { AERO_STRIP, SKIN_FRICTION } from './aero.ts';
import { addHingedPanel, type AirbrakeBase, type AirbrakeMount } from './airbrake.ts';
import { type CommandBatch, JOINT_SERVO } from '../commands.ts';
import type { Part } from './part.ts';
import { WING_CD0 } from './wing.ts';

/** A control panel and its drive. */
export interface ControlPanelSpec {
  /** Panel length from the hinge to the trailing edge, metres. */
  chord: number;
  /** Mass of each of the four panel nodes, kg. */
  nodeMass: number;
  /** Servo slew rate, rad/s. */
  rate: number;
  /** Servo torque cap, newton-metres. */
  cap: number;
  /** Hinge limit either way, radians. */
  limit: number;
  /** Aspect ratio of the whole wing the panel belongs to (its strip's `A`). */
  aspect: number;
  /** The strip's profile drag (default `WING_CD0`; the grid fin's is its lattice drag, `grid-fin.ts`). */
  cd0?: number;
  /** The strip's reference area, m² (default the panel's own; the grid fin's is its lattice face). */
  refArea?: number;
}

/** The hinge on the craft. `up` is the side a positive angle moves the trailing edge to. */
export type ControlPanelMount = AirbrakeMount;

/** Indices of a built control panel. */
export interface ControlPanelParts {
  /** Record position of the joint in the batch (the core's result there is the joint index). */
  jointRecord: number;
  /** Record position of the second servo joint, at the far end of the hinge. */
  farJointRecord: number;
  /** The panel's strip element. */
  strip: number;
  /** Hinge-edge nodes then trailing-edge nodes, in hinge order. */
  nodes: [number, number, number, number];
  firstBeam: number;
  beams: number;
  /** The strip's area, m² (the panel's own unless `refArea` was given). */
  area: number;
}

/**
 * Appends a control panel on `mount` to `batch`, the records landing on a world with counts
 * `base`. No drive is sent: hold it with `driveControlPanel(…, 0)` once the joint indices are known,
 * or it swings free. The strip's coefficients are the wing's: profile drag
 * `spec.cd0` (default `WING_CD0`), spanwise friction twice the skin friction, `tau` 0.
 */
export function addControlPanel(batch: CommandBatch, base: AirbrakeBase, mount: ControlPanelMount, spec: ControlPanelSpec): ControlPanelParts {
  const panel = addHingedPanel(batch, base, mount, spec);
  const [h0, h1, f0, f1] = panel.nodes;
  // The hinge is ordered so that cross(h1 - h0, aft) points along up; the span h1 -> h0 then puts
  // the strip's normal (chord x span, chord TE -> LE = -aft) away from up, on the lift side.
  const strip = base.elements;
  batch.addAeroElement(AERO_STRIP, [spec.refArea ?? panel.area, spec.aspect, spec.cd0 ?? WING_CD0, 0, 2 * SKIN_FRICTION]);
  batch.addAeroNode(strip, h0, 3);
  batch.addAeroNode(strip, h1, 3);
  batch.addAeroNode(strip, f0, 1);
  batch.addAeroNode(strip, f1, 1);
  batch.setAeroFrame(strip, [f1, h1, h1, h0]);
  const [p0, p1] = mount.at;
  const flipped = dot3(cross3(sub3(p1, p0), mount.aft), mount.up) < 0;
  // A second servo on the same hinge, measuring at the far trailing node: driven at both ends.
  const [c0, c1] = flipped ? [mount.hinge[1], mount.hinge[0]] : mount.hinge;
  const farJointRecord = batch.addJoint(c0, c1, mount.ref, h0, h1, f1, -spec.limit, spec.limit);
  return { jointRecord: panel.jointRecord, farJointRecord, strip, nodes: panel.nodes, firstBeam: panel.firstBeam, beams: panel.beams, area: spec.refArea ?? panel.area };
}

/**
 * Appends the servo drive for a panel's two joints (the core's indices for `jointRecord` and
 * `farJointRecord`) to `angle` radians (positive: trailing edge towards `up`).
 */
export function driveControlPanel(batch: CommandBatch, joints: readonly [number, number], spec: ControlPanelSpec, angle: number): void {
  for (const j of joints) batch.setJointTarget(j, JOINT_SERVO, angle, spec.rate, spec.cap);
}

/**
 * A copy of `part` with `area` square metres taken from the strip `element`: the wing area a
 * panel behind that strip now carries. Throws if the strip would have no area left.
 */
export function shortenStrip(part: Part, element: number, area: number): Part {
  const e = part.aero[element];
  if (e === undefined || (e.kind ?? 0) !== AERO_STRIP) throw new Error(`element ${element} is not a wing strip`);
  const s = e.coef[0]! - area;
  if (!(s > 0)) throw new Error(`a strip of ${e.coef[0]} m² cannot give ${area} m² to a panel`);
  const aero = part.aero.map((x, k) => (k === element ? { ...x, coef: [s, ...x.coef.slice(1)] as typeof x.coef } : x));
  return { ...part, aero };
}
