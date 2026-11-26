/**
 * Purpose: plan 010, phase 10.0. The seven scenarios S1 to S7 of the mesh separation test family and a runner
 * that drives each through the page's own rig (`PanelBuilder` panels, `FxRig`, `rig.tearAttributes()`), keeping
 * what the page would hold at the checkpoint steps.
 * Value: a known cut and a known motion, so every drawn corner has an expected place that does not depend on
 * how the faces are bound.
 *
 * Motion: there is no velocity command, so a piece is driven by the same `addForce` (`m * a`) on every one of
 * its nodes each step; the core's gravity (always 9.81 m/s^2 down, no switch) is cancelled by `m * g` upward
 * on every free node. A rigid piece then moves as `x0 + a * h^2 * (n^2 / 2 + n / (2 * N))`, `n` the steps
 * driven and `N` the substeps per step (`closedForm`, fitted and checked in 10.0 to 1e-9).
 *
 * The plan's cuts at x = 4, 6 and 8 lie on lattice node planes if nodes sit on whole half metres, so the
 * lattice is shifted by a quarter metre (nodes at 0.25 + 0.5 i): a cut at x = 6 then breaks the beams of the
 * layer between the node planes 5.75 and 6.25, and the skin quads of that layer straddle the cut, as they do
 * on a real break. (Logged in the engineering record.)
 */

import { CommandBatch, NO_SEGMENT } from '../../src/commands.ts';
import { Core } from '../../src/core.ts';
import type { TearOptions } from '../../src/effects/tear.ts';
import { FxRig, type PageReads } from '../../src/fx-rig.ts';
import { skinAttributes, type SkinAttributes } from '../../src/skin.ts';
import { World } from '../../src/world.ts';
import { buildLattice, type Lattice } from './lattice.ts';

const WASM_PATH = new URL('../../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
let corePromise: Promise<Core> | null = null;
/** Loads the core in Node. The fs import is lazy so this module also loads in a browser, where the page makes its own core from the fetched wasm. */
export const loadCore = (): Promise<Core> => (corePromise ??= import('node:fs').then(({ readFileSync }) => Core.load(new Uint8Array(readFileSync(WASM_PATH)))));

/** Core constants the scenarios depend on (checked in the 10.0 test). */
export const SUBSTEPS = 24;
export const GRAVITY = 9.81;
export const STEP_SECONDS = 1 / 60;
/** A node's mass in kg (inverse mass 0.01). */
export const NODE_MASS = 100;
/** Pull of a driven piece, m/s^2 (the plan's `a`). */
export const PULL = 0.5;
/** The cut step: the break commands go out with the batch of this step. */
export const CUT_STEP = 60;
/** Steps at which the page's attributes and positions are kept. */
export const CHECKPOINTS: readonly number[] = [59, 61, 75, 90, 120, 180, 300];

const BEAM = { compliance: 1e-8, damping: 0, yieldStrain: 1, breakStrain: 2 } as const;
/** The thread of S3: so soft it carries no load, and only a command breaks it. */
const THREAD = { compliance: 1, damping: 0, yieldStrain: 1e9, breakStrain: 1e9 } as const;

/** Small deterministic integer generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Scenario {
  readonly id: string;
  readonly index: number;
  readonly title: string;
  readonly lattice: Lattice;
  /** Whether the lattice carries two segments split at the first cut plane (a seam that opens). */
  readonly seam: boolean;
  /** Nodes pinned for the whole run (inverse mass zero). */
  readonly pinned: ReadonlySet<number>;
  /** x of each cut plane (they split the structure into `cutPlanes.length + 1` pieces from `cutStep` on). */
  readonly cutPlanes: readonly number[];
  readonly cutStep: number;
  /** Beams broken by command, per step (sorted by beam index inside a step). */
  readonly breaks: ReadonlyMap<number, readonly number[]>;
  /** Beams of the cut layers: every beam across a cut plane, by plane. */
  readonly cutBeams: readonly (readonly number[])[];
  /** The surviving thread (S3), or -1. */
  readonly thread: number;
  /** Per-node extra force at a step, in newtons (gravity is cancelled on top of it). */
  readonly force: (step: number, node: number, out: [number, number, number]) => void;
  /** Whether every piece moves as a rigid translation with a closed form. */
  readonly translation: boolean;
  /** The acceleration (m/s^2, along x) of each piece from `cutStep` on, for translation scenarios. */
  readonly pieceAccel: readonly number[];
}

