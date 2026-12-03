/**
 * Plan 016, phase 16.0: the scenes that reproduce the two self-collision failures and the seam
 * fixture, and one runner that plays a scene and reads the host-side oracle
 * (`test/self-collision-oracle.ts`) every step. Everything here is live, destructible beams on the
 * existing core: no rigid stand-ins, no core change. Later phases reuse the same scenes with the
 * feature switched on.
 *
 * Scenes:
 * - `hopperHardLanding`: the page's hard-landing scene (the welded-leg hopper dropped on the pad
 *   or a rough spot), where legs snap and hang.
 * - `compactLegCut`: the compact-leg hopper with one leg's bracket cut to one beam shortly before
 *   a landing at 3 or 6 m/s, so the leg hangs from a single beam and its foot is driven up.
 * - `softWingCrash`: the reference plane in a slow, soft crash landing (a banked touchdown at a
 *   stated sink rate), the wing still attached after the root is damaged. Not the violent
 *   air break-up of the hard pull, where the wing comes off whole.
 * - `seamFixture`: two lattice blocks joined by six seam beams with a 3 cm overlap (acceptance L4).
 */
import { CommandBatch, SELF_FORCED } from '../src/commands.ts';
import { EVENT_BREAK, type Core } from '../src/core.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import type { Craft } from '../src/parts/assemble.ts';
import { Recorder, encodeRecording } from '../src/recording.ts';
import { loadCraft } from '../src/parts/craft-file.ts';
import { compactHopperText } from '../src/mech-scenes.ts';
import { PAD, clearance, prepareDrop, type Spot } from '../src/landing.ts';
import { compileTerrain, flatTerrain, landingField } from '../src/terrain.ts';
import { World } from '../src/world.ts';
import { SelfPenetration, type SelfPair } from './self-collision-oracle.ts';

/** A scene made ready to play: its setup, a per-step script and what the oracle needs. */
export interface Scene {
  name: string;
  craft: Craft;
  setup: CommandBatch;
  /** Commands for step `step` (0-based, applied before that step), or nothing. */
  script?: (batch: CommandBatch, step: number) => void;
  /** Beams the script cuts on purpose: they are broken from their step on, as far as the oracle is concerned. */
  cuts?: (step: number) => readonly number[];
  /** Tree-entry id of the part a reading is about (for the report); null for all parts. */
  watch?: string[] | null;
}

/** One step of a run. */
export interface StepReading {
  step: number;
  count: number;
  deepest: number;
  excess: number;
  worst: SelfPair | null;
  /** Beams broken so far (from events and cuts). */
  broken: number;
  /** Vessels that exist now. */
  vessels: number;
}

export interface Run {
  scene: string;
  steps: number;
  readings: StepReading[];
  /** Deepest overlap beyond the rest overlap, its step and its pair. */
  deepest: { depth: number; excess: number; step: number; pair: SelfPair | null };
  /** First step whose excess overlap is above `threshold` (metres), or -1. */
  start: number;
  /** First step a beam broke, or -1. */
  firstBreak: number;
  /** Distinct beams broken by the end. */
  broken: Set<number>;
  /** Final hash of the world (the recording hash). */
  hash: string;
  /** Rest overlap pairs at the baseline. */
  baselinePairs: number;
  /** Per pair of parts (`a|b`, sorted), the deepest excess, the step of it and the first step it passed the threshold. */
  byParts: Map<string, { excess: number; depth: number; step: number; start: number }>;
  /** The recording of the run (`record` true), else null. */
  recording: Uint8Array | null;
}

/** The rest overlap the oracle subtracts is read at step 0 (spawn); a start is an excess above this many metres. */
export const START_THRESHOLD = 0.005;

/**
 * Plays `scene` for `steps` steps on a fresh world and reads the oracle after every step.
 * `every` thins the readings (1 reads every step).
 */
