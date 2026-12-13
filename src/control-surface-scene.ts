/**
 * Purpose: plan 023, phase 23.6: "Moving surfaces". A straight wing held on a stand in a steady
 * wind carries two hinged panels behind its trailing edge, a flap on the inner half and an
 * aileron on the outer half, each driven by a servo. The host moves them through a few angles,
 * then tears the flap's hinge.
 * Value: the roadmap's moving-surface checks: the lift change follows the measured hinge angles,
 * a panel at 0 degrees lifts as the one-strip wing (no area counted twice), and a torn-off flap
 * stops lifting the wing.
 *
 * The stand holds every node of the wing box, a wind-tunnel balance: the panels are live (their
 * own beams and nodes, servo joints that can tear), the wing is not. A wing held only at its root
 * twists when a flap moves (the flap's nose-down moment), and its own strips' lift then changes
 * with it, a real effect but one the hinge-angle check cannot separate (23.6 probe: a carbon wing
 * held at the root missed by 17 to 40 percent, and an aluminium one fluttered at 50 m/s).
 *
 * Lift is the aero view's force across the wind, summed over the wing's strips and the panels
 * still on their hinges (a torn flap's force is its own). This world has no segments, so the core
 * keeps no vessels apart; the tear is known from its joint-broken events. The prediction uses the
 * measured hinge angles only: each panel's strip angle at 0 degrees, measured from its nodes and
 * flow in the first window, plus the joint's measured angle, through the core's strip law.
 */

import { CommandBatch } from './commands.ts';
import { EVENT_JOINT_BROKEN, type Core } from './core.ts';
import { compileAero } from './parts/aero.ts';
import { addControlPanel, driveControlPanel, shortenStrip, type ControlPanelParts, type ControlPanelSpec } from './parts/control-surface.ts';
import { compilePart, type Part } from './parts/part.ts';
import { wing, type WingParams } from './parts/wing.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';

type V3 = [number, number, number];

const DEG = Math.PI / 180;
const RHO = 1.225;
const SOUND = 340;

/** The wing: straight, 4 m by 1 m, 12 cm thick, four bays. */
export const SURFACE_WING: WingParams = { span: 4, chord: 1, taper: 1, thickness: 0.12, bays: 4, material: 'aluminium', mass: 150 };
/** Wind speed (m/s) and the wing's angle of attack (radians). The wing stands high above the ground. */
export const SURFACE_WIND = { speed: 50, aoa: 4 * DEG, height: 50 } as const;
/** Both panels: 0.3 m behind the trailing edge, ±30 degrees. */
export const SURFACE_PANEL: Omit<ControlPanelSpec, 'aspect'> = { chord: 0.3, nodeMass: 4, rate: 2, cap: 5000, limit: 30 * DEG };
/** Which bays each panel spans: the flap the inner two, the aileron the outer two. */
export const SURFACE_BAYS = { flap: [0, 2], aileron: [2, 4] } as const;

/**
 * The timeline: phases of `PHASE` steps, each with its servo targets (degrees); the lift is
 * measured over each phase's last `WINDOW` steps. The last phase tears the flap's hinge at its start.
 */
export const PHASE = 120;
export const WINDOW = 40;
export const SURFACE_PHASES: readonly { flap: number; aileron: number; tear?: true }[] = [
  { flap: 0, aileron: 0 },
  { flap: 10, aileron: 0 },
  { flap: 10, aileron: -8 },
  { flap: -5, aileron: 6 },
  { flap: 0, aileron: 0, tear: true },
];

export interface SurfaceSetup {
  setup: CommandBatch;
  part: Part;
  /** The panels, flap then aileron (empty for the plain wing). */
  panels: ControlPanelParts[];
  /** Lift direction: across the wind, up. */
  lift: V3;
}

/** Builds the wing in the wind; `panels` false is the plain one-strip wing. */
export function prepareSurfaces(withPanels: boolean): SurfaceSetup {
  const { speed, aoa, height } = SURFACE_WIND;
  let part = wing(SURFACE_WING);
  for (const n of part.nodes) n.y += height;
  const aspect = part.aero[0]!.coef[1]!;
  const spec: ControlPanelSpec = { ...SURFACE_PANEL, aspect };
  const bayLength = SURFACE_WING.span / SURFACE_WING.bays;
  if (withPanels) {
    for (const [from, to] of Object.values(SURFACE_BAYS)) for (let b = from; b < to; b++) part = shortenStrip(part, b, bayLength * spec.chord);
  }
  const setup = new CommandBatch();
  compilePart(setup, part);
  setup.setSleeping(false);
  // The stand holds the whole wing box (module docs).
  for (let i = 0; i < part.nodes.length; i++) setup.setInvMass(i, 0);
  const elements = compileAero(setup, part);
  const wind: V3 = [0, speed * Math.sin(aoa), -speed * Math.cos(aoa)];
  setup.setAir(RHO, 1e12, wind, SOUND);
  const panels: ControlPanelParts[] = [];
  if (withPanels) {
    const at = (i: number): V3 => [part.nodes[i]!.x, part.nodes[i]!.y, part.nodes[i]!.z];
    let nodes = part.nodes.length;
    let beams = part.beams.length;
    let count = elements;
    for (const [from, to] of Object.values(SURFACE_BAYS)) {
      // Rib r's top trailing node is 4r + 1; the bottom trailing node 4r + 2 is off the hinge line.
      const hinge: [number, number] = [4 * from + 1, 4 * to + 1];
      const p = panelOf(setup, { nodes, beams, elements: count, groups: 0 }, hinge, 4 * from + 2, [at(hinge[0]), at(hinge[1])], spec);
      panels.push(p);
      nodes += 4;
      beams += p.beams;
      count += 1;
    }
  }
  return { setup, part, panels, lift: [0, Math.cos(aoa), Math.sin(aoa)] };
}

