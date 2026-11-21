/**
 * Purpose: the headless scenes of plan 007, phase 7.9: the raft afloat (still water or the reference
 * waves, with any of its tanks breached at a keel beam) and the pod splashing down from height with
 * drag only.
 * Value: the claims "a craft floats, rides waves, and sinks when holed" are judged by these functions
 * in tests, natively and in WebAssembly, and the craft page (7.10) can play the same ones.
 *
 * Every scene sends the same commands: the craft (rigid, with aero and its hull, sleeping on), then the
 * water (level 0, 1025 kg/m³) and the waves. No terrain is sent: nothing here touches ground. The
 * waves are the four reference waves of `core/tests/water.rs` (wavelength 20, 35, 60 and 100 m,
 * directions 0, 0.7, 1.9 and 3.0 rad, steepness 1) at a summed steepness times wavenumber times
 * amplitude of `SEA`. A breach is `CMD_BREAK_BEAM` on a beam along the keel of a tank (a wall edge of a
 * floating tank is above the waterline and would not flood it; ER 007, phase 7.8).
 */

import { CommandBatch } from './commands.ts';
import { EVENT_BREAK, EVENT_COMPARTMENT_BREACHED, EVENT_FREEZE, EVENT_YIELD, type Core } from './core.ts';
import { compileCraft, type Craft } from './parts/assemble.ts';
import { loadCraft } from './parts/craft-file.ts';
import { Recorder, type Recording } from './recording.ts';
import { Water } from './water.ts';
import { World } from './world.ts';

/** Water density (kg/m³) of every scene. */
export const WATER_DENSITY = 1025;

/** The reference waves of `core/tests/water.rs`: wavelengths, and directions in radians. */
export const SEA_LENGTHS: readonly number[] = [20, 35, 60, 100];
export const SEA_DIRS: readonly number[] = [0, 0.7, 1.9, 3.0];
/** Summed steepness x wavenumber x amplitude of the sea the scenes use (the 100 m wave is 1.19 m high, the 20 m one 0.24 m). */
export const SEA = 0.3;

/** Appends the water at level 0 and, when `sum` is above zero, the four reference waves summing to `sum`. */
export function addSea(batch: CommandBatch, sum: number = SEA): void {
  batch.setWater(0, WATER_DENSITY);
  if (!(sum > 0)) return;
  for (const [i, length] of SEA_LENGTHS.entries()) {
    const k = (2 * Math.PI) / length;
    batch.addWave(Math.cos(SEA_DIRS[i]!), Math.sin(SEA_DIRS[i]!), length, sum / 4 / k, 1);
  }
}

/** The same sea as a TypeScript `Water`, for a host that draws the surface (`src/water.ts` mirrors the core). */
export function seaWater(sum: number = SEA): Water {
  const water = new Water();
  water.set(0, WATER_DENSITY);
  if (!(sum > 0)) return water;
  for (const [i, length] of SEA_LENGTHS.entries()) {
    const k = (2 * Math.PI) / length;
    water.addWave(Math.cos(SEA_DIRS[i]!), Math.sin(SEA_DIRS[i]!), length, sum / 4 / k, 1);
  }
  return water;
}

/** What went wrong in a run, summed over its steps. */
export interface Trouble {
  freezes: number;
  breaks: number;
  yields: number;
}

function tally(world: World, t: Trouble, breached?: number[]): void {
  for (const e of world.events()) {
    if (e.kind === EVENT_FREEZE) t.freezes++;
    else if (e.kind === EVENT_BREAK) t.breaks++;
    else if (e.kind === EVENT_YIELD) t.yields++;
    else if (e.kind === EVENT_COMPARTMENT_BREACHED && breached) breached.push(e.index);
  }
}

/** The compartment of tank `t` is compartment `t`: tanks come first in the craft and each has one. */
export const RAFT_TANKS = 4;
/** The scene's step rate. */
export const STEPS_PER_SECOND = 60;
/** The raft in the reference waves runs for 120 s. */
export const RAFT_STEPS = 120 * STEPS_PER_SECOND;

/**
 * A beam along the keel of tank `t`: the lowest-numbered beam joining two nodes of a hull triangle of
 * the tank's compartment that both sit at the lowest height of that compartment and differ along the
 * tank's axis (z at its placement), so it is a long edge of the keel quad and shared with no neighbour.
 */