export function runScene(core: Core, scene: Scene, steps: number, every = 1, record = false): Run {
  const world = new World(core);
  try {
    const rec = record ? new Recorder(world) : null;
    const r = rec ? rec.setup(scene.setup) : world.apply(scene.setup);
    if (r.rejected > 0) throw new Error(`${scene.name}: the core refused ${r.rejected} setup commands`);
    const oracle = new SelfPenetration(scene.craft);
    const baselinePairs = oracle.baseline(world.positions(), world.vessels().nodeVessel);
    const broken = new Set<number>();
    const readings: StepReading[] = [];
    let deepest: Run['deepest'] = { depth: 0, excess: 0, step: -1, pair: null };
    let start = -1;
    let firstBreak = -1;
    const byParts: Run['byParts'] = new Map();
    for (let s = 0; s < steps; s++) {
      const b = new CommandBatch();
      scene.script?.(b, s);
      for (const k of scene.cuts?.(s) ?? []) broken.add(k);
      if (rec) rec.step(b);
      else {
        if (b.count > 0 && world.apply(b).rejected > 0) throw new Error(`${scene.name}: a script command was refused at step ${s}`);
        world.step();
      }
      for (const e of world.events()) {
        if (e.kind === EVENT_BREAK) {
          broken.add(e.index);
          if (firstBreak < 0) firstBreak = s;
        }
      }
      if (s % every !== 0 && s !== steps - 1) continue;
      const v = world.vessels();
      const read = oracle.read(world.positions(), v.nodeVessel, broken);
      const vesselsNow = new Set<number>();
      for (const x of v.nodeVessel) if (x !== 0xffffffff) vesselsNow.add(x);
      readings.push({ step: s, count: read.count, deepest: read.deepest, excess: read.deepestExcess, worst: read.worst, broken: broken.size, vessels: vesselsNow.size });
      if (read.deepestExcess > deepest.excess) deepest = { depth: read.worst?.depth ?? 0, excess: read.deepestExcess, step: s, pair: read.worst };
      if (start < 0 && read.deepestExcess > START_THRESHOLD) start = s;
      for (const p of read.pairs) {
        if (p.excess <= 0) continue;
        const key = [p.partA, p.partB].sort().join('|');
        const e = byParts.get(key) ?? { excess: 0, depth: 0, step: -1, start: -1 };
        if (p.excess > e.excess) Object.assign(e, { excess: p.excess, depth: p.depth, step: s });
        if (e.start < 0 && p.excess > START_THRESHOLD) e.start = s;
        byParts.set(key, e);
      }
    }
    return { scene: scene.name, steps, readings, deepest, start, firstBreak, broken, hash: world.stateHash.toString(16), baselinePairs, byParts, recording: rec ? encodeRecording(rec.finish()) : null };
  } finally {
    world.free();
  }
}

/** First step on which the craft's lowest point is within 2 cm of the landing field (the touchdown), found on a throwaway world. */
export function touchStep(core: Core, setup: CommandBatch, craft: Craft, field = landingField(), max = 900): number {
  const world = new World(core);
  try {
    world.apply(setup);
    for (let s = 0; s < max; s++) {
      world.step();
      if (clearance(craft, world.positions(), field) < 0.02) return s;
    }
    throw new Error('the craft never touched down');
  } finally {
    world.free();
  }
}

// ---- the hopper -------------------------------------------------------------------------------

/** The page's hard landing: the welded-leg hopper dropped at `speed` m/s on `spot`. */
export function hopperHardLanding(hopperText: string, speed: number, spot: Spot = PAD): Scene {
  const flight = prepareDrop(hopperText, spot, speed);
  return { name: `hopper-hard-${spot.name}-${speed}`, craft: flight.loaded.craft, setup: flight.setup };
}

/**
 * The compact-leg hopper (the page's `legs` scene) with leg 0's bracket cut to one beam: of the
 * bracket's beams to the tank, all but the first are cut `lead` steps before the foot meets the
 * ground. The strut, hinge, slider and foot stay intact, so the leg hangs from one beam and is
 * driven up into the hull by the landing.
 */