/** The piece (0-based, from the low x end) a point at rest x belongs to, from the cut step on. */
export function pieceAtX(s: Scenario, x: number, step: number): number {
  if (step < s.cutStep) return 0;
  let p = 0;
  for (const c of s.cutPlanes) if (x > c) p++;
  return p;
}

/** The piece of every node at `step` (all zero before the cut). */
export function nodePieces(s: Scenario, step: number): Int32Array {
  const out = new Int32Array(s.lattice.nodeCount);
  for (let n = 0; n < out.length; n++) out[n] = pieceAtX(s, s.lattice.rest[n * 3]!, step);
  return out;
}

export function pieceCount(s: Scenario): number {
  return s.cutPlanes.length + 1;
}

/** The beams with one end below `x` and the other above. */
function beamsAcross(l: Lattice, x: number): number[] {
  const out: number[] = [];
  l.beams.forEach((b, i) => {
    const xa = l.rest[b.a * 3]!;
    const xb = l.rest[b.b * 3]!;
    if (Math.min(xa, xb) < x && Math.max(xa, xb) > x) out.push(i);
  });
  return out;
}

const BAR = { nx: 24, ny: 3, nz: 3, spacing: 0.5, origin: [0.25, 5, 0] as const };
const SLAB = { nx: 24, ny: 9, nz: 2, spacing: 0.5, origin: [0.25, 5, 0] as const };

const none = (): void => {};

/** A driven translation: force `m * a` along x on the nodes of a piece. */
function pullForce(s: () => Scenario): Scenario['force'] {
  return (step, node, out) => {
    const sc = s();
    if (step <= sc.cutStep) return;
    const a = sc.pieceAccel[pieceAtX(sc, sc.lattice.rest[node * 3]!, step)] ?? 0;
    out[0] += NODE_MASS * a;
  };
}

function make(id: string, index: number, title: string, spec: typeof BAR | typeof SLAB, opts: Partial<Scenario> & { cutPlanes: readonly number[] }): Scenario {
  const lattice = buildLattice(spec);
  const cutBeams = opts.cutPlanes.map((x) => beamsAcross(lattice, x));
  const base: Scenario = {
    id,
    index,
    title,
    lattice,
    seam: false,
    pinned: new Set(),
    cutStep: CUT_STEP,
    breaks: new Map(),
    cutBeams,
    thread: -1,
    force: none,
    translation: true,
    pieceAccel: [],
    ...opts,
  };
  return base;
}

/** S1: a bar cut across at x = 6 and its ends pulled apart. */
export function s1(): Scenario {
  const sc: Scenario = make('S1', 1, 'bar, clean cut at x = 6, ends pulled apart', BAR, { cutPlanes: [6], pieceAccel: [-PULL, PULL] });
  return withBreaks({ ...sc, force: pullForce(() => sc) }, [[sc.cutStep, sc.cutBeams[0]!]]);
}

/** S2: a bar cut at x = 4 and 8, ends out, the middle still. */
export function s2(): Scenario {
  const sc: Scenario = make('S2', 2, 'bar, clean cuts at x = 4 and 8, ends out, middle still', BAR, { cutPlanes: [4, 8], pieceAccel: [-PULL, 0, PULL] });
  const both = [...sc.cutBeams[0]!, ...sc.cutBeams[1]!].sort((a, b) => a - b);
  return withBreaks({ ...sc, force: pullForce(() => sc) }, [[sc.cutStep, both]]);
}