export function keelBeam(craft: Craft, t: number): number {
  const tris = craft.hull.filter((h) => h.compartment === t);
  let low = Infinity;
  for (const h of tris) for (const i of h.nodes) low = Math.min(low, craft.nodes[i]!.y);
  const onKeel = (i: number) => Math.abs(craft.nodes[i]!.y - low) < 1e-9;
  for (const h of tris) {
    for (let e = 0; e < 3; e++) {
      const a = h.nodes[e]!;
      const b = h.nodes[(e + 1) % 3]!;
      if (!onKeel(a) || !onKeel(b)) continue;
      if (!(Math.abs(craft.nodes[a]!.z - craft.nodes[b]!.z) > 1e-9)) continue;
      for (const [i, beam] of craft.beams.entries()) {
        if ((beam.a === a && beam.b === b) || (beam.a === b && beam.b === a)) return i;
      }
    }
  }
  throw new Error(`tank ${t} has no keel beam`);
}

/**
 * `craftText` with its root raised by the height of the sea at step 0 under the craft's centre, so the
 * craft starts on the surface it floats in (the four waves are in phase at step 0, a crest of up to
 * 2.5 m at `SEA` 0.3, and a craft placed for level water would start buried in it).
 */
export function atSurface(core: Core, craftText: string, sea: number): string {
  const loaded = loadCraft(craftText);
  let x = 0;
  let z = 0;
  let m = 0;
  for (const n of loaded.craft.nodes) {
    x += n.mass * n.x;
    z += n.mass * n.z;
    m += n.mass;
  }
  const probe = new World(core);
  const batch = new CommandBatch();
  addSea(batch, sea);
  probe.apply(batch);
  const h = probe.waterSample(x / m, z / m).height;
  probe.free();
  const file = JSON.parse(craftText) as { place: { y: number } };
  file.place.y += h;
  return JSON.stringify(file, null, 2);
}

/** One scene run on the raft or the pod: the series are one value per step. */
export interface FloatRun {
  hash: bigint;
  trouble: Trouble;
  /** Compartments that opened, in event order. */
  breached: number[];
  /** Mass-weighted centre height, m, per step; and the surface height under its place at that step. */
  heave: Float64Array;
  surface: Float64Array;
  /** Attitude per step, rad (see `raftAttitude`); zero for a craft that is not the raft. */
  roll: Float64Array;
  pitch: Float64Array;
  /** Angle of the raft's up from straight up, rad (0 upright, pi inverted), however it has yawed. */
  tilt: Float64Array;
  /** Centre of mass at the start and the end, and the farthest it went from the start in the plane, m. */
  start: [number, number, number];
  end: [number, number, number];
  drift: number;
  /** The fastest node over the run, m/s (a clamp would show as 1000). */
  fastest: number;
  /** Flooded fraction of each compartment at the end. */
  flooded: number[];
  /** The lowest hull node at the end, m below the still level (draft when afloat). */
  keel: number;
  final: Float64Array;
  craft: Craft;
  ms: number;
}

/** The centre of the nodes of compartment `c`'s hull triangles, as indices (each node once). */
function hullNodes(craft: Craft, c: number): number[] {
  const set = new Set<number>();
  for (const h of craft.hull) if (h.compartment === c) for (const i of h.nodes) set.add(i);
  return [...set].sort((a, b) => a - b);
}

function meanOf(p: ArrayLike<number>, nodes: readonly number[]): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const i of nodes) {
    x += p[3 * i]!;
    y += p[3 * i + 1]!;
    z += p[3 * i + 2]!;
  }
  return [x / nodes.length, y / nodes.length, z / nodes.length];
}

/**
 * The raft's attitude, however it has turned about the vertical: roll is the elevation angle of the line
 * from tank 0 to tank 3 (positive raises tank 3), pitch the elevation angle of the line from tank 1 to the
 * pod (positive raises the pod), tilt the angle of the raft's up (the normal of those two lines, signed
 * to start upwards) from straight up, 0 to pi, so a capsize past a quarter turn still shows.
 */
