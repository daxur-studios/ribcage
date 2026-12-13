/**
 * Purpose: plan 023, phase 23.7: "Grid fin steering". The hopper falls engine first from high up
 * with four grid fins on the top bay of its tank, each a lattice on a radial shaft turned by a
 * servo (`addControlPanel` with the grid-fin table, `src/parts/grid-fin.ts`). A host controller
 * reads the craft after each step and turns the fins to steer it to a target off to the side.
 * Value: the roadmap's grid-fin check, and a second controller in the pattern of the gimbal's:
 * read after step N, command before step N+1, record; a replay gives the same hash without it.
 *
 * Steering, three loops at 30 Hz (`pdSteer`): guidance turns the horizontal miss and speed into a
 * wanted lean (`kp e - kd v`, at most `maxLean`, faded in with the dynamic pressure); an attitude
 * loop turns the lean error and its rate into a push for the fins; and a roll damper adds one
 * angle to every fin. Each fin's angle is the push along its turn direction, read every tick
 * because the craft rolls. The signs were found by probes (ER 023, 23.7): a positive push leans
 * the craft away from it, a lean carries the craft towards the lean, and the roll damper's gain is
 * negative. The craft rolls in air with no fins too (the plain hopper, about 100�/s by 8 s), which
 * the damper holds down; that roll is a follow-up for the body aero, not this phase.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { EVENT_JOINT_BROKEN } from './core.ts';
import { prepareFlight } from './flight.ts';
import { clearance, partNodes } from './landing.ts';
import { chuteBase } from './parts/chute.ts';
import { addControlPanel, driveControlPanel, type ControlPanelParts, type ControlPanelSpec } from './parts/control-surface.ts';
import { parseCraft, saveCraft } from './parts/craft-file.ts';
import { GRID_FIN_ASPECT, GRID_FIN_CD0, GRID_FIN_FACE, GRID_FIN_PORTS, GRID_FIN_SHAFT, gridFinSteerRocket } from './parts/grid-fin.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';

type V3 = [number, number, number];

const DEG = Math.PI / 180;

/** Each fin: lattice depth 0.3 m along the air, ±20°, 1 rad/s. */
export const GRID_FIN_SPEC: ControlPanelSpec = { chord: 0.3, nodeMass: 10, rate: 3, cap: 20000, limit: 20 * DEG, aspect: GRID_FIN_ASPECT, cd0: GRID_FIN_CD0, refArea: GRID_FIN_FACE };

/** The drop: start height (root over its placed height, metres), the target's offset along +x, metres, and the step cap. */
export const GRID_DROP = { height: 1500, target: 40, steps: 3600 } as const;
/**
 * The booster: the hopper emptied, kg, with its legs stowed (left off): an empty tank and a light
 * cap over a heavy engine, as a spent booster falls. The hopper's splayed legs sit at the leading
 * end of an engine-first fall and act as canards: with them the booster flips within 10 s even
 * under the fins (23.7 probe); a booster's legs fold against it until the landing.
 */
export const GRID_BOOSTER_MASS = { tank: 1000, pod: 300, engine: 1700 } as const;

/** The steerable booster's craft file: the hopper without legs, with the booster's masses and four grid-fin housings. */
export function gridFinBooster(hopperText: string, height: number): ReturnType<typeof parseCraft> {
  const hopper = parseCraft(hopperText);
  const masses: Record<string, number> = GRID_BOOSTER_MASS;
  hopper.parts = hopper.parts
    .filter((p) => !p.id.startsWith('leg'))
    .map((p) => (p.id in masses ? { ...p, params: { ...(p.params as object), mass: masses[p.id]! } } : p)) as typeof hopper.parts;
  hopper.joins = hopper.joins.filter((j) => !j.child.startsWith('leg'));
  const file = gridFinSteerRocket(hopper);
  file.place = { ...file.place, y: file.place.y + height };
  return file;
}

/** The controller runs every `GRID_EVERY` steps (30 Hz). */
export const GRID_EVERY = 2;
/** The per-step weight of the lean-rate low-pass. */
export const GRID_RATE_FILTER = 0.15;

/** What the controller reads after a step. */
export interface GridState {
  /** Horizontal miss to the target and horizontal speed (x, z), m and m/s. */
  e: [number, number];
  v: [number, number];
  /** The craft's lean: the horizontal part of its unit axis, engine to pod (x, z), and its rate per second. */
  tilt: [number, number];
  tiltRate: [number, number];
  /** The fall speed, m/s (positive down). */
  fall: number;
  /** The craft's roll rate about its axis, rad/s (positive turns +x toward +z). */
  roll: number;
  /** Each fin's turn direction as the craft now stands (module docs). */
  turn: readonly V3[];
  step: number;
}

/** A controller: each fin's angle in radians. */
export type GridSteer = (s: GridState) => number[];