function panelOf(batch: CommandBatch, base: { nodes: number; beams: number; elements: number; groups: number }, hinge: [number, number], ref: number, at: [V3, V3], spec: ControlPanelSpec): ControlPanelParts {
  // The wing flies towards +z with lift +y: the panel lies aft (-z), a positive angle puts its trailing edge down.
  return addControlPanel(batch, base, { hinge, ref, at, aft: [0, 0, -1], up: [0, -1, 0] }, spec);
}

export interface SurfaceRun {
  /** Per step: lift on the wing and the panels still hinged to it, newtons. */
  lift: number[];
  /** Per step and panel: the hinge angle, radians. */
  angle: number[][];
  /** Per step and panel: the panel strip's angle of attack measured from its nodes and flow, and its dynamic pressure. */
  panelAlpha: number[][];
  panelQ: number[][];
  /** Per step: true once the flap's hinge has broken. */
  flapApart: boolean[];
  /** Distance of the flap's trailing edge from its hinge's craft node at the end, metres. */
  flapGone: number;
  /** Joint-broken events seen. */
  broken: number;
  hash: bigint;
  recording: Recording;
  panels: ControlPanelParts[];
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Runs the scene, or with `withPanels` false the plain wing for the first phase only. */
export function runSurfaces(core: Core, withPanels: boolean, onPhase?: (k: number) => void): SurfaceRun {
  const { setup, part, panels, lift: dir } = prepareSurfaces(withPanels);
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    const applied = rec.setup(setup);
    if (applied.rejected > 0) throw new Error(`${applied.rejected} setup records refused`);
    const joints = panels.map((p) => [applied.results[p.jointRecord]!, applied.results[p.farJointRecord]!] as const);
    const spec: ControlPanelSpec = { ...SURFACE_PANEL, aspect: part.aero[0]!.coef[1]! };
    const phases = withPanels ? SURFACE_PHASES : SURFACE_PHASES.slice(0, 1);
    const out: SurfaceRun = { lift: [], angle: [], panelAlpha: [], panelQ: [], flapApart: [], flapGone: 0, broken: 0, hash: 0n, recording: null as unknown as Recording, panels };
    const elementCount = part.aero.length + panels.length;
    for (const [k, ph] of phases.entries()) {
      onPhase?.(k);
      for (let s = 0; s < PHASE; s++) {
        const batch = new CommandBatch();
        if (s === 0 && panels.length > 0) {
          driveControlPanel(batch, joints[0]!, spec, ph.flap * DEG);
          driveControlPanel(batch, joints[1]!, spec, ph.aileron * DEG);
          if (ph.tear) for (const j of joints[0]!) batch.setJointPinBreak(j, 1);
        }
        rec.step(batch);
        for (const e of world.events()) if (e.kind === EVENT_JOINT_BROKEN) out.broken++;
        const force = world.aero().force;
        const flow = world.aero().flow;
        let l = 0;
        for (let e = 0; e < elementCount; e++) {
          // A torn flap lifts no more for the wing: its strip's force is its own.
          if (out.broken > 0 && panels.length > 0 && e === panels[0]!.strip) continue;
          l += force[3 * e]! * dir[0] + force[3 * e + 1]! * dir[1] + force[3 * e + 2]! * dir[2];
        }
        out.lift.push(l);
        const joint = world.joints().angle;
        out.angle.push(joints.map(([a, b]) => (joint[a]! + joint[b]!) / 2));
        const pos = world.positions();
        const at = (i: number): V3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
        const alphas: number[] = [];
        const qs: number[] = [];
        for (const p of panels) {
          // The core's strip frame: span root -> tip (h1 -> h0), chord TE -> LE (f1 -> h1) less its spanwise part.
          const [h0, h1, , f1] = p.nodes;
          const span = unit(sub(at(h0), at(h1)));
          let chord = sub(at(h1), at(f1));
          chord = unit(sub(chord, span.map((v) => v * dot(chord, span)) as V3));
          const normal = cross(chord, span);
          const u: V3 = [flow[3 * p.strip]!, flow[3 * p.strip + 1]!, flow[3 * p.strip + 2]!];
          const us = dot(u, span);
          const up = sub(u, span.map((v) => v * us) as V3);
          alphas.push(Math.atan2(dot(up, normal), -dot(up, chord)));
          qs.push(0.5 * RHO * dot(up, up));
        }
        out.panelAlpha.push(alphas);
        out.panelQ.push(qs);
        out.flapApart.push(out.broken > 0);
      }
    }
    if (panels.length > 0) {
      const pos = world.positions();
      const f = panels[0]!.nodes[3];
      const h = 4 * SURFACE_BAYS.flap[1] + 1;
      out.flapGone = Math.hypot(pos[3 * f]! - pos[3 * h]!, pos[3 * f + 1]! - pos[3 * h + 1]!, pos[3 * f + 2]! - pos[3 * h + 2]!);
    }
    out.hash = world.stateHash;
    out.recording = rec.finish();
    return out;
  } finally {
    world.free();
  }
}