function raftAttitude(p: ArrayLike<number>, groups: readonly (readonly number[])[], sign = 1): [number, number, number] {
  const [t0, t3, t1, pod] = [meanOf(p, groups[0]!), meanOf(p, groups[3]!), meanOf(p, groups[1]!), meanOf(p, groups[4]!)];
  const a = [t3[0] - t0[0], t3[1] - t0[1], t3[2] - t0[2]];
  const c = [pod[0] - t1[0], pod[1] - t1[1], pod[2] - t1[2]];
  const up = [c[1] * a[2] - c[2] * a[1], c[2] * a[0] - c[0] * a[2], c[0] * a[1] - c[1] * a[0]];
  const len = Math.hypot(up[0]!, up[1]!, up[2]!);
  if (sign === 0) return [0, 0, up[1]! < 0 ? -1 : 1];
  return [
    Math.atan2(a[1]!, Math.hypot(a[0]!, a[2]!)),
    Math.atan2(c[1]!, Math.hypot(c[0]!, c[2]!)),
    Math.acos(Math.max(-1, Math.min(1, (sign * up[1]!) / len))),
  ];
}

/** Options of a float run. */
export interface FloatOptions {
  /** Summed steepness of the reference waves; 0 for still water. Default `SEA`. */
  sea?: number;
  /** Steps to run. Default `RAFT_STEPS`. */
  steps?: number;
  /** Tanks to breach (at a keel beam) and the step they are breached at (default 0, before the first step). */
  breach?: readonly number[];
  breachStep?: number;
  /** Extra setup after the craft and the water (the pod's fall adds nothing; the hook is for tests). */
  setup?: (batch: CommandBatch, craft: Craft) => void;
}

/**
 * Runs a craft in the sea: sends the craft (rigid, with aero, hull and sleeping), the water and the
 * waves, then steps, with the optional breaches before the step they name.
 */
export function runFloat(core: Core, craftText: string, options: FloatOptions = {}): FloatRun {
  const sea = options.sea ?? SEA;
  const craft = loadCraft(atSurface(core, craftText, sea)).craft;
  const steps = options.steps ?? RAFT_STEPS;
  const setup = new CommandBatch();
  compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: true });
  setup.setSleeping(true);
  addSea(setup, sea);
  options.setup?.(setup, craft);
  const world = new World(core);
  if (world.apply(setup).rejected !== 0) throw new Error('the float setup was rejected');
  const breaks = (options.breach ?? []).map((t) => keelBeam(craft, t));
  const breachStep = options.breachStep ?? 0;
  const n = craft.nodes.length;
  const mass = craft.nodes.map((m) => m.mass);
  const total = mass.reduce((a, b) => a + b, 0);
  const centre = (p: ArrayLike<number>): [number, number, number] => {
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = 0; i < n; i++) {
      x += mass[i]! * p[3 * i]!;
      y += mass[i]! * p[3 * i + 1]!;
      z += mass[i]! * p[3 * i + 2]!;
    }
    return [x / total, y / total, z / total];
  };
  const trouble: Trouble = { freezes: 0, breaks: 0, yields: 0 };
  const breached: number[] = [];
  const heave = new Float64Array(steps);
  const surface = new Float64Array(steps);
  const roll = new Float64Array(steps);
  const pitch = new Float64Array(steps);
  const tilt = new Float64Array(steps);
  const p0 = world.positions();
  const start = centre(p0);
  const groups = craft.compartments.length === RAFT_TANKS + 1 ? [0, 1, 2, 3, 4].map((c) => hullNodes(craft, c)) : null;
  const sign = groups ? raftAttitude(p0, groups, 0)[2] : 1;
  let prev = p0.slice();
  let fastest = 0;
  let drift = 0;
  const t0 = performance.now();
  for (let s = 0; s < steps; s++) {
    if (s === breachStep && breaks.length > 0) {
      const b = new CommandBatch();
      for (const beam of breaks) b.breakBeam(beam);
      world.apply(b);
    }
    world.step();
    tally(world, trouble, breached);
    const p = world.positions();
    const c = centre(p);
    heave[s] = c[1];
    surface[s] = world.waterSample(c[0], c[2]).height;
    if (groups) {
      const [r, q, u] = raftAttitude(p, groups, sign);
      roll[s] = r;
      pitch[s] = q;
      tilt[s] = u;
    }
    drift = Math.max(drift, Math.hypot(c[0] - start[0], c[2] - start[2]));
    for (let i = 0; i < n; i++) {
      const v = Math.hypot(p[3 * i]! - prev[3 * i]!, p[3 * i + 1]! - prev[3 * i + 1]!, p[3 * i + 2]! - prev[3 * i + 2]!) * STEPS_PER_SECOND;
      if (v > fastest) fastest = v;
    }
    prev = p.slice();
  }
  const ms = (performance.now() - t0) / Math.max(1, steps);
  const final = world.positions().slice();
  const end = centre(final);
  const flooded = craft.compartments.map((_, i) => world.compartmentFlooded(i));
  let keel = Infinity;
  for (const h of craft.hull) for (const i of h.nodes) keel = Math.min(keel, final[3 * i + 1]!);
  const hash = world.stateHash;
  world.free();
  return { hash, trouble, breached, heave, surface, roll, pitch, tilt, start, end, drift, fastest, flooded, keel: -keel, final, craft, ms };
}

