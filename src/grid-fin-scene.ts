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
 * negative. The craft rolls in air with no fins too (the plain hopper, about 100°/s by 8 s), which
 * the damper holds down; that roll is a follow-up for the body aero, not this phase.
 * Since phase 23.8 the four lattices and their actions (`fin0` to `fin3`, value in radians) are in
 * the craft file (`gridFinBooster`).
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { acos, atan2, hypot3 } from './det-math.ts';
import { EVENT_JOINT_BROKEN } from './core.ts';
import { prepareFlight, type Flight } from './flight.ts';
import { clearance, partNodes } from './landing.ts';
import type { ControlPanelSpec } from './parts/control-surface.ts';
import { buildControls, sendControlAction, type BuiltControls } from './parts/controls.ts';
import { parseCraft, saveCraft } from './parts/craft-file.ts';
import { GRID_FIN_ASPECT, GRID_FIN_CD0, GRID_FIN_FACE, GRID_FIN_PORTS, GRID_FIN_SHAFT, gridFinPoint, gridFinSteerRocket } from './parts/grid-fin.ts';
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

/**
 * The steerable booster's craft file: the hopper without legs, with the booster's masses, four
 * grid-fin housings, the lattice on each (`fin0` to `fin3`, the same ids as their housings) and an
 * action per fin, in radians. The lattice lies up the shaft's paddle (aft: lower rail to upper) and
 * its hinge runs from the shaft's outer end inwards, so a positive angle turns it towards
 * up x radial, the controller's turn direction.
 */
