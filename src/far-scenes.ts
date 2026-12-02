/**
 * Purpose: plan 015, phase 15.2: a scene moved far from the world origin, and run against itself at
 * the origin, step by step. `shiftList` moves a command list by `d` metres (nodes, the terrain and
 * deformable grid corners, terrain heights, the water level, and the air's sea-level density for a
 * height shift); `perturbList` moves every node by one ulp, the control spread; `runLockstep` steps
 * a reference world and any number of moved or perturbed copies side by side and measures how far
 * each one strays from the reference: positions with the offset taken off, joint and slider
 * positions, craft contact counts and gaps, energy, yields, breaks, freezes, sleep, and at the end
 * the deformable grid, flooding, segment mass properties and the 32-bit render buffer's error.
 * Value: the far-from-origin numbers of the roadmap's checks K3 to K5 come from here; nothing in the
 * core changes. A run at the origin with every node one ulp off shows how much a scene diverges on
 * its own (a crash is chaotic), so a far run fails only where it leaves that spread.
 *
 * The shift is exact for whole-metre `d` (every coordinate the scenes use is a multiple of a power
 * of two far above 2⁻³⁰ m), so a far scene starts as the same scene; what differs is the rounding
 * of every sum the core then does in absolute coordinates. The deformable grid stays a whole number
 * of cells from the terrain corner because both move by the same `d`.
 */

import {
  CMD_ADD_NODE,
  CMD_ADD_WAVE,
  CMD_SET_AIR,
  CMD_SET_DEFORM_GRID,
  CMD_SET_INV_MASS,
  CMD_SET_TERRAIN,
  CMD_SET_WATER,
  CMD_TERRAIN_HEIGHTS,
  CMD_ADD_COMPARTMENT,
  CommandBatch,
  COMMAND_BYTES,
} from './commands.ts';
import { EVENT_BREAK, EVENT_FREEZE, EVENT_JOINT_BROKEN, EVENT_SLEEP, EVENT_SPLIT, EVENT_WAKE, EVENT_YIELD, type Core } from './core.ts';
import { GRAVITY, STEP_SECONDS } from './design.ts';
import { World } from './world.ts';

export type Vec3 = readonly [number, number, number];

export interface ShiftOptions {
  /** Turns every wave to travel along +x (the "x-sea"), so a shift along x by a whole number of the waves' common period gives the same sea. */
  xSea?: boolean;
}

const field = (i: number): number => 16 + 8 * i;

/** `bytes` (whole 64-byte records) with every world position moved by `d`. A copy. */
export function shiftList(bytes: Uint8Array, d: Vec3, options: ShiftOptions = {}): Uint8Array {
  const out = bytes.slice();
  const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let o = 0; o + COMMAND_BYTES <= out.byteLength; o += COMMAND_BYTES) {
    const g = (i: number): number => v.getFloat64(o + field(i), true);
    const s = (i: number, x: number): void => v.setFloat64(o + field(i), x, true);
    switch (v.getUint32(o, true)) {
      case CMD_ADD_NODE:
        s(0, g(0) + d[0]);
        s(1, g(1) + d[1]);
        s(2, g(2) + d[2]);
        break;
      case CMD_SET_TERRAIN:
      case CMD_SET_DEFORM_GRID:
        s(0, g(0) + d[0]);
        s(1, g(1) + d[2]);
        break;
      case CMD_TERRAIN_HEIGHTS: {
        const b = v.getUint32(o + 8, true);
        for (let i = 0; i < b && i < 6; i++) s(i, g(i) + d[1]);
        break;
      }
      case CMD_SET_WATER:
        s(0, g(0) + d[1]);
        break;
      case CMD_ADD_WAVE:
        if (options.xSea) {
          s(0, 1);
          s(1, 0);
        }
        break;
      case CMD_SET_AIR:
        // Density is rho0·exp(-y/H): the same air at y + dy needs rho0·exp(dy/H).
        if (d[1] !== 0 && g(1) > 0) s(0, g(0) * Math.exp(d[1] / g(1)));
        break;
    }
  }
  return out;
}

const scratch = new DataView(new ArrayBuffer(8));