/** Controller gains and signs (module docs). */
export interface GridGains {
  /** Attitude: fin push per unit of lean error and per unit of lean rate (1/s). */
  ka: number;
  kr: number;
  /** +1 or -1: which way a fin's push turns the craft. */
  attSign: number;
  /** Guidance: lean wanted per metre of miss and per m/s of sideways speed, and the most lean wanted. */
  kp: number;
  kd: number;
  maxLean: number;
  /** The fall speed at which the full wanted lean is allowed, m/s (it grows as the square below). */
  fullSpeed: number;
  /** +1 or -1: which way a lean carries the craft. */
  leanSign: number;
  /** Roll damping: every fin's angle per rad/s of roll. */
  kroll: number;
  /** The most of each fin's angle the roll damper may take, radians. */
  maxRoll: number;
}
export const GRID_GAINS: GridGains = { ka: 20, kr: 5, attSign: 1, kp: 0.005, kd: 0.025, maxLean: 0.12, fullSpeed: 50, leanSign: 1, kroll: -2, maxRoll: 10 * DEG };

/** Holds the fins at zero (the open-loop fall). */
export const zeroSteer: GridSteer = (s) => s.turn.map(() => 0);

/** Guidance on the miss sets a wanted lean; an attitude loop turns the fins to hold it (module docs). */
export function pdSteer(g: GridGains = GRID_GAINS): GridSteer {
  const lim = GRID_FIN_SPEC.limit;
  const clamp = (x: number, m: number) => Math.max(-m, Math.min(m, x));
  return (s) => {
    // The lean wanted grows with the dynamic pressure: slow, the fins cannot hold it.
    const q = Math.min(1, (s.fall / g.fullSpeed) ** 2);
    const want = [0, 1].map((c) => q * clamp(g.leanSign * (g.kp * s.e[c]! - g.kd * s.v[c]!), g.maxLean));
    const cmd = [0, 1].map((c) => g.attSign * (g.ka * (s.tilt[c]! - want[c]!) + g.kr * s.tiltRate[c]!));
    const roll = clamp(g.kroll * s.roll, g.maxRoll);
    return s.turn.map((t) => clamp(cmd[0]! * t[0] + cmd[1]! * t[2] + roll, lim));
  };
}

export interface GridFinRun {
  /** Where the tank's centre came down (x, z) and the step it touched (-1 if it did not). */
  land: [number, number];
  touchStep: number;
  /** Its fall speed the step before touching, m/s. */
  touchSpeed: number;
  /** Per controller tick: step, place (x, z), fin angles sent, fin angles measured (radians). */
  trace: { step: number; x: number; z: number; y: number; lean: number; tilt: [number, number]; sent: number[]; measured: number[] }[];
  /** Most the craft leaned from upright on the way down, degrees. */
  maxLean: number;
  broken: number;
  hash: bigint;
  recording: Recording;
}