/** The core's strip lift coefficient (`strip_coefficients`'s `C_L`) at angle `a` and Mach `mach`. */
export function stripCl(aspect: number, a: number, mach: number): number {
  const m = mach < 0.7 ? mach : 0.7;
  const beta = Math.sqrt(1 - m * m);
  const slope = (2 * Math.PI * aspect) / (2 + Math.sqrt(4 + aspect * aspect * beta * beta));
  let t = (Math.abs(a) - 14 * DEG) / (10 * DEG);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const w = t * t * (3 - 2 * t);
  return (1 - w) * slope * a + w * 2 * Math.sin(a) * Math.cos(a);
}

export interface SurfaceCheck {
  /** Per phase after the first: measured lift change over the first phase, and the predicted one, newtons; mean hinge angles, degrees. */
  moves: { measured: number; predicted: number; flapDeg: number; aileronDeg: number }[];
  /** Lift of the panelled wing at 0 degrees over the plain wing's. */
  zeroRatio: number;
  /** After the tear: the wing's lift over its lift in the first phase, and the share it should keep (its area without the flap). */
  tornRatio: number;
  tornExpected: number;
  flapApart: boolean;
  flapGone: number;
  broken: number;
}

const mean = (xs: number[], s0: number, s1: number) => xs.slice(s0, s1).reduce((a, b) => a + b, 0) / (s1 - s0);
const windowOf = (k: number): [number, number] => [(k + 1) * PHASE - WINDOW, (k + 1) * PHASE];

/** Compares the panelled run with the plain wing. */
export function checkSurfaces(run: SurfaceRun, plain: SurfaceRun): SurfaceCheck {
  const aspect = wing(SURFACE_WING).aero[0]!.coef[1]!;
  const [a0, a1] = windowOf(0);
  const l0 = mean(run.lift, a0, a1);
  const alpha0 = run.panels.map((_, p) => mean(run.panelAlpha.map((x) => x[p]!), a0, a1));
  const angle0 = run.panels.map((_, p) => mean(run.angle.map((x) => x[p]!), a0, a1));
  const panelLift = (p: number, s0: number, s1: number, angle: number): number => {
    const q = mean(run.panelQ.map((x) => x[p]!), s0, s1);
    const mach = Math.sqrt((2 * q) / RHO) / SOUND;
    return q * run.panels[p]!.area * stripCl(aspect, alpha0[p]! + angle - angle0[p]!, mach);
  };
  const moves: SurfaceCheck['moves'] = [];
  for (let k = 1; k < SURFACE_PHASES.length; k++) {
    if (SURFACE_PHASES[k]!.tear) continue;
    const [s0, s1] = windowOf(k);
    const angles = run.panels.map((_, p) => mean(run.angle.map((x) => x[p]!), s0, s1));
    let predicted = 0;
    for (let p = 0; p < run.panels.length; p++) predicted += panelLift(p, s0, s1, angles[p]!) - panelLift(p, a0, a1, angle0[p]!);
    moves.push({ measured: mean(run.lift, s0, s1) - l0, predicted, flapDeg: angles[0]! / DEG, aileronDeg: angles[1]! / DEG });
  }
  const last = SURFACE_PHASES.length - 1;
  const [t0, t1] = windowOf(last);
  const total = wing(SURFACE_WING).aero.reduce((s, e) => s + e.coef[0]!, 0);
  return {
    moves,
    zeroRatio: l0 / mean(plain.lift, a0, a1),
    tornRatio: mean(run.lift, t0, t1) / l0,
    tornExpected: (total - run.panels[0]!.area) / total,
    flapApart: run.flapApart[t0]! && run.flapApart[t1 - 1]!,
    flapGone: run.flapGone,
    broken: run.broken,
  };
}