export function compactLegCut(core: Core, hopperText: string, speed: number, leg = 0, lead = 3): Scene {
  const flight = prepareDrop(compactHopperText(hopperText), PAD, speed);
  const craft = flight.loaded.craft;
  const ownerOf = (n: number): string => craft.tree.find((t) => t.nodeOf.includes(n))!.id;
  const bracket = `leg${leg}Bracket`;
  const links: number[] = [];
  for (const [i, b] of craft.beams.entries()) {
    const x = ownerOf(b.a);
    const y = ownerOf(b.b);
    if ((x === bracket) !== (y === bracket)) links.push(i);
  }
  const keep = links[0]!;
  const cut = links.slice(1);
  const touch = touchStep(core, flight.setup, craft);
  const at = Math.max(0, touch - lead);
  return {
    name: `compact-leg-cut-${speed}`,
    craft,
    setup: flight.setup,
    script: (b, s) => {
      if (s === at) for (const k of cut) b.breakBeam(k);
    },
    cuts: (s) => (s === at ? cut : []),
    watch: [`leg${leg}Bracket`, `leg${leg}Strut`, `leg${leg}Foot`],
    // `keep` is the one beam left; exported for the report through the name only.
  };
}

// ---- the plane --------------------------------------------------------------------------------

export interface WingCrash {
  /** Sink rate at touchdown, m/s. */
  sink: number;
  /** Bank before the touchdown, degrees, right wing down. */
  bank: number;
  /** Forward speed along +z, m/s. */
  forward: number;
  /** Nose-up pitch, degrees. */
  pitch: number;
  /**
   * Beams of the right wing's root (the 12 fuselage-to-wing beams) cut on purpose `lead` steps
   * before touchdown, leaving this many. `null` cuts nothing: the ground does the damage.
   */
  rootKeep: number | null;
  lead: number;
}

/** Defaults of the soft crash landing. */
export const SOFT_WING: WingCrash = { sink: 3, bank: 25, forward: 0, pitch: 0, rootKeep: null, lead: 3 };

const DEG = Math.PI / 180;

/**
 * The reference plane in a slow, soft crash landing on flat rock. The plane is banked (right wing
 * down) and pitched, set just above the ground so its lowest point is `drop` metres up, and
 * launched at `sink` m/s downward and `forward` m/s along +z (the launch of `preparePlaneFlight`: one
 * force on every node, weight cancelled for one step). It has no air: at these speeds the
 * air does not matter, and the touchdown is what is judged.
 */
export function softWingCrash(planeText: string, o: Partial<WingCrash> = {}): Scene {
  const p = { ...SOFT_WING, ...o };
  const loaded = loadCraft(planeText);
  const base = loaded.craft;
  // Turn about the centre of the node masses: bank about +z (right wing is +x, so right wing down is a turn from +x towards -y), then pitch about +x.
  let mass = 0;
  const c = [0, 0, 0];
  for (const n of base.nodes) {
    mass += n.mass;
    c[0]! += n.mass * n.x;
    c[1]! += n.mass * n.y;
    c[2]! += n.mass * n.z;
  }
  for (let k = 0; k < 3; k++) c[k]! /= mass;
  const sb = Math.sin(p.bank * DEG);
  const cb = Math.cos(p.bank * DEG);
  const sp = Math.sin(p.pitch * DEG);
  const cp = Math.cos(p.pitch * DEG);
  const turned = base.nodes.map((n) => {
    const x0 = n.x - c[0]!;
    const y0 = n.y - c[1]!;
    const z0 = n.z - c[2]!;
    const x1 = x0 * cb + y0 * sb;
    const y1 = -x0 * sb + y0 * cb;
    const y2 = y1 * cp - z0 * sp;
    const z2 = y1 * sp + z0 * cp;
    return { ...n, x: x1, y: y2, z: z2 };
  });
  let low = Infinity;
  for (const n of turned) low = Math.min(low, n.y - n.radius);
  const drop = 0.4;
  const nodes = turned.map((n) => ({ ...n, y: n.y - low + drop }));
  const craft: Craft = { ...base, nodes };
  const ground = flatTerrain(9, 9, -100, -100, 25);
  const setup = new CommandBatch();
  compileTerrain(setup, ground);
  compileCraft(setup, craft, { segments: true, rigid: true, aero: false, hull: false, wheelContact: false });
  setup.setSleeping(true);
  for (const [i, n] of craft.nodes.entries()) setup.addForce(i, 0, n.mass * 9.81 - (n.mass * p.sink) / (1 / 60), (n.mass * p.forward) / (1 / 60));
  // The right wing's root: the beams between the fuselage and wingR.
  const owner = (n: number): string => craft.tree.find((t) => t.nodeOf.includes(n))!.id;
  const root: number[] = [];
  for (const [i, b] of craft.beams.entries()) {
    const x = owner(b.a);
    const y = owner(b.b);
    if ((x === 'wingR' && y === 'fuselage') || (x === 'fuselage' && y === 'wingR')) root.push(i);
  }
  // Touchdown: from `drop` above, at `sink` m/s with gravity.
  const g = 9.81;
  const tTouch = (-p.sink + Math.sqrt(p.sink * p.sink + 2 * g * drop)) / g;
  const touch = Math.max(1, Math.round(tTouch * 60));
  const at = Math.max(0, touch - p.lead);
  const cut = p.rootKeep === null ? [] : root.slice(p.rootKeep);
  return {
    name: `soft-wing-${p.sink}-bank${p.bank}${p.rootKeep === null ? '' : `-cut${root.length - p.rootKeep}`}`,
    craft,
    setup,
    script: cut.length === 0 ? undefined : (b, s) => {
      if (s === at) for (const k of cut) b.breakBeam(k);
    },
    cuts: cut.length === 0 ? undefined : (s) => (s === at ? cut : []),
    watch: ['wingR', 'fuselage'],
  };
}