/** Runs the drop with `steer`; `onSecond` is called each simulated second (progress). */
export function runGridFinDrop(core: Core, hopperText: string, steer: GridSteer, opts: { height?: number; target?: number; steps?: number } = {}, onSecond?: (s: number) => void): GridFinRun {
  const height = opts.height ?? GRID_DROP.height;
  const target = opts.target ?? GRID_DROP.target;
  const steps = opts.steps ?? GRID_DROP.steps;
  const flight = prepareFlight(saveCraft(gridFinBooster(hopperText, height)));
  const craft = flight.loaded.craft;
  const setup = flight.setup;
  const fins: ControlPanelParts[] = [];
  const shafts: [number, number][] = [];
  // The fins' indices come from a dry run of the craft's own setup.
  const probe = new World(core);
  try {
    const result = probe.apply(setup);
    if (result.rejected > 0) throw new Error(`${result.rejected} craft records refused`);
    const pos = probe.positions();
    const at = (i: number): V3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
    const base = chuteBase(probe, setup, result);
    for (let k = 0; k < GRID_FIN_PORTS.length; k++) {
      const entry = craft.tree.find((t) => t.id === `fin${k}`);
      if (!entry) throw new Error(`the craft has no fin${k}`);
      const [a, b] = GRID_FIN_SHAFT.hinge.map((p) => entry.nodeOf[p]!) as [number, number];
      const ref = entry.nodeOf[GRID_FIN_SHAFT.ref]!;
      const pa = at(a);
      const pb = at(b);
      const r = Math.hypot(pb[0] - pa[0], pb[2] - pa[2]);
      // Turn direction: up x radial (horizontal), the way a positive angle moves the trailing edge.
      const t: V3 = [(pb[2] - pa[2]) / r, 0, -(pb[0] - pa[0]) / r];
      const p = addControlPanel(setup, base, { hinge: [a, b], ref, at: [pa, pb], aft: [0, 1, 0], up: t }, GRID_FIN_SPEC);
      fins.push(p);
      shafts.push([a, b]);
      base.nodes += 4;
      base.beams += p.beams;
      base.elements += 1;
    }
  } finally {
    probe.free();
  }
  const tank = partNodes(craft, 'tank');
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    const applied = rec.setup(setup);
    if (applied.rejected > 0) throw new Error(`${applied.rejected} setup records refused`);
    const joints = fins.map((p) => [applied.results[p.jointRecord]!, applied.results[p.farJointRecord]!] as const);
    const place = (pos: ArrayLike<number>): [number, number, number] => {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const i of tank) {
        x += pos[3 * i]!;
        y += pos[3 * i + 1]!;
        z += pos[3 * i + 2]!;
      }
      return [x / tank.length, y / tank.length, z / tank.length];
    };
    const engine = partNodes(craft, 'engine');
    const pod = partNodes(craft, 'pod');
    const mean = (pos: ArrayLike<number>, ns: number[]): V3 => {
      const m: V3 = [0, 0, 0];
      for (const i of ns) for (let c = 0; c < 3; c++) m[c] += pos[3 * i + c]! / ns.length;
      return m;
    };
    const out: GridFinRun = { land: [NaN, NaN], touchStep: -1, touchSpeed: NaN, trace: [], maxLean: 0, broken: 0, hash: 0n, recording: null as unknown as Recording };
    let pos = world.positions();
    let prev = place(pos);
    let vel: V3 = [0, 0, 0];
    let prevTilt: [number, number] = [0, 0];
    const tiltRate: [number, number] = [0, 0];
    let prevAzimuth = 0;
    let rollRate = 0;
    const first = new CommandBatch();
    for (const j of joints) driveControlPanel(first, j, GRID_FIN_SPEC, 0);
    let batch = first;
    for (let s = 0; s < steps; s++) {
      rec.step(batch);
      batch = new CommandBatch();
      pos = world.positions();
      const now = place(pos);
      vel = [(now[0] - prev[0]) * 60, (now[1] - prev[1]) * 60, (now[2] - prev[2]) * 60];
      prev = now;
      for (const e of world.events()) if (e.kind === EVENT_JOINT_BROKEN) out.broken++;
      const pa = mean(pos, engine);
      const pb = mean(pos, pod);
      const d: V3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
      const dl = Math.hypot(d[0], d[1], d[2]);
      const tilt: [number, number] = [d[0] / dl, d[2] / dl];
      // Each fin's turn direction as the craft now stands (it rolls), and the roll rate from fin 0's shaft.
      const turn = shafts.map(([a, b]): V3 => {
        const rx = pos[3 * b]! - pos[3 * a]!;
        const rz = pos[3 * b + 2]! - pos[3 * a + 2]!;
        const r = Math.hypot(rx, rz);
        return [rz / r, 0, -rx / r];
      });
      const azimuth = Math.atan2(turn[0]![0], -turn[0]![2]);
      let dAz = azimuth - prevAzimuth;
      if (dAz > Math.PI) dAz -= 2 * Math.PI;
      if (dAz < -Math.PI) dAz += 2 * Math.PI;
      prevAzimuth = azimuth;
      if (s > 0) rollRate += GRID_RATE_FILTER * (dAz * 60 - rollRate);
      // The rate is low-passed (time constant about 0.1 s): the raw difference carries the frame's ringing.
      for (let c = 0; c < 2; c++) tiltRate[c] += GRID_RATE_FILTER * ((tilt[c]! - prevTilt[c]!) * 60 - tiltRate[c]!);
      prevTilt = tilt;
      const lean = Math.acos(Math.max(-1, Math.min(1, d[1] / dl))) / DEG;
      out.maxLean = Math.max(out.maxLean, lean);
      if (clearance(craft, pos, flight.field) <= 0) {
        out.touchStep = s;
        out.touchSpeed = -vel[1];
        out.land = [now[0], now[2]];
        break;
      }
      if ((s + 1) % GRID_EVERY === 0) {
        const angles = steer({ e: [target - now[0], -now[2]], v: [vel[0], vel[2]], tilt, tiltRate: [tiltRate[0], tiltRate[1]], fall: -vel[1], roll: rollRate, turn, step: s + 1 });
        angles.forEach((a, k) => driveControlPanel(batch, joints[k]!, GRID_FIN_SPEC, a));
        const ja = world.joints().angle;
        out.trace.push({ step: s + 1, x: now[0], z: now[2], y: now[1], lean, tilt, sent: angles, measured: joints.map(([a, b]) => (ja[a]! + ja[b]!) / 2) });
      }
      if (onSecond && (s + 1) % 60 === 0) onSecond((s + 1) / 60);
    }
    out.hash = world.stateHash;
    out.recording = rec.finish();
    return out;
  } finally {
    world.free();
  }
}