/** S3: a slab cut across at x = 6 but for one thread; the thread is broken by command at step 150. */
export function s3(): Scenario {
  const sc: Scenario = make('S3', 3, 'slab, ragged cut at x = 6 with one thread, thread broken at step 150', SLAB, { cutPlanes: [6], pieceAccel: [-PULL, PULL], translation: false });
  const rand = rng(0x5eed0010 + 3);
  // The thread: a seeded axis beam of the layer, away from the slab's border rows.
  const candidates = sc.cutBeams[0]!.filter((b) => {
    const l = sc.lattice;
    const [, j, k] = l.coords(l.beams[b]!.a);
    return l.beams[b]!.kind === 'axis' && j > 1 && j < l.spec.ny - 2 && k >= 0;
  });
  const thread = candidates[Math.floor(rand() * candidates.length)]!;
  const first = sc.cutBeams[0]!.filter((b) => b !== thread);
  return withBreaks({ ...sc, thread, force: pullForce(() => sc) }, [
    [sc.cutStep, first],
    [150, [thread]],
  ]);
}

/** S4: the S1 cut on a lattice with two segments; the cut beams are the seam, so the seam opens. */
export function s4(): Scenario {
  const sc: Scenario = make('S4', 4, 'slab, cut exactly along a segment seam at x = 6, ends pulled apart', SLAB, { cutPlanes: [6], pieceAccel: [-PULL, PULL], seam: true });
  return withBreaks({ ...sc, force: pullForce(() => sc) }, [[sc.cutStep, sc.cutBeams[0]!]]);
}

/** The tip force of the bending scenarios, newtons per tip node (tuned in 10.0 for a visible but small bend). */
export const BEND_TIP_FORCE = 1200;
/** Steps over which the tip force ramps up. */
export const BEND_RAMP = 60;

function bentBar(id: string, index: number, title: string, cutPlanes: readonly number[], cutStep: number, farAccel: number): Scenario {
  const lattice = buildLattice(BAR);
  const pinned = new Set<number>();
  const tip = new Set<number>();
  for (let k = 0; k < BAR.nz; k++)
    for (let j = 0; j < BAR.ny; j++) {
      pinned.add(lattice.id(0, j, k));
      tip.add(lattice.id(BAR.nx - 1, j, k));
    }
  const sc = make(id, index, title, BAR, { cutPlanes, cutStep, pinned, translation: false, pieceAccel: cutPlanes.length ? [0, farAccel] : [] });
  // The tip is pushed until the cut; after it the far piece springs free of the load and is pulled out.
  const force: Scenario['force'] = (step, node, out) => {
    if (step <= cutStep || !cutPlanes.length) {
      if (tip.has(node)) out[1] += BEND_TIP_FORCE * Math.min(1, step / BEND_RAMP);
      return;
    }
    out[0] += NODE_MASS * (sc.pieceAccel[pieceAtX(sc, lattice.rest[node * 3]!, step)] ?? 0);
  };
  return withBreaks({ ...sc, force }, cutPlanes.length ? [[cutStep, sc.cutBeams[0]!]] : []);
}

/** S5: a bar clamped at one end, the far end pushed sideways: bent, not broken (the control). */
export function s5(): Scenario {
  return bentBar('S5', 5, 'bar, one end clamped, far end pushed sideways (control)', [], CUT_STEP, 0);
}

/** S6: S5 cut clean at x = 3, near the clamp where the bend is greatest, at step 120. */
export function s6(): Scenario {
  return bentBar('S6', 6, 'S5 with a clean cut at x = 3 at step 120, far piece then pulled out', [3], 120, PULL);
}

/** Angular acceleration of the twisted half of S7, rad/s^2, applied for `TWIST_STEPS` steps after the cut. */
export const TWIST_ALPHA = 0.4;
export const TWIST_STEPS = 30;