// ---- the seam fixture -------------------------------------------------------------------------

/** What the seam fixture is made of (acceptance L4). */
export const SEAM = { overlap: 0.03, beams: 6, radius: 0.1 } as const;

const SEAM_SPEC = { compliance: 1e-7, damping: 0.5, yieldStrain: 0.01, breakStrain: 0.05 };

/** A fixture: its scene and the core beam index of each of the six seam beams. */
export interface SeamFixture {
  scene: Scene;
  seam: number[];
}

/**
 * Two lattice blocks (unit cubes of eight nodes, edges, face diagonals and space diagonals) joined
 * by six seam beams (four straight, two crossed) with a 3 cm overlap of their skins at spawn. The
 * upper block is pinned and the lower hangs from it under gravity, so the six seam beams carry the
 * lower block's weight. Beam `k` of the craft is beam `k` of the core.
 */
export function seamFixture(): SeamFixture {
  const r = SEAM.radius;
  const gap = 2 * r - SEAM.overlap;
  const nodes: Craft['nodes'] = [];
  const corner = (i: number): [number, number, number] => [(i & 1) - 0.5, ((i >> 1) & 1) - 0.5, ((i >> 2) & 1) - 0.5];
  for (const [block, yc] of [[0, 0.5], [1, -gap - 0.5]] as const) {
    for (let i = 0; i < 8; i++) {
      const [x, y, z] = corner(i);
      nodes.push({ x, y: y + yc, z, mass: 5, radius: r, segment: 0, surface: true });
    }
    void block;
  }
  const pairs: [number, number][] = [];
  for (const base of [0, 8]) {
    for (let i = 0; i < 8; i++) {
      for (let j = i + 1; j < 8; j++) {
        const d = (i ^ j).toString(2).replace(/0/g, '').length;
        if (d <= 3) pairs.push([base + i, base + j]);
      }
    }
  }
  const blockBeams = pairs.length;
  // Upper block's bottom face is y = 0 (corners with bit 1 clear): 0,1,4,5. Lower block's top face: 8+2, 8+3, 8+6, 8+7.
  const up = [0, 1, 4, 5];
  const low = [10, 11, 14, 15];
  for (const [i, n] of up.entries()) pairs.push([n, low[i]!]);
  pairs.push([up[0]!, low[1]!], [up[1]!, low[0]!]);
  const beams = pairs.map(([a, b]) => ({ a, b, material: 'steel' as never, area: 1e-4, zeta: 0.5, ring: false, surface: a < 8 && b < 8 ? true : a >= 8 && b >= 8 ? true : false, seam: a < 8 !== b < 8, part: 0 }));
  const craft = {
    nodes,
    beams,
    tree: [
      { id: 'blockA', nodeOf: [0, 1, 2, 3, 4, 5, 6, 7] },
      { id: 'blockB', nodeOf: [8, 9, 10, 11, 12, 13, 14, 15] },
    ],
  } as unknown as Craft;
  // Seam beams are surface capsules too (they are the joining members); the oracle treats them as belonging to both blocks.
  for (const b of beams.slice(blockBeams)) b.surface = true;
  const setup = new CommandBatch();
  for (const [i, n] of nodes.entries()) setup.addNode(n.x, n.y, n.z, i < 8 ? 0 : 1 / n.mass, n.radius);
  for (const b of beams) {
    const a = nodes[b.a]!;
    const c = nodes[b.b]!;
    setup.addBeam(b.a, b.b, { rest: Math.hypot(a.x - c.x, a.y - c.y, a.z - c.z), ...SEAM_SPEC });
  }
  setup.allCollide('nodes', nodes.map(() => true));
  setup.allCollide('beams', beams.map((b) => b.surface));
  const seam = beams.map((_, k) => k).slice(blockBeams);
  return { scene: { name: 'seam-fixture', craft, setup }, seam };
}