export function gridFinBooster(hopperText: string, height: number): ReturnType<typeof parseCraft> {
  const hopper = parseCraft(hopperText);
  const masses: Record<string, number> = GRID_BOOSTER_MASS;
  hopper.parts = hopper.parts
    .filter((p) => !p.id.startsWith('leg'))
    .map((p) => (p.id in masses ? { ...p, params: { ...(p.params as object), mass: masses[p.id]! } } : p)) as typeof hopper.parts;
  hopper.joins = hopper.joins.filter((j) => !j.child.startsWith('leg'));
  const file = gridFinSteerRocket(hopper);
  file.place = { ...file.place, y: file.place.y + height };
  const [inner, outer] = GRID_FIN_SHAFT.hinge;
  file.controls = GRID_FIN_PORTS.map((_, k) => ({ id: `fin${k}`, type: 'panel' as const, part: `fin${k}`, hinge: [outer, inner] as [number, number], ref: GRID_FIN_SHAFT.ref, aft: [gridFinPoint(0, 'lo', 1), inner] as [number, number], spec: { ...GRID_FIN_SPEC } }));
  file.controlActions = GRID_FIN_PORTS.map((_, k) => ({ name: `fin${k}`, targets: [{ control: `fin${k}`, scale: 1 }] }));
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

/** The drop's setup: the booster's flight, its built fins, and the pilot that steers it with `steer`. */
export function prepareGridFinDrop(core: Core, hopperText: string, steer: GridSteer, opts: { height?: number; target?: number } = {}): { flight: Flight; built: BuiltControls; pilot: GridFinPilot } {
  const height = opts.height ?? GRID_DROP.height;
  const flight = prepareFlight(saveCraft(gridFinBooster(hopperText, height)));
  const built = buildControls(core, flight.setup, flight.loaded.file, flight.loaded.craft);
  return { flight, built, pilot: new GridFinPilot(flight, built, steer, opts.target ?? GRID_DROP.target) };
}

/** What the pilot read after a step. */
export interface GridReading {
  /** The tank's centre and its velocity, m and m/s. */
  now: V3;
  vel: V3;
  /** Lean from upright, degrees, and the lean vector (x, z). */
  lean: number;
  tilt: [number, number];
  /** True once the craft has touched the ground: nothing more is sent. */
  touched: boolean;
  /** The fin angles sent for the next step, or `null` on a step with no tick. */
  angles: number[] | null;
}

/**
 * The steering loop: reads the positions after each step and, every `GRID_EVERY` steps, sends each
 * fin's angle for the next. `steer` may be swapped between steps (the page's Steer buttons).
 */
export class GridFinPilot {
  steer: GridSteer;
  readonly target: number;
  readonly flight: Flight;
  readonly built: BuiltControls;
  /** Each fin's shaft nodes, inner to outer (the turn direction is up x radial). */
  readonly shafts: [number, number][];
  readonly tank: number[];
  readonly engine: number[];
  readonly pod: number[];
  touched = false;
  #prev: V3 | null = null;
  #prevTilt: [number, number] = [0, 0];
  #tiltRate: [number, number] = [0, 0];
  #prevAzimuth = 0;
  #rollRate = 0;

  constructor(flight: Flight, built: BuiltControls, steer: GridSteer, target: number) {
    const craft = flight.loaded.craft;
    this.flight = flight;
    this.built = built;
    this.steer = steer;
    this.target = target;
    this.shafts = GRID_FIN_PORTS.map((_, k) => {
      const entry = craft.tree.find((t) => t.id === `fin${k}`)!;
      return GRID_FIN_SHAFT.hinge.map((p) => entry.nodeOf[p]!) as [number, number];
    });
    this.tank = partNodes(craft, 'tank');
    this.engine = partNodes(craft, 'engine');
    this.pod = partNodes(craft, 'pod');
  }

  /** The tank's centre. */
  place(pos: ArrayLike<number>): V3 {
    let x = 0;
    let y = 0;
    let z = 0;
    for (const i of this.tank) {
      x += pos[3 * i]!;
      y += pos[3 * i + 1]!;
      z += pos[3 * i + 2]!;
    }
    return [x / this.tank.length, y / this.tank.length, z / this.tank.length];
  }

  /** Takes the positions before the first step. */
  start(pos: ArrayLike<number>): void {
    this.#prev = this.place(pos);
  }

  /** Reads the positions after step `s`; on a tick, appends the fin actions for step `s + 1` to `batch`. */
  after(pos: Float64Array, s: number, batch: CommandBatch): GridReading {
    const mean = (ns: number[]): V3 => {
      const m: V3 = [0, 0, 0];
      for (const i of ns) for (let c = 0; c < 3; c++) m[c] += pos[3 * i + c]! / ns.length;
      return m;
    };
    const now = this.place(pos);
    const prev = this.#prev ?? now;
    const vel: V3 = [(now[0] - prev[0]) * 60, (now[1] - prev[1]) * 60, (now[2] - prev[2]) * 60];
    this.#prev = now;
    const pa = mean(this.engine);
    const pb = mean(this.pod);
    const d: V3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const dl = hypot3(d[0], d[1], d[2]);
    const tilt: [number, number] = [d[0] / dl, d[2] / dl];
    // Each fin's turn direction as the craft now stands (it rolls), and the roll rate from fin 0's shaft.
    const turn = this.shafts.map(([a, b]): V3 => {
      const rx = pos[3 * b]! - pos[3 * a]!;
      const rz = pos[3 * b + 2]! - pos[3 * a + 2]!;
      const r = Math.sqrt(rx * rx + rz * rz);
      return [rz / r, 0, -rx / r];
    });
    // Own trig, not Math's: Chrome's and Node's atan2 and acos differ by an ulp (23.9).
    const azimuth = atan2(turn[0]![0], -turn[0]![2]);
    let dAz = azimuth - this.#prevAzimuth;
    if (dAz > Math.PI) dAz -= 2 * Math.PI;
    if (dAz < -Math.PI) dAz += 2 * Math.PI;
    this.#prevAzimuth = azimuth;
    if (s > 0) this.#rollRate += GRID_RATE_FILTER * (dAz * 60 - this.#rollRate);
    // The rate is low-passed (time constant about 0.1 s): the raw difference carries the frame's ringing.
    for (let c = 0; c < 2; c++) this.#tiltRate[c] += GRID_RATE_FILTER * ((tilt[c]! - this.#prevTilt[c]!) * 60 - this.#tiltRate[c]!);
    this.#prevTilt = tilt;
    const lean = acos(Math.max(-1, Math.min(1, d[1] / dl))) / DEG;
    if (this.touched || clearance(this.flight.loaded.craft, pos, this.flight.field) <= 0) {
      this.touched = true;
      return { now, vel, lean, tilt, touched: true, angles: null };
    }
    let angles: number[] | null = null;
    if ((s + 1) % GRID_EVERY === 0) {
      angles = this.steer({ e: [this.target - now[0], -now[2]], v: [vel[0], vel[2]], tilt, tiltRate: [this.#tiltRate[0], this.#tiltRate[1]], fall: -vel[1], roll: this.#rollRate, turn, step: s + 1 });
      angles.forEach((a, k) => sendControlAction(batch, this.built, `fin${k}`, a));
    }
    return { now, vel, lean, tilt, touched: false, angles };
  }
}

/** Runs the drop with `steer`; `onSecond` is called each simulated second (progress). */
export function runGridFinDrop(core: Core, hopperText: string, steer: GridSteer, opts: { height?: number; target?: number; steps?: number } = {}, onSecond?: (s: number) => void): GridFinRun {
  const steps = opts.steps ?? GRID_DROP.steps;
  const { flight, built, pilot } = prepareGridFinDrop(core, hopperText, steer, opts);
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    const applied = rec.setup(flight.setup);
    if (applied.rejected > 0) throw new Error(`${applied.rejected} setup records refused`);
    const joints = GRID_FIN_PORTS.map((_, k) => built.panels.get(`fin${k}`)!.joints);
    const out: GridFinRun = { land: [NaN, NaN], touchStep: -1, touchSpeed: NaN, trace: [], maxLean: 0, broken: 0, hash: 0n, recording: null as unknown as Recording };
    pilot.start(world.positions());
    let batch = new CommandBatch();
    for (let s = 0; s < steps; s++) {
      rec.step(batch);
      batch = new CommandBatch();
      const pos = world.positions();
      for (const e of world.events()) if (e.kind === EVENT_JOINT_BROKEN) out.broken++;
      const r = pilot.after(pos, s, batch);
      out.maxLean = Math.max(out.maxLean, r.lean);
      if (r.touched) {
        out.touchStep = s;
        out.touchSpeed = -r.vel[1];
        out.land = [r.now[0], r.now[2]];
        break;
      }
      if (r.angles) {
        const ja = world.joints().angle;
        out.trace.push({ step: s + 1, x: r.now[0], z: r.now[2], y: r.now[1], lean: r.lean, tilt: r.tilt, sent: r.angles, measured: joints.map(([a, b]) => (ja[a]! + ja[b]!) / 2) });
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