/** The next float64 after `x` toward +∞ (`up`) or −∞. */
export function nextFloat(x: number, up: boolean): number {
  if (x === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
  scratch.setFloat64(0, x);
  const bits = scratch.getBigUint64(0);
  scratch.setBigUint64(0, x > 0 === up ? bits + 1n : bits - 1n);
  return scratch.getFloat64(0);
}

/** A small deterministic generator (mulberry32) for the control seeds. */
function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `bytes` with each node coordinate moved one ulp up or down, the direction drawn from `seed`. A copy. */
export function perturbList(bytes: Uint8Array, seed: number): Uint8Array {
  const out = bytes.slice();
  const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const r = mulberry(seed * 2654435761 + 1);
  for (let o = 0; o + COMMAND_BYTES <= out.byteLength; o += COMMAND_BYTES) {
    if (v.getUint32(o, true) !== CMD_ADD_NODE) continue;
    for (let i = 0; i < 3; i++) v.setFloat64(o + field(i), nextFloat(v.getFloat64(o + field(i), true), r() < 0.5), true);
  }
  return out;
}

/** One world of a lockstep run: how its lists are made from the reference's, and the offset to take off. */
export interface Candidate {
  name: string;
  d: Vec3;
  /** List `k` (0 = setup) as this world receives it, from the reference's list `k`. */
  list: (bytes: Uint8Array, k: number) => Uint8Array;
}

/** What a candidate did against the reference, over the run. Deviations are absolute (m, rad, J). */
export interface FarResult {
  name: string;
  d: Vec3;
  steps: number;
  rejected: number;
  /** Largest |p − d − p_ref| over nodes and steps, and at the end, metres; the step it first passed 1 mm and 1 cm (−1 never). */
  posMax: number;
  posEnd: number;
  posMmStep: number;
  posCmStep: number;
  /** The worst position deviation in each window of `window` steps (the curve the failure step is read from). */
  posCurve: number[];
  /** Largest joint/slider deviation (radians or metres). */
  jointMax: number;
  /** Steps whose craft-pair count differed, and the largest |Δ min gap| among steps where both had pairs. */
  pairStepsDiff: number;
  pairs: number;
  pairsRef: number;
  gapMax: number;
  /** Largest |ΔE| over steps: kinetic + gravity, and the kinetic energy about the centre of mass (the motion inside the craft), J. */
  energyMax: number;
  internalMax: number;
  /** The reference's energy scale: largest |E − E₀| over the run, J. */
  energyScale: number;
  /** Event totals here and in the reference. */
  events: Record<string, number>;
  eventsRef: Record<string, number>;
  /** Steps whose asleep-segment count differed. */
  sleepStepsDiff: number;
  /** First step with a non-finite position, −1 never. */
  nanStep: number;
  /** At the end: deformable grid heights (m), flooded fractions, water drag caps. */
  gridMax: number;
  floodMax: number;
  dragCaps: number;
  dragCapsRef: number;
  /** At the end: segments' mass (relative), centre (m, offset off) and inertia (relative to the largest term). */
  massRel: number;
  centreMax: number;
  inertiaRel: number;
  /** The estimate's ratios at the end (when the run has the estimate on), largest |Δ|. */
  estimateMax: number;
  /** The 32-bit render buffer against the 64-bit positions: largest |r − p| (m), and the largest frame-to-frame jitter |Δr − Δp|. */
  renderMax: number;
  jitterMax: number;
  /** Mean milliseconds per step of this world. */
  msPerStep: number;
  hash: string;
}

const EVENT_NAMES: Record<number, string> = {
  [EVENT_YIELD]: 'yield',
  [EVENT_BREAK]: 'break',
  [EVENT_FREEZE]: 'freeze',
  [EVENT_WAKE]: 'wake',
  [EVENT_SLEEP]: 'sleep',
  [EVENT_SPLIT]: 'split',
  [EVENT_JOINT_BROKEN]: 'jointBroken',
};

const wrapAngle = (a: number): number => {
  const x = Math.abs(a);
  return x > Math.PI ? 2 * Math.PI - x : x;
};

interface Live {
  c: Candidate;
  world: World;
  invMass: number[];
  compartments: number;
  prev: Float64Array | null;
  prevRender: Float32Array | null;
  r: FarResult;
  ms: number;
}

function blank(c: Candidate, steps: number): FarResult {
  return {
    name: c.name,
    d: c.d,
    steps,
    rejected: 0,
    posMax: 0,
    posEnd: 0,
    posMmStep: -1,
    posCmStep: -1,
    posCurve: [],
    jointMax: 0,
    pairStepsDiff: 0,
    pairs: 0,
    pairsRef: 0,
    gapMax: 0,
    energyMax: 0,
    internalMax: 0,
    energyScale: 0,
    events: {},
    eventsRef: {},
    sleepStepsDiff: 0,
    nanStep: -1,
    gridMax: 0,
    floodMax: 0,
    dragCaps: 0,
    dragCapsRef: 0,
    massRel: 0,
    centreMax: 0,
    inertiaRel: 0,
    estimateMax: 0,
    renderMax: 0,
    jitterMax: 0,
    msPerStep: 0,
    hash: '',
  };
}

/** Reads inverse masses and compartments from a list as the core numbers them (adds in order). */
function readMasses(bytes: Uint8Array, invMass: number[]): number {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let comps = 0;
  for (let o = 0; o + COMMAND_BYTES <= bytes.byteLength; o += COMMAND_BYTES) {
    const kind = v.getUint32(o, true);
    if (kind === CMD_ADD_NODE) invMass.push(v.getFloat64(o + field(3), true));
    else if (kind === CMD_SET_INV_MASS) invMass[v.getUint32(o + 4, true)] = v.getFloat64(o + field(0), true);
    else if (kind === CMD_ADD_COMPARTMENT) comps++;
  }
  return comps;
}

/** Kinetic + gravity energy, and the kinetic energy about the centre of mass, from offset positions now and a step ago. */
function energies(p: Float64Array, prev: Float64Array, invMass: readonly number[]): [number, number] {
  let ke = 0;
  let pe = 0;
  let m = 0;
  const mv = [0, 0, 0];
  const n = Math.min(p.length / 3, invMass.length);
  for (let i = 0; i < n; i++) {
    const w = invMass[i]!;
    if (!(w > 0)) continue;
    const mass = 1 / w;
    let v2 = 0;
    for (let k = 0; k < 3; k++) {
      const vk = (p[i * 3 + k]! - prev[i * 3 + k]!) / STEP_SECONDS;
      v2 += vk * vk;
      mv[k]! += mass * vk;
    }
    ke += 0.5 * mass * v2;
    pe += mass * GRAVITY * p[i * 3 + 1]!;
    m += mass;
  }
  const com = m > 0 ? (mv[0]! ** 2 + mv[1]! ** 2 + mv[2]! ** 2) / (2 * m) : 0;
  return [ke + pe, ke - com];
}

export interface LockstepOptions {
  steps: number;
  /** Window of the position curve, steps (default 60). */
  window?: number;
  /** Read craft pairs every step (default true). */
  pairs?: boolean;
}

/**
 * Steps the reference (`lists` as given) and every candidate side by side for `steps` steps and
 * returns each candidate's deviations from the reference (the reference's own row first, compared
 * with itself, which carries its timing and its event totals).
 */
export function runLockstep(core: Core, lists: readonly Uint8Array[], candidates: readonly Candidate[], options: LockstepOptions): FarResult[] {
  const steps = options.steps;
  const window = options.window ?? 60;
  const readPairs = options.pairs ?? true;
  const ref: Candidate = { name: 'origin', d: [0, 0, 0], list: (b) => b };
  const all = [ref, ...candidates].map((c): Live => ({ c, world: new World(core), invMass: [], compartments: 0, prev: null, prevRender: null, r: blank(c, steps), ms: 0 }));
  const listAt = (k: number): Uint8Array => lists[k] ?? new Uint8Array(0);
  try {
    for (const w of all) {
      const l = w.c.list(listAt(0), 0);
      w.compartments += readMasses(l, w.invMass);
      w.r.rejected += w.world.apply(CommandBatch.fromBytes(l)).rejected;
    }
    let curveAt = 0;
    const curve = new Array<number>(all.length).fill(0);
    let e0 = NaN;
    for (let s = 0; s < steps; s++) {
      const offs: Float64Array[] = [];
      const energy: [number, number][] = [];
      const pairs: { n: number; gap: number }[] = [];
      const angles: Float64Array[] = [];
      const asleep: number[] = [];
      for (const [wi, w] of all.entries()) {
        const raw = listAt(s + 1);
        if (raw.length > 0) {
          const l = w.c.list(raw, s + 1);
          w.compartments += readMasses(l, w.invMass);
          w.r.rejected += w.world.apply(CommandBatch.fromBytes(l)).rejected;
        }
        const t = performance.now();
        w.world.step();
        w.ms += performance.now() - t;
        for (const e of w.world.events()) {
          const name = EVENT_NAMES[e.kind];
          if (name) w.r.events[name] = (w.r.events[name] ?? 0) + 1;
        }
        const p = w.world.positions();
        const d = w.c.d;
        const off = new Float64Array(p.length);
        for (let i = 0; i < p.length; i += 3) {
          off[i] = p[i]! - d[0];
          off[i + 1] = p[i + 1]! - d[1];
          off[i + 2] = p[i + 2]! - d[2];
        }
        if (w.r.nanStep < 0) for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i]!)) {
          w.r.nanStep = s;
          break;
        }
        const render = core.render(w.world.host).slice();
        let rmax = 0;
        let jit = 0;
        for (let i = 0; i < p.length; i++) {
          if (!Number.isFinite(p[i]!)) continue;
          rmax = Math.max(rmax, Math.abs(render[i]! - p[i]!));
          if (w.prevRender && w.prev) jit = Math.max(jit, Math.abs(render[i]! - w.prevRender[i]! - (off[i]! - w.prev[i]!)));
        }
        w.r.renderMax = Math.max(w.r.renderMax, rmax);
        w.r.jitterMax = Math.max(w.r.jitterMax, jit);
        energy.push(w.prev ? energies(off, w.prev, w.invMass) : [NaN, NaN]);
        w.prev = off;
        w.prevRender = render;
        offs.push(off);
        if (readPairs) {
          const cp = w.world.craftPairs();
          let g = Infinity;
          for (let i = 0; i < cp.gap.length; i++) g = Math.min(g, cp.gap[i]!);
          pairs.push({ n: cp.gap.length, gap: g });
          w.r.pairs += cp.gap.length;
        }
        angles.push(w.world.joints().angle);
        const sl = w.world.sleep().asleep;
        let a = 0;
        for (let i = 0; i < sl.length; i++) a += sl[i]!;
        asleep.push(a);
        void wi;
      }
      // Compare with the reference (index 0).
      const r0 = offs[0]!;
      if (Number.isNaN(e0) && !Number.isNaN(energy[0]![0])) e0 = energy[0]![0];
      if (!Number.isNaN(e0)) all[0]!.r.energyScale = Math.max(all[0]!.r.energyScale, Math.abs(energy[0]![0] - e0));
      for (let wi = 1; wi < all.length; wi++) {
        const w = all[wi]!;
        const o = offs[wi]!;
        let dev = 0;
        if (o.length !== r0.length) dev = Infinity;
        else for (let i = 0; i < o.length; i++) {
          const x = Math.abs(o[i]! - r0[i]!);
          if (x > dev || Number.isNaN(x)) dev = Number.isNaN(x) ? Infinity : x;
        }
        w.r.posMax = Math.max(w.r.posMax, dev);
        w.r.posEnd = dev;
        if (dev > 1e-3 && w.r.posMmStep < 0) w.r.posMmStep = s;
        if (dev > 1e-2 && w.r.posCmStep < 0) w.r.posCmStep = s;
        curve[wi] = Math.max(curve[wi]!, dev);
        const a = angles[wi]!;
        const a0 = angles[0]!;
        for (let i = 0; i < Math.min(a.length, a0.length); i++) {
          const x = wrapAngle(a[i]! - a0[i]!);
          if (x > w.r.jointMax || Number.isNaN(x)) w.r.jointMax = Number.isNaN(x) ? Infinity : x;
        }
        if (readPairs) {
          const p = pairs[wi]!;
          const p0 = pairs[0]!;
          if (p.n !== p0.n) w.r.pairStepsDiff++;
          else if (p.n > 0) w.r.gapMax = Math.max(w.r.gapMax, Math.abs(p.gap - p0.gap));
        }
        const [e, ei] = energy[wi]!;
        const [er, eir] = energy[0]!;
        if (!Number.isNaN(er)) {
          w.r.energyMax = Math.max(w.r.energyMax, Number.isFinite(e) ? Math.abs(e - er) : Infinity);
          w.r.internalMax = Math.max(w.r.internalMax, Number.isFinite(ei) ? Math.abs(ei - eir) : Infinity);
        }
        if (asleep[wi] !== asleep[0]) w.r.sleepStepsDiff++;
      }
      if (++curveAt === window || s === steps - 1) {
        for (let wi = 1; wi < all.length; wi++) {
          all[wi]!.r.posCurve.push(curve[wi]!);
          curve[wi] = 0;
        }
        curveAt = 0;
      }
    }
    // The end state.
    const ref0 = all[0]!;
    const grid0 = ref0.world.deformGrid();
    const est0 = ref0.world.estimate().ratio;
    const segs = ref0.world.segments();
    const segCount = segs.parent?.length ?? 0;
    const props0 = Array.from({ length: segCount }, (_, i) => ref0.world.segmentProps(i));
    ref0.r.dragCaps = ref0.world.waterDragCapped();
    for (const w of all) {
      w.r.msPerStep = w.ms / steps;
      w.r.hash = w.world.stateHash.toString(16);
      w.r.eventsRef = ref0.r.events;
      w.r.pairsRef = ref0.r.pairs;
      w.r.dragCapsRef = ref0.r.dragCaps;
      w.r.energyScale = ref0.r.energyScale;
      if (w === ref0) continue;
      w.r.dragCaps = w.world.waterDragCapped();
      const grid = w.world.deformGrid();
      if (grid0 && grid) {
        let g = Math.abs(grid.x0 - w.c.d[0] - grid0.x0) + Math.abs(grid.z0 - w.c.d[2] - grid0.z0);
        for (let i = 0; i < Math.min(grid.heights.length, grid0.heights.length); i++) g = Math.max(g, Math.abs(grid.heights[i]! - w.c.d[1] - grid0.heights[i]!));
        w.r.gridMax = g;
      } else if (grid0 || grid) w.r.gridMax = Infinity;
      for (let i = 0; i < Math.min(w.compartments, ref0.compartments); i++) w.r.floodMax = Math.max(w.r.floodMax, Math.abs(w.world.compartmentFlooded(i) - ref0.world.compartmentFlooded(i)));
      const est = w.world.estimate().ratio;
      for (let i = 0; i < Math.min(est.length, est0.length); i++) {
        const x = Math.abs(est[i]! - est0[i]!);
        if (Number.isFinite(est0[i]!)) w.r.estimateMax = Math.max(w.r.estimateMax, Number.isNaN(x) ? Infinity : x);
      }
      for (let i = 0; i < segCount; i++) {
        const a = w.world.segmentProps(i);
        const b = props0[i];
        if (!a || !b || !(b.mass > 0)) continue;
        w.r.massRel = Math.max(w.r.massRel, Math.abs(a.mass - b.mass) / b.mass);
        for (let k = 0; k < 3; k++) w.r.centreMax = Math.max(w.r.centreMax, Math.abs(a.centre[k]! - w.c.d[k]! - b.centre[k]!));
        const scale = Math.max(...b.inertia.map(Math.abs));
        if (scale > 0) for (let k = 0; k < 6; k++) w.r.inertiaRel = Math.max(w.r.inertiaRel, Math.abs(a.inertia[k]! - b.inertia[k]!) / scale);
      }
    }
    return all.map((w) => w.r);
  } finally {
    for (const w of all) w.world.free();
  }
}