/** What `holdSeam` measured. */
export interface SeamHold {
  /** Mean strain ratio (units of yield) of the seam beams still alive, per measured step, averaged over the run. */
  meanRatio: number;
  /** The same for the last 100 steps. */
  settledRatio: number;
  /** Seam beams alive at the end. */
  alive: number;
  /** Deepest oracle overlap at spawn (the 3 cm) and at the end. */
  overlapStart: number;
  overlapEnd: number;
  /** Largest vertical drift of the lower block's centre from step 0 to the end, metres. */
  sag: number;
  hash: string;
  /** Largest per-step self-collision impulse, N s (0 unless run with `self`). */
  selfImpulse: number;
}

/**
 * Plays the seam fixture for `steps` steps, cutting seam beam number `cut` (0 to 5) at step 0 when
 * given. With `self`, each block is tagged as its own part and self-collision is forced on before
 * the cut (acceptance L4, plan 016 phase 16.2).
 */
export function holdSeam(core: Core, steps = 500, cut: number | null = null, self = false): SeamHold {
  const fx = seamFixture();
  const world = new World(core);
  try {
    const r = world.apply(fx.scene.setup);
    if (r.rejected > 0) throw new Error(`seam fixture: the core refused ${r.rejected} setup commands`);
    const oracle = new SelfPenetration(fx.scene.craft);
    const nv = world.vessels().nodeVessel;
    const overlapStart = oracle.read(world.positions(), nv).deepest;
    const y0 = world.positions()[3 * 8 + 1]!;
    if (self) {
      const b = new CommandBatch();
      b.setPartTags(0, 8, 0);
      b.setPartTags(8, 8, 1);
      b.setSelfCollide(SELF_FORCED);
      if (world.apply(b).rejected > 0) throw new Error('seam fixture: self-collision setup refused');
    }
    let selfImpulse = 0;
    if (cut !== null) {
      const b = new CommandBatch();
      b.breakBeam(fx.seam[cut]!);
      world.apply(b);
    }
    const sum = { all: 0, n: 0, tail: 0, tn: 0 };
    for (let s = 0; s < steps; s++) {
      world.step();
      if (self) selfImpulse = Math.max(selfImpulse, world.selfStats().impulse);
      const view = world.snapshot().beams;
      const ratio = view.ratio;
      const flags = view.flags;
      let t = 0;
      let c = 0;
      for (const k of fx.seam) {
        if ((flags[k]! & 1) === 0 || (flags[k]! & 2) !== 0) continue;
        t += ratio[k]!;
        c++;
      }
      if (c > 0) {
        sum.all += t / c;
        sum.n++;
        if (s >= steps - 100) {
          sum.tail += t / c;
          sum.tn++;
        }
      }
    }
    const flags = world.snapshot().beams.flags;
    const alive = fx.seam.filter((k) => (flags[k]! & 1) !== 0 && (flags[k]! & 2) === 0).length;
    const broken = new Set(fx.seam.filter((k) => (flags[k]! & 2) !== 0));
    const pos = world.positions();
    return {
      meanRatio: sum.n ? sum.all / sum.n : 0,
      settledRatio: sum.tn ? sum.tail / sum.tn : 0,
      alive,
      overlapStart,
      overlapEnd: oracle.read(pos, world.vessels().nodeVessel, broken).deepest,
      sag: Math.abs(pos[3 * 8 + 1]! - y0),
      hash: world.stateHash.toString(16),
      selfImpulse,
    };
  } finally {
    world.free();
  }
}

