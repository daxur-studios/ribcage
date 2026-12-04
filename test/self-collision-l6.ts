/**
 * Plan 016, phase 16.5: the self-collision scenes of L6, each recorded in WebAssembly. A recording
 * is committed under `test/fixtures/self-*.rcrd`; `core/tests/self_l6.rs` replays each on 1, 2 and
 * 8 threads in any task order and `test/self-collision-l6.test.ts` replays it in WebAssembly. Also
 * here: the broken leg sliding down a hull wall (`slideScene`) and the gear stroke with
 * self-collision on (`gearStroke`).
 */
import { readFileSync } from 'node:fs';
import { CommandBatch, SELF_FORCED, SELF_ON } from '../src/commands.ts';
import { EVENT_BREAK, type Core } from '../src/core.ts';
import { prepareFlight } from '../src/flight.ts';
import { legMech, compactHopperText, HOPPER_LOCK_BREAK } from '../src/mech-scenes.ts';
import { compileCollide, compilePartTags } from '../src/parts/assemble.ts';
import { loadCraft, saveCraft } from '../src/parts/craft-file.ts';
import { Recorder, encodeRecording } from '../src/recording.ts';
import { flatTerrain } from '../src/terrain.ts';
import { World } from '../src/world.ts';
import { foldSweep } from './self-collision-fold.ts';
import { compactLegCut, hopperHardLanding, runScene, seamFixture, softWingCrash, type Scene } from './self-collision-scenes.ts';

const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

/** The scene with the craft's collision surface, part tags and self-collision on, sent before step 0 (as the assembler does). */
export function withSelf(scene: Scene): Scene {
  const inner = scene.script;
  return {
    ...scene,
    name: `${scene.name}-self`,
    script: (b: CommandBatch, s: number) => {
      if (s === 0) {
        compileCollide(b, scene.craft);
        compilePartTags(b, scene.craft);
        b.setSelfCollide(SELF_ON);
      }
      inner?.(b, s);
    },
  };
}

// ---- the broken leg sliding down a hull wall ---------------------------------------------------

export const SLIDE = { rows: 13, spacing: 0.5, leg: 4, press: 0.3, steps: 300 } as const;

export interface SlideScene {
  setup: CommandBatch;
  script: (b: CommandBatch, step: number) => void;
  /** Node indices of the leg. */
  leg: number[];
  /** The wall's lowest y, and the leg's lowest node's start y. */
  wallBottom: number;
}

/**
 * A hull wall (a pinned lattice 6 m tall and 1 m wide, part 0) and a broken leg beside it (four
 * 5 kg nodes in a line, part 1): the leg's bracket is gone but for one soft beam to the wall's top,
 * which keeps it one vessel, and a redundant leg beam is cut at step 0, which activates it. Every
 * leg node is pressed into the wall at `press` times its weight, so it slides down the wall's
 * face under gravity with the wall's nodes and beams in the way. Self-collision is `SELF_ON`.
 */