/** S7: a bar cut at x = 6; the far half is twisted about its axis by tangential forces, then released. */
export function s7(): Scenario {
  const sc = make('S7', 7, 'bar, clean cut at x = 6, ends pulled apart, far half twisted then released', BAR, { cutPlanes: [6], translation: false, pieceAccel: [-PULL, PULL] });
  const l = sc.lattice;
  const cy = l.rest[l.id(0, 1, 1) * 3 + 1]!;
  const cz = l.rest[l.id(0, 1, 1) * 3 + 2]!;
  const force: Scenario['force'] = (step, node, out) => {
    if (step <= sc.cutStep) return;
    const piece = pieceAtX(sc, l.rest[node * 3]!, step);
    out[0] += NODE_MASS * sc.pieceAccel[piece]!;
    if (step > sc.cutStep + TWIST_STEPS || piece !== 1) return;
    const ry = l.rest[node * 3 + 1]! - cy;
    const rz = l.rest[node * 3 + 2]! - cz;
    // x-hat cross r = (0, -rz, ry)
    out[1] += NODE_MASS * TWIST_ALPHA * -rz;
    out[2] += NODE_MASS * TWIST_ALPHA * ry;
  };
  return withBreaks({ ...sc, force }, [[sc.cutStep, sc.cutBeams[0]!]]);
}

function withBreaks(sc: Scenario, list: readonly (readonly [number, readonly number[]])[]): Scenario {
  const breaks = new Map<number, readonly number[]>();
  for (const [step, beams] of list) breaks.set(step, [...beams].sort((a, b) => a - b));
  return { ...sc, breaks };
}

export const SCENARIOS: readonly (() => Scenario)[] = [s1, s2, s3, s4, s5, s6, s7];

/** The uncut mesh the page draws with the layer off: every vertex of the panel set on its original binding. */
export interface DrawnMesh {
  readonly attr: SkinAttributes;
  readonly indices: Uint32Array;
  /** Rest position of each drawn vertex, three per vertex. */
  readonly restPositions: Float64Array;
  /** The uncut vertex each drawn vertex copies. */
  readonly source: Uint32Array;
}

export function uncutMesh(s: Scenario): DrawnMesh {
  const p = s.lattice.panels;
  return { attr: skinAttributes(p.binding), indices: p.indices, restPositions: p.positions, source: Uint32Array.from({ length: p.binding.vertexCount }, (_, i) => i) };
}

/** What the page holds after one step, kept at a checkpoint. */
export interface Checkpoint {
  readonly step: number;
  /** Node positions after this step and after the one before it (the page lerps between them). */
  readonly positions: Float64Array;
  readonly prev: Float64Array;
  readonly nodeVessel: Uint32Array;
  readonly mesh: DrawnMesh;
  readonly version: number;
  readonly hidden: number;
}

export interface ScenarioRun {
  readonly scenario: Scenario;
  readonly hash: string;
  /** Node positions after every step, index 0 the setup. */
  readonly trace: Float64Array[];
  readonly checkpoints: ReadonlyMap<number, Checkpoint>;
  /** The substeps per step the core used on the first driven step (read from the closed-form fit). */
  readonly vessels: number;
  readonly layerMs: number;
}

export interface RunOptions {
  /** `off` runs the core alone (no rig): the layer-off hash. */
  readonly layer?: 'on' | 'off';
  readonly steps?: number;
  readonly checkpoints?: readonly number[];
  /** Test-only tear knobs (`maxWeightSum`, `stretchHide`); the defaults are the page's. */
  readonly tear?: Omit<TearOptions, 'unshared'>;
  /** Control: the rig is fed one vessel for every node (the vessel read withheld), so only the seams cut the mesh. */
  readonly seamOnly?: boolean;
}

/** Commands that build the scenario's world: nodes (pinned ones with inverse mass 0), beams, and for S4 the two segments. */
export function setupCommands(s: Scenario): CommandBatch {
  const l = s.lattice;
  const batch = new CommandBatch();
  for (let n = 0; n < l.nodeCount; n++) batch.addNode(l.rest[n * 3]!, l.rest[n * 3 + 1]!, l.rest[n * 3 + 2]!, s.pinned.has(n) ? 0 : 1 / NODE_MASS, 0.05);
  l.beams.forEach((b, i) => {
    const spec = i === s.thread ? THREAD : BEAM;
    batch.addBeam(b.a, b.b, { rest: b.rest, ...spec });
  });
  // The core splits vessels only in a world that has segments (as every craft on the page does), so each
  // scenario has one: a single root segment holding every node, or, for the seam variant, two joined at the cut.
  batch.addSegment(NO_SEGMENT, 0, 0, 0);
  if (s.seam) batch.addSegment(0, 0, 1, 1);
  for (let n = 0; n < l.nodeCount; n++) batch.setNodeSegment(n, s.seam && l.rest[n * 3]! > s.cutPlanes[0]! ? 1 : 0);
  return batch;
}