/** A shifted candidate (the reference's lists moved by `d`). */
export function shifted(name: string, d: Vec3, options: ShiftOptions = {}): Candidate {
  return { name, d, list: (b) => shiftList(b, d, options) };
}

/** A control: the setup's nodes one ulp off (seed `seed`), the per-step lists as given (with the x-sea when asked). */
export function control(seed: number, options: ShiftOptions = {}): Candidate {
  return { name: `ulp-${seed}`, d: [0, 0, 0], list: (b, k) => (k === 0 ? perturbList(shiftList(b, [0, 0, 0], options), seed) : shiftList(b, [0, 0, 0], options)) };
}

/** The distances of the sweep (metres) and the three directions: along +x, the (x, z) diagonal and along −x. */
export const FAR_DISTANCES: readonly number[] = [1e3, 1e4, 1e5, 1e6, 1e7];
export const FAR_DIRECTIONS = ['+x', 'diag', '-x'] as const;
export type FarDirection = (typeof FAR_DIRECTIONS)[number];

/** The shift for `dist` along `dir`, whole metres; `snap` rounds each moved component to its multiple (the x-sea's common period). */
export function farShift(dist: number, dir: FarDirection, snap = 1): Vec3 {
  const r = (x: number): number => Math.max(snap, Math.round(x / snap) * snap);
  if (dir === '+x') return [r(dist), 0, 0];
  if (dir === '-x') return [-r(dist), 0, 0];
  const s = r(dist / Math.SQRT2);
  return [s, 0, s];
}