export function slideScene(): SlideScene {
  const R = 0.1;
  const setup = new CommandBatch();
  const h = SLIDE.spacing;
  const wall: [number, number][] = [];
  for (let r = 0; r < SLIDE.rows; r++) for (let c = 0; c < 3; c++) wall.push([-r * h, c * h]);
  const wallIndex = (r: number, c: number): number => r * 3 + c;
  for (const [y, z] of wall) setup.addNode(0, 6 + y, z, 0, R);
  const spec = { compliance: 1e-7, damping: 0.5, yieldStrain: 0.05, breakStrain: 0.2 };
  const beams: [number, number][] = [];
  for (let r = 0; r < SLIDE.rows; r++) {
    for (let c = 0; c < 3; c++) {
      if (c + 1 < 3) beams.push([wallIndex(r, c), wallIndex(r, c + 1)]);
      if (r + 1 < SLIDE.rows) beams.push([wallIndex(r, c), wallIndex(r + 1, c)]);
      if (r + 1 < SLIDE.rows && c + 1 < 3) beams.push([wallIndex(r, c), wallIndex(r + 1, c + 1)]);
    }
  }
  const nw = wall.length;
  const gap = 0.35; // leg axis to the wall plane: 0.15 m clear between the skins
  const leg: number[] = [];
  for (let k = 0; k < SLIDE.leg; k++) leg.push(setup.addNode(gap, 5 - k * h, h, 0.2, R));
  const at = (i: number): [number, number, number] => (i < nw ? [0, 6 + wall[i]![0], wall[i]![1]] : [gap, 5 - (i - nw) * h, h]);
  const len = (a: number, b: number): number => {
    const p = at(a);
    const q = at(b);
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  };
  for (const [a, b] of beams) setup.addBeam(a, b, { rest: len(a, b), ...spec });
  const wallBeams = beams.length;
  const legBeams: [number, number][] = [];
  for (let k = 0; k + 1 < SLIDE.leg; k++) legBeams.push([leg[k]!, leg[k + 1]!]);
  legBeams.push([leg[0]!, leg[2]!]); // the redundant beam, cut to activate the leg
  for (const [a, b] of legBeams) setup.addBeam(a, b, { rest: len(a, b), ...spec });
  const cut = wallBeams + legBeams.length - 1;
  // The tether: from the leg's top to the wall's top, so the leg stays one vessel with the hull. Not a collision member.
  const tether = setup.addBeam(leg[0]!, wallIndex(0, 1), { rest: len(leg[0]!, wallIndex(0, 1)), compliance: 1, damping: 0.5, yieldStrain: 0.5, breakStrain: 0.99 });
  setup.allCollide('nodes', [...wall.map(() => true), ...leg.map(() => true)]);
  setup.allCollide('beams', [...beams.map(() => true), ...legBeams.map(() => true), false]);
  setup.setPartTags(0, nw, 0);
  setup.setPartTags(nw, SLIDE.leg, 1);
  setup.setSelfCollide(SELF_ON);
  void tether;
  const weight = 5 * 9.81; // inverse mass 0.2 is 5 kg
  const script = (b: CommandBatch, s: number): void => {
    if (s === 0) b.breakBeam(cut);
    for (const n of leg) b.addForce(n, -SLIDE.press * weight, 0, 0);
  };
  return { setup, script, leg, wallBottom: 6 - (SLIDE.rows - 1) * h };
}

// ---- the gear's stroke -------------------------------------------------------------------------

/** What `gearStroke` measured. */
export interface GearStroke {
  /** Most self pairs, most filtered candidates and the largest self impulse on any step. */
  pairs: number;
  filtered: number;
  impulse: number;
  /** Every joint's angle after each of the sampled steps. */
  angles: Float64Array[];
  /** Beams that broke. */
  broken: number;
  hash: string;
  recording?: Uint8Array;
}

/** Steps and presses of the gear stroke: retract at 60, deploy at 300, 600 steps in the air. */
export const GEAR = { steps: 600, retract: 60, deploy: 300, sample: 20 } as const;

/**
 * The hopper on its four compact legs in the air (14 s of free fall never reaches the ground),
 * the legs retracted and deployed once, with self-collision `SELF_ON` or off. The struts swing
 * through their whole stroke, up along the hull and back; a hinge's socket is never a contact.
 */
export function gearStroke(core: Core, self: boolean, record = false): GearStroke {
  const text = compactHopperText(HOPPER);
  const high = saveCraft({ ...loadCraft(text).file, place: { x: 0, y: 2000, z: 0, yaw: 0, pitch: 0 } });
  const flight = prepareFlight(high, flatTerrain(9, 9, -100, -100, 25), { rigid: true, segments: true });
  const craft = flight.loaded.craft;
  const world = new World(core);
  try {
    const rec = record ? new Recorder(world) : null;
    const setup = flight.setup;
    setup.setSleeping(false);
    if (self) {
      compileCollide(setup, craft);
      compilePartTags(setup, craft);
      setup.setSelfCollide(SELF_ON);
    }
    if ((rec ? rec.setup(setup) : world.apply(setup)).rejected > 0) throw new Error('gear: setup refused');
    const { mech, script } = legMech(craft, HOPPER_LOCK_BREAK);
    let pairs = 0;
    let filtered = 0;
    let impulse = 0;
    let broken = 0;
    const angles: Float64Array[] = [];
    for (let s = 0; s < GEAR.steps; s++) {
      const b = new CommandBatch();
      script(b, s);
      if (s === GEAR.retract) mech.press(b, 'retract', s);
      if (s === GEAR.deploy) mech.press(b, 'deploy', s);
      if (rec) rec.step(b);
      else {
        world.apply(b);
        world.step();
      }
      const st = world.selfStats();
      pairs = Math.max(pairs, st.pairs);
      filtered = Math.max(filtered, st.filtered);
      impulse = Math.max(impulse, st.impulse);
      for (const e of world.events()) if (e.kind === EVENT_BREAK) broken++;
      if (s % GEAR.sample === 0) angles.push(Float64Array.from(world.joints().angle));
    }
    return { pairs, filtered, impulse, angles, broken, hash: world.stateHash.toString(16), recording: rec ? encodeRecording(rec.finish()) : undefined };
  } finally {
    world.free();
  }
}