// ---- the crush (acceptance L5) ----------------------------------------------------------------

/** What `crushSeam` measured. */
export interface SeamCrush {
  /** Deepest excess of a cross-part pair over its overlap at spawn, over the run (oracle), metres. */
  excess: number;
  /** The lower block's rise from step 0 to its highest, metres. */
  rise: number;
  /** Largest per-step self-collision impulse, N s. */
  selfImpulse: number;
  /** Vessels at the end (1: the tether kept the blocks one craft). */
  vessels: number;
  hash: string;
}

/**
 * The crush (acceptance L5): the seam fixture with its mount broken, driven straight in. A soft,
 * non-colliding tether beam from the upper block's top to the lower block's bottom keeps the two
 * blocks one vessel. With `self`, each block is its own part and self-collision is forced on at
 * spawn, so the 3 cm overlap is captured (`m_0` = 3 cm plus the core's margin). Then all six seam
 * beams break at step 0 and a force of `drive` times the lower block's weight pushes each of its
 * nodes straight up into the upper block, without the blocks first separating, for `steps` steps.
 */
export function crushSeam(core: Core, steps: number, drive: number, self: boolean): SeamCrush {
  const fx = seamFixture();
  const world = new World(core);
  try {
    const r = world.apply(fx.scene.setup);
    if (r.rejected > 0) throw new Error(`crush: the core refused ${r.rejected} setup commands`);
    const tether = new CommandBatch();
    const top = 2; // upper block, top face
    const bottom = 8; // lower block, bottom face
    const p0 = world.positions();
    const len = Math.hypot(p0[3 * top]! - p0[3 * bottom]!, p0[3 * top + 1]! - p0[3 * bottom + 1]!, p0[3 * top + 2]! - p0[3 * bottom + 2]!);
    tether.addBeam(top, bottom, { rest: len, compliance: 1e-2, damping: 0.5, yieldStrain: 0.5, breakStrain: 0.9 });
    tether.setCollide('beams', fx.scene.craft.beams.length, [false]);
    if (self) {
      tether.setPartTags(0, 8, 0);
      tether.setPartTags(8, 8, 1);
      tether.setSelfCollide(SELF_FORCED);
    }
    if (world.apply(tether).rejected > 0) throw new Error('crush: tether or self-collision setup refused');
    const oracle = new SelfPenetration(fx.scene.craft);
    oracle.baseline(world.positions(), world.vessels().nodeVessel);
    const y0 = world.positions()[3 * 8 + 1]!;
    const cut = new CommandBatch();
    for (const k of fx.seam) cut.breakBeam(k);
    world.apply(cut);
    const broken = new Set(fx.seam);
    const lift = drive * 5 * 9.81; // per node: each lower node is 5 kg
    let excess = 0;
    let rise = 0;
    let selfImpulse = 0;
    for (let s = 0; s < steps; s++) {
      const push = new CommandBatch();
      for (let i = 8; i < 16; i++) push.addForce(i, 0, lift, 0);
      world.apply(push);
      world.step();
      const pos = world.positions();
      excess = Math.max(excess, oracle.read(pos, world.vessels().nodeVessel, broken).deepestExcess);
      rise = Math.max(rise, pos[3 * 8 + 1]! - y0);
      selfImpulse = Math.max(selfImpulse, world.selfStats().impulse);
    }
    const ids = new Set<number>();
    for (const v of world.vessels().nodeVessel) if (v !== 0xffffffff) ids.add(v);
    return { excess, rise, selfImpulse, vessels: ids.size, hash: world.stateHash.toString(16) };
  } finally {
    world.free();
  }
}