/** The commands of one step: breaks, driving forces and the cancelling of gravity. */
export function stepCommands(s: Scenario, step: number, batch: CommandBatch): void {
  const l = s.lattice;
  for (const b of s.breaks.get(step) ?? []) batch.breakBeam(b);
  const f: [number, number, number] = [0, 0, 0];
  for (let n = 0; n < l.nodeCount; n++) {
    if (s.pinned.has(n)) continue;
    f[0] = 0;
    f[1] = NODE_MASS * GRAVITY;
    f[2] = 0;
    s.force(step, n, f);
    batch.addForce(n, f[0], f[1], f[2]);
  }
}

/** Runs the scenario; with the layer on it feeds the page's rig every step and keeps what the page holds at the checkpoints. */
export async function runScenario(s: Scenario, opts: RunOptions = {}): Promise<ScenarioRun> {
  const layer = opts.layer ?? 'on';
  const steps = opts.steps ?? 300;
  const keep = new Set(opts.checkpoints ?? CHECKPOINTS);
  const world = new World(await loadCore());
  try {
    world.apply(setupCommands(s));
    const l = s.lattice;
    if (world.snapshot().beams.ends.length / 2 !== l.beams.length) throw new Error(`${s.id}: the core took ${world.snapshot().beams.ends.length / 2} of ${l.beams.length} beams`);
    const rig = layer === 'on' ? new FxRig({ panels: l.panels, beamEnds: Uint32Array.from(world.snapshot().beams.ends), segments: world.segments(), engines: [], groups: [] }, {}, opts.tear) : null;
    let pageAttr: SkinAttributes | null = rig ? skinAttributes(rig.cutPanels.binding) : null;
    const trace: Float64Array[] = [Float64Array.from(world.positions())];
    const checkpoints = new Map<number, Checkpoint>();
    let vessels = 1;
    for (let step = 1; step <= steps; step++) {
      const batch = new CommandBatch();
      stepCommands(s, step, batch);
      world.apply(batch);
      world.step();
      const positions = Float64Array.from(world.positions());
      trace.push(positions);
      const nv = world.vessels();
      vessels = Math.max(vessels, new Set(Array.from(nv.nodeVessel).filter((v) => v !== 0xffffffff)).size);
      if (!rig) continue;
      const reads: PageReads = { step, positions: world.positions(), events: world.events(), vessels: opts.seamOnly ? { ...nv, ids: 1, nodeVessel: new Uint32Array(nv.nodeVessel.length), segmentVessel: new Uint32Array(nv.segmentVessel.length) } : nv, pairs: world.craftPairs(), props: Array.from({ length: nv.ids }, (_, v) => world.vesselProps(v)), beamFlags: world.snapshot().beams.flags, grid: null };
      rig.feed(reads);
      pageAttr = rig.tearAttributes() ?? pageAttr;
      if (keep.has(step)) {
        const mesh: DrawnMesh = { attr: pageAttr!, indices: rig.tear.indices, restPositions: rig.cutPanels.positions, source: rig.tear.source };
        checkpoints.set(step, { step, positions, prev: trace[step - 1]!, nodeVessel: Uint32Array.from(nv.nodeVessel), mesh, version: rig.tear.version, hidden: rig.tear.hidden });
      }
    }
    return { scenario: s, hash: String(world.stateHash), trace, checkpoints, vessels, layerMs: rig ? rig.ms : 0 };
  } finally {
    world.free();
  }
}

/** The closed form of a driven translation: `n` steps driven at acceleration `a`, `N` substeps a step. */
export function closedForm(a: number, n: number, substeps: number): number {
  return a * STEP_SECONDS * STEP_SECONDS * (0.5 * n * n + n / (2 * substeps));
}