// ---- the L6 recordings -------------------------------------------------------------------------

/** One recorded scene: its fixture file, a way to make it again and its length. */
export interface L6Scene {
  file: string;
  note: string;
  make: (core: Core) => Uint8Array;
}

function sceneRecording(core: Core, scene: Scene, steps: number): Uint8Array {
  return runScene(core, scene, steps, steps, true).recording!;
}

function slideRecording(core: Core): Uint8Array {
  const sc = slideScene();
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    if (rec.setup(sc.setup).rejected > 0) throw new Error('slide: setup refused');
    for (let s = 0; s < SLIDE.steps; s++) {
      const b = new CommandBatch();
      sc.script(b, s);
      rec.step(b);
    }
    return encodeRecording(rec.finish());
  } finally {
    world.free();
  }
}

function seamRecording(core: Core, crush: boolean): Uint8Array {
  const fx = seamFixture();
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    if (rec.setup(fx.scene.setup).rejected > 0) throw new Error('seam: setup refused');
    const first = new CommandBatch();
    first.setPartTags(0, 8, 0);
    first.setPartTags(8, 8, 1);
    first.setSelfCollide(SELF_FORCED);
    if (crush) {
      const p0 = world.positions();
      const len = Math.hypot(p0[6]! - p0[24]!, p0[7]! - p0[25]!, p0[8]! - p0[26]!);
      first.addBeam(2, 8, { rest: len, compliance: 1e-2, damping: 0.5, yieldStrain: 0.5, breakStrain: 0.9 });
      first.setCollide('beams', fx.scene.craft.beams.length, [false]);
      for (const k of fx.seam) first.breakBeam(k);
    } else first.breakBeam(fx.seam[0]!);
    const steps = crush ? 300 : 300;
    for (let s = 0; s < steps; s++) {
      const b = s === 0 ? first : new CommandBatch();
      if (crush) for (let i = 8; i < 16; i++) b.addForce(i, 0, 5 * 5 * 9.81, 0);
      rec.step(b);
    }
    return encodeRecording(rec.finish());
  } finally {
    world.free();
  }
}

/** The L6 scenes: leg, wing, hard landing, seam, crush, fold, gear stroke and the slide. */
export const L6_SCENES: L6Scene[] = [
  { file: 'self-leg.rcrd', note: 'compact leg cut to one beam, 6 m/s', make: (c) => sceneRecording(c, withSelf(compactLegCut(c, HOPPER, 6)), 450) },
  { file: 'self-wing.rcrd', note: 'soft crash, wing root cut to two beams, sink 6', make: (c) => sceneRecording(c, withSelf(softWingCrash(PLANE, { sink: 6, bank: 20, forward: 20, rootKeep: 2 })), 300) },
  { file: 'self-hopper.rcrd', note: 'welded-leg hopper hard landing, 6 m/s', make: (c) => sceneRecording(c, withSelf(hopperHardLanding(HOPPER, 6)), 450) },
  { file: 'self-seam.rcrd', note: 'seam fixture, seam beam 0 cut, forced', make: (c) => seamRecording(c, false) },
  { file: 'self-crush.rcrd', note: 'seam fixture, mount broken, driven in at 5x weight, forced', make: (c) => seamRecording(c, true) },
  { file: 'self-fold.rcrd', note: 'wing fold into a longeron at 10x, forced', make: (c) => foldSweep(c, 10, { record: true }).recording! },
  { file: 'self-gear.rcrd', note: 'compact legs retract and deploy, self-collision on', make: (c) => gearStroke(c, true, true).recording! },
  { file: 'self-slide.rcrd', note: 'broken leg pressed against and sliding down a hull wall', make: (c) => slideRecording(c) },
];