/** The recorded raft script: the reference sea, tank 3 holed at step 600, 60 s (3600 steps) in all. */
export const RECORDED_BREACH_TANK = 3;
export const RECORDED_BREACH_STEP = 600;
export const RECORDED_STEPS = 60 * STEPS_PER_SECOND;

/**
 * The raft's scripted run as a recording: the setup of runFloat as list 0, then one empty list per
 * step but the breach at RECORDED_BREACH_STEP, with a hash every second. It is what the native replay
 * (core/tests/raft.rs) and the WebAssembly re-run must agree on to the last bit.
 */
export function recordRaft(core: Core, craftText: string): Recording {
  const craft = loadCraft(atSurface(core, craftText, SEA)).craft;
  const setup = new CommandBatch();
  compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: true });
  setup.setSleeping(true);
  addSea(setup, SEA);
  const world = new World(core);
  const rec = new Recorder(world);
  if (rec.setup(setup).rejected !== 0) throw new Error('the raft setup was rejected');
  const beam = keelBeam(craft, RECORDED_BREACH_TANK);
  for (let s = 0; s < RECORDED_STEPS; s++) {
    if (s === RECORDED_BREACH_STEP) {
      const b = new CommandBatch();
      b.breakBeam(beam);
      rec.step(b);
    } else rec.step();
  }
  const out = rec.finish();
  world.free();
  return out;
}

// --- The pod's splashdown ----------------------------------------------------------------------

/** The height the pod is released at, m over the water, and the steps the scene runs (60 s: the fall and the settling). */
export const SPLASH_HEIGHT = 300;
export const SPLASH_STEPS = 60 * STEPS_PER_SECOND;

/**
 * A craft file of the pod alone, from the hopper's own file: the same pod part, now the root, bottom
 * ring down (its wide end leads), `height` m above the water, with no engine.
 */
export function podCraft(hopperText: string, height: number = SPLASH_HEIGHT): string {
  const file = JSON.parse(hopperText) as { parts: { id: string; type: string }[]; place: Record<string, number>; root: string; joins: unknown[] };
  const pod = file.parts.find((p) => p.type === 'pod');
  if (!pod) throw new Error('the hopper has no pod');
  return JSON.stringify({ ...file, root: pod.id, place: { x: 0, y: height, z: 0, yaw: 0 }, parts: [pod], joins: [] }, null, 2);
}

/** The fall's own readings, on top of the float run: the speed at the surface and the step it arrived. */
export interface SplashRun extends FloatRun {
  /** The first step the pod's lowest node is under the surface, or -1. */
  entryStep: number;
  /** The downward speed of the centre at that step, m/s. */
  entrySpeed: number;
}

/** The pod falls through the air with drag only (no thrust) into the sea and floats. */
export function runSplash(core: Core, hopperText: string, options: FloatOptions = {}): SplashRun {
  const run = runFloat(core, podCraft(hopperText, SPLASH_HEIGHT), { steps: SPLASH_STEPS, ...options });
  // The entry: the first step the centre has fallen to the height of the pod's own half-extent over the surface.
  let entryStep = -1;
  for (let s = 0; s < run.heave.length; s++) {
    if (run.heave[s]! - run.surface[s]! < 0.5) {
      entryStep = s;
      break;
    }
  }
  const entrySpeed = entryStep > 0 ? (run.heave[entryStep - 1]! - run.heave[entryStep]!) * STEPS_PER_SECOND : 0;
  return { ...run, entryStep, entrySpeed };
}
