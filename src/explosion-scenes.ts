/**
 * Purpose: the scenes of the Explosions page (plan 022, phase 22.6) and what the page measures in them: free
 * probes that check the blast law from 1 kg to 1 kt as its front passes them, a blast near the clad towers or
 * the bare frames of phase 22.2c, and a crater a small box settles into, saved and loaded. A scene builds its
 * world in one batch and adds its commands by step, so the page and Node run the same bytes and end on one
 * hash. It also carries a copy of the core's law (`core/src/blast.rs`) and the published curve it was fitted to.
 * Value: what a person watches on the page is what the tests measure.
 */

import { BLAST_HEIGHT, buildBareBlastTowers, buildBlastTowers, type BlastLayout, type BlastTower } from './blast-scenes.ts';
import { CommandBatch, DEFORM_GRID_CELL, DEFORM_GRID_N } from './commands.ts';
import { EVENT_BREAK, EVENT_TANK_RUPTURED, type Core, type CoreEvent } from './core.ts';
import { tankYield } from './propellants.ts';
import { ACTION_START_STEP, compileStruct, MEMBER, STANDARD_TOWER, type Point3, type Struct3 } from './scenes3d.ts';
import { CRATER_PRESETS, setCraterRow } from './surface.ts';
import { buildPlaneCrash, buildRocketCrash, CRASH_SPACING, CRASH_SPEEDS, PLANE_FUEL, PLANE_SINK, TANK_FUEL } from './tank-scenes.ts';
import { flatTerrain, type Terrain } from './terrain.ts';
import { World } from './world.ts';

const DT = 1 / 60;

// ---------------------------------------------------------------------------------------------
// The law, as the core has it (core/src/blast.rs), with the library's maths: fine for a check.

/** Below this scaled distance, m/kg^(1/3), the impulse is held; beyond `Z_MAX` there is none. */
export const Z_FLOOR = 0.96;
export const Z_MAX = 40;
/** The frozen fit of phase 22.0: `ln i_s = Σ COEF[j] (ln Z)^j`, Pa·s/kg^(1/3). */
const COEF = [
  5.4640477095507007, -0.25394766576291106, -1.8162639743583375, 2.2107579683770848, -1.3708208935799315, 0.45368486101224076,
  -0.076596704910444319, 0.0051882148733644164,
] as const;
const Z_ARRIVAL_FLOOR = 0.06;
const TA_PIECES = [
  [0.06, 1.5, -0.7604, 1.8058, 0.1257, -0.0437, -0.031, -0.00669],
  [1.5, 40.0, -0.7137, 1.5732, 0.5561, -0.4213, 0.1054, -0.00929],
] as const;
const TD_PIECES = [
  [0.2, 1.02, 0.5426, 3.2299, -1.5931, -5.9667, -4.0815, -0.9149],
  [1.02, 2.8, 0.544, 2.7082, -9.7354, 14.3425, -9.7791, 2.8535],
  [2.8, 40.0, -2.4608, 7.1639, -5.6215, 2.2711, -0.44994, 0.03486],
] as const;

/** The scaled impulse `i_s(Z)`, Pa·s/kg^(1/3), as the core gives it. */
export function scaledImpulse(z: number): number {
  if (!(z <= Z_MAX)) return 0;
  const l = Math.log(Math.max(z, Z_FLOOR));
  let p = 0;
  for (let j = COEF.length - 1; j >= 0; j--) p = p * l + COEF[j]!;
  return Math.exp(p);
}

/** The impulse per square metre, Pa·s, `r` metres from `yieldKg` kg of TNT. */
export function impulsePerArea(r: number, yieldKg: number): number {
  const w3 = Math.cbrt(yieldKg);
  return w3 * scaledImpulse(r / w3);
}

function piece(p: readonly number[], z: number): number {
  const l = Math.log(z);
  return Math.exp(p[2]! + l * (p[3]! + l * (p[4]! + l * (p[5]! + l * (p[6]! + l * p[7]!)))));
}

/** When the front reaches scaled distance `z`, ms/kg^(1/3). */
export function scaledArrival(z: number): number {
  const zz = z > Z_MAX ? Z_MAX : z;
  if (!(zz >= Z_ARRIVAL_FLOOR)) return zz > 0 ? piece(TA_PIECES[0], Z_ARRIVAL_FLOOR) * (zz / Z_ARRIVAL_FLOOR) : 0;
  return piece(zz < TA_PIECES[1][0] ? TA_PIECES[0] : TA_PIECES[1], zz);
}

/** How long the front pushes at scaled distance `z`, ms/kg^(1/3). */
export function scaledDuration(z: number): number {
  const zz = !(z >= Z_FLOOR) ? Z_FLOOR : z > Z_MAX ? Z_MAX : z;
  return piece(zz < TD_PIECES[1][0] ? TD_PIECES[0] : zz < TD_PIECES[2][0] ? TD_PIECES[1] : TD_PIECES[2], zz);
}

/** Seconds after the blast its front reaches `r` metres. */
export function arrivalTime(r: number, yieldKg: number): number {
  const w3 = Math.cbrt(yieldKg);
  return 0.001 * w3 * scaledArrival(r / w3);
}

/** Seconds the front pushes at `r` metres. */
export function positiveDuration(r: number, yieldKg: number): number {
  const w3 = Math.cbrt(yieldKg);
  return 0.001 * w3 * scaledDuration(r / w3);
}

/**
 * The published curve the law was fitted to: Kingery-Bulmash positive-phase scaled impulse for a hemispherical
 * surface burst, in Swisdak's (1994) metric pieces, `ln i_s = A + B L + C L² + D L³ + E L⁴`, `L = ln Z`,
 * Pa·s/kg^(1/3), for `Z` from 0.2 to 158.3 (NaN outside).
 */
export function publishedImpulse(z: number): number {
  const P = [
    [0.2, 0.96, 5.522, 1.117, 0.6, -0.292, -0.087],
    [0.96, 2.38, 5.465, -0.308, -1.464, 1.362, -0.432],
    [2.38, 33.7, 5.2749, -0.4677, -0.2499, 0.0588, -0.00554],
    [33.7, 158.3, 5.9825, -1.062, 0, 0, 0],
  ] as const;
  const p = P.find((row) => z >= row[0] && z < row[1]);
  if (!p) return NaN;
  const l = Math.log(z);
  return Math.exp(p[2] + l * (p[3] + l * (p[4] + l * (p[5] + l * p[6]))));
}

/** The crater radius the sand preset digs for `yieldKg`, metres (`radiusK · W^0.3`), before the patch clips it. */
export function craterRadius(yieldKg: number): number {
  return CRATER_PRESETS.sand.radiusK * Math.pow(yieldKg, 0.3);
}

// ---------------------------------------------------------------------------------------------
// The scenes.

/** A 1 kt nuclear blast taken as half its yield in TNT: no heat and no radiation. */
export const KILOTON_KG = 5e5;
export const MIN_YIELD_KG = 1;
export const EXPLOSION_SCENE_IDS = ['law', 'tower', 'bare', 'crater', 'rocket', 'plane'] as const;
export type ExplosionSceneId = (typeof EXPLOSION_SCENE_IDS)[number];
/** The crash scenes' yields are set by their fuel, not the slider: each tank's whole fuel's. */
export const ROCKET_TANK_YIELD = tankYield(TANK_FUEL, 'kerolox');
export const PLANE_TANK_YIELD = tankYield(PLANE_FUEL, 'jet');
export const DEFAULT_YIELD: Readonly<Record<ExplosionSceneId, number>> = {
  law: KILOTON_KG,
  tower: 400,
  bare: 400,
  crater: 2000,
  rocket: ROCKET_TANK_YIELD,
  plane: PLANE_TANK_YIELD,
};
/** True for the scenes whose blasts come from fuel tanks rupturing. */
export const isCrashScene = (id: ExplosionSceneId): boolean => id === 'rocket' || id === 'plane';
/** The crash scenes run 4 s: the tanks hit in the first steps, and their pieces fly and land. */
export const CRASH_STEPS = 240;

/** The law probes' scaled distances, m/kg^(1/3): from just past the floor to well out. */
export const LAW_Z = [1, 1.5, 2, 3, 5, 8, 13, 20, 30] as const;
/** At once: the probes fall from the first step, and a 1 kg blast's would be a third farther out by half a second. */
export const LAW_BLAST_STEP = 0;
/** A probe is 1 kg with a 5 cm radius, the smallest footprint the core gives a node. */
export const PROBE_RADIUS = 0.05;
export const PROBE_MASS = 1;
export const PROBE_AREA = Math.PI * PROBE_RADIUS * PROBE_RADIUS;
/** The law's front reaches this scaled distance, inside `Z_MAX`. */
const Z_REACH = 39;

/** The tower scenes run as the tower test does: 480 steps, the blast 1 m up at step 120. */
export const TOWER_STEPS = 480;
const TOWER_MIN_REACH = 200;
const TOWER_MAX_REACH = 1000;

/** Flat sand, 65 × 65 heights 0.5 m apart from (-16, -16), the deform grid at that corner. */
export const SAND_X0 = -16;
export const CRATER_BOX_STEP = 30;
export const CRATER_SAVE_STEP = 240;
export const CRATER_CHECK_STEPS = 60;

export interface ExplosionScene {
  id: ExplosionSceneId;
  yieldKg: number;
  /** The step the scene ends on, where the page shows its hash. */
  steps: number;
  /** The step whose commands set the blast off. */
  blastStep: number;
  centre: readonly [number, number, number];
  /** How far the front reaches, metres. */
  reach: number;
  /** The ground to draw, or null for none (the law's probes float). */
  terrain: Terrain | null;
  /** True when the ground is the deform grid (the crater). */
  crater: boolean;
  towers: BlastLayout | null;
  /** The law's probes, one node each, in `LAW_Z` order. */
  probes: number[];
  /** The crater's box, its eight corner nodes once added. */
  box: number[];
  /** The crash scenes' tanks, in tank order: the speed each hit the ground at, m/s, and the blast its whole fuel makes. */
  tanks: { speed: number; fullYield: number }[];
  /** Batches applied after the first, in order (the plane's flight needs its own). */
  more: CommandBatch[];
  /** Appends the commands for `step` (counted from 0) to `batch`. */
  script(step: number, batch: CommandBatch): void;
}

/** Yields from 1 kg to 1 kt, held to two significant figures so a link names the same scene. */
export function roundYield(kg: number): number {
  const k = Math.min(KILOTON_KG, Math.max(MIN_YIELD_KG, kg));
  const p = Math.pow(10, Math.floor(Math.log10(k)) - 1);
  return Math.min(KILOTON_KG, Math.max(MIN_YIELD_KG, Math.round(k / p) * p));
}

/**
 * Builds scene `id` at `yieldKg` into `batch` (an empty world's). With `calm` the scene's blast is left out: the
 * law's twin world, against which a probe's push is measured. The crash scenes take no yield (their fuel sets
 * it) and the plane's needs the plane's craft file, `planeText`.
 */
export function buildExplosionScene(batch: CommandBatch, id: ExplosionSceneId, yieldKg = DEFAULT_YIELD[id], calm = false, planeText?: string): ExplosionScene {
  if (id === 'rocket') return rocketScene(batch);
  if (id === 'plane') {
    if (planeText === undefined) throw new Error('the plane crash needs the plane craft file');
    return planeScene(planeText);
  }
  const w = roundYield(yieldKg);
  const w3 = Math.cbrt(w);
  if (id === 'law') return lawScene(batch, w, w3, calm);
  if (id === 'crater') return craterScene(batch, w, calm);
  const towers = id === 'tower' ? buildBlastTowers(batch) : buildBareBlastTowers(batch);
  const reach = Math.min(TOWER_MAX_REACH, Math.max(TOWER_MIN_REACH, Z_REACH * w3));
  const centre = [0, BLAST_HEIGHT, 0] as const;
  return {
    id,
    yieldKg: w,
    steps: TOWER_STEPS,
    blastStep: ACTION_START_STEP,
    centre,
    reach,
    // Drawn larger than the core's two-point grid, which runs on flat past its edges.
    terrain: flatTerrain(41, 41, -200, -200, 10),
    crater: false,
    towers,
    probes: [],
    box: [],
    tanks: [],
    more: [],
    script(step, b) {
      if (step === ACTION_START_STEP && !calm) b.blast(centre[0], centre[1], centre[2], w, reach);
    },
  };
}

function lawScene(batch: CommandBatch, w: number, w3: number, calm: boolean): ExplosionScene {
  const probes = LAW_Z.map((z, i) => {
    batch.addNode(z * w3, 0, 0, 1 / PROBE_MASS, PROBE_RADIUS);
    return i;
  });
  // The last probe's whole push, the time it falls under gravity first (a little farther), and half a second.
  const far = LAW_Z[LAW_Z.length - 1]! * w3 * 1.01;
  const push = arrivalTime(far, w) + positiveDuration(far, w);
  const centre = [0, 0, 0] as const;
  const reach = Z_REACH * w3;
  return {
    id: 'law',
    yieldKg: w,
    steps: LAW_BLAST_STEP + Math.ceil(push / DT) + 30,
    blastStep: LAW_BLAST_STEP,
    centre,
    reach,
    terrain: null,
    crater: false,
    towers: null,
    probes,
    box: [],
    tanks: [],
    more: [],
    script(step, b) {
      if (step === LAW_BLAST_STEP && !calm) b.blast(centre[0], centre[1], centre[2], w, reach);
    },
  };
}

/** The crater's box: its side and the x of its middle, from the crater's radius. */
export function craterBox(yieldKg: number): { side: number; x: number } {
  const r = Math.min(craterRadius(yieldKg), 14);
  const side = Math.min(3, Math.max(0.5, 0.5 * r));
  return { side, x: 0.45 * r };
}

function craterScene(batch: CommandBatch, w: number, calm: boolean): ExplosionScene {
  batch.setTerrain(65, 65, SAND_X0, SAND_X0, 0.5, 0.8);
  batch.setSurface(1, 5.0e6, 2.0e4, 0.55, 150e3, 0.5);
  batch.allSurfaceCells(new Array<number>(64 * 64).fill(1));
  batch.setDeformGrid(SAND_X0, SAND_X0);
  setCraterRow(batch, 1, CRATER_PRESETS.sand);
  const centre = [0, 0, 0] as const;
  // Only as far as the bowl's rim and a little past: the front is long gone when the box is put down.
  const reach = Math.max(1, 2 * craterRadius(w));
  const { side, x } = craterBox(w);
  const scene: ExplosionScene = {
    id: 'crater',
    yieldKg: w,
    steps: CRATER_SAVE_STEP + CRATER_CHECK_STEPS,
    blastStep: 0,
    centre,
    reach,
    terrain: flatTerrain(65, 65, SAND_X0, SAND_X0, 0.5),
    crater: true,
    towers: null,
    probes: [],
    box: [],
    tanks: [],
    more: [],
    script(step, b) {
      if (step === 0 && !calm) b.blast(centre[0], centre[1], centre[2], w, reach);
      if (step === CRATER_BOX_STEP) {
        compileStruct(b, boxStruct(x, 0.05 + MEMBER.radius, side), MEMBER);
        scene.box = [0, 1, 2, 3, 4, 5, 6, 7];
      }
    },
  };
  return scene;
}

/**
 * "Rocket crash" (`buildRocketCrash`): six full kerolox tanks, 100 m apart, thrown at the ground at 5 to
 * 40 m/s in the first step. The slow one holds, the 20 m/s one bursts, the 40 m/s one blasts with all its fuel.
 */
function rocketScene(batch: CommandBatch): ExplosionScene {
  const layout = buildRocketCrash(batch);
  const last = CRASH_SPACING * (CRASH_SPEEDS.length - 1);
  return {
    id: 'rocket',
    yieldKg: ROCKET_TANK_YIELD,
    steps: CRASH_STEPS,
    blastStep: 0,
    centre: [last, 0, 0],
    reach: 0,
    terrain: layout.terrain,
    crater: false,
    towers: null,
    probes: [],
    box: [],
    tanks: layout.tanks.map((t) => ({ speed: t.speed, fullYield: ROCKET_TANK_YIELD })),
    more: [],
    script() {},
  };
}

/** "Plane crash" (`buildPlaneCrash`): the plane at cruise speed pushed down at 45 m/s, 12 m up; it hits engine first. */
function planeScene(planeText: string): ExplosionScene {
  const { batches, crash } = buildPlaneCrash(planeText);
  return {
    id: 'plane',
    yieldKg: PLANE_TANK_YIELD,
    steps: CRASH_STEPS,
    blastStep: 0,
    centre: [0, 0, 0],
    reach: 0,
    terrain: crash.terrain,
    crater: false,
    towers: null,
    probes: [],
    box: [],
    tanks: [{ speed: PLANE_SINK, fullYield: PLANE_TANK_YIELD }],
    more: batches,
    script() {},
  };
}

/** A cube of side `s`, its bottom face at `y`, centred on (x, z = 0), every corner joined to every other. */
function boxStruct(x: number, y: number, s: number): Struct3 {
  const nodes: Point3[] = [];
  for (let k = 0; k < 8; k++) nodes.push({ x: x + (k & 1 ? s / 2 : -s / 2), y: y + (k & 2 ? s : 0), z: k & 4 ? s / 2 : -s / 2 });
  const beams: { a: number; b: number }[] = [];
  for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) beams.push({ a, b });
  return { nodes, beams };
}

// ---------------------------------------------------------------------------------------------
// What the page measures.

export interface ProbeReading {
  z: number;
  /** Where the front met it, metres from the centre (it has fallen a little by then). */
  r: number;
  /** Steps after the blast the probe first moved, and whether the law's arrival falls in that step. */
  hitStep: number;
  frontOk: boolean;
  /** The push it took, N·s, measured against the calm twin; the law's and the published curve's for its `r`. */
  took: number;
  law: number;
  published: number;
  /** True once the whole positive phase has passed it. */
  done: boolean;
}

/**
 * The law check: a calm twin of the law scene runs beside it without the blast. A probe's first step away
 * from its twin is the step the front met it; its speed change against the twin, times its mass, is the push
 * it took, which the law and the published curve give for the distance where the front met it.
 */
export class LawMeter {
  readonly readings: ProbeReading[];
  readonly #calm: World;
  readonly #scene: ExplosionScene;
  readonly #calmScene: ExplosionScene;
  readonly #last: Float64Array;
  #before: Float64Array;
  #step = 0;

  constructor(core: Core, scene: ExplosionScene) {
    this.#scene = scene;
    this.#calm = new World(core);
    const b = new CommandBatch();
    this.#calmScene = buildExplosionScene(b, 'law', scene.yieldKg, true);
    this.#calm.apply(b);
    this.#before = this.#calm.positions().slice();
    this.#last = new Float64Array(3 * scene.probes.length);
    this.readings = LAW_Z.map((z) => ({ z, r: 0, hitStep: -1, frontOk: false, took: 0, law: 0, published: 0, done: false }));
  }

  /** Call after each step of the scene's world (its commands for the step applied first). */
  after(world: World): void {
    const s = this.#scene;
    const c = new CommandBatch();
    this.#calmScene.script(this.#step, c);
    this.#calm.apply(c);
    this.#calm.step();
    const p = world.positions().slice();
    const q = this.#calm.positions();
    const k = this.#step - s.blastStep;
    const w = s.yieldKg;
    s.probes.forEach((n, i) => {
      const read = this.readings[i]!;
      const d = [p[3 * n]! - q[3 * n]!, p[3 * n + 1]! - q[3 * n + 1]!, p[3 * n + 2]! - q[3 * n + 2]!];
      if (read.hitStep < 0 && (d[0] !== 0 || d[1] !== 0 || d[2] !== 0)) {
        const b = this.#before;
        read.r = Math.hypot(b[3 * n]! - s.centre[0], b[3 * n + 1]! - s.centre[1], b[3 * n + 2]! - s.centre[2]);
        read.hitStep = k;
        const arrive = arrivalTime(read.r, w);
        read.frontOk = arrive < (k + 1) * DT && arrive >= k * DT - 1e-12;
        read.law = impulsePerArea(read.r, w) * PROBE_AREA;
        read.published = Math.cbrt(w) * publishedImpulse(read.r / Math.cbrt(w)) * PROBE_AREA;
      }
      if (read.hitStep >= 0 && !read.done) {
        const dv = Math.hypot(d[0]! - this.#last[3 * i]!, d[1]! - this.#last[3 * i + 1]!, d[2]! - this.#last[3 * i + 2]!) / DT;
        read.took = PROBE_MASS * dv;
        // Frozen the step after the positive phase has wholly passed: nothing but gravity, the same in both, since.
        if (k * DT > arrivalTime(read.r, w) + positiveDuration(read.r, w)) read.done = true;
      }
      this.#last[3 * i] = d[0]!;
      this.#last[3 * i + 1] = d[1]!;
      this.#last[3 * i + 2] = d[2]!;
    });
    this.#before = q.slice();
    this.#step++;
  }

  get done(): boolean {
    return this.readings.every((r) => r.done);
  }

  /** The largest misses, as fractions, of the finished probes: against the law and against the published curve. */
  worst(): { law: number; published: number; frontOk: boolean } {
    let law = 0;
    let published = 0;
    let frontOk = true;
    for (const r of this.readings) {
      if (!r.done) continue;
      law = Math.max(law, Math.abs(r.took / r.law - 1));
      published = Math.max(published, Math.abs(r.took / r.published - 1));
      frontOk &&= r.frontOk;
    }
    return { law, published, frontOk };
  }

  free(): void {
    this.#calm.free();
  }
}

export interface TowerReading {
  /** Frame members broken. */
  frameBroken: number;
  /** Wall panels, and those with all four ties gone. */
  walls: number;
  wallsOff: number;
  /** The largest the roof moved sideways, and the most it dropped, metres. */
  sway: number;
  drop: number;
}

/** The tower test's count (test/blast-scenes.test.ts): breaks per tower, walls off, the roof's sway and drop. */
export class TowerWatch {
  readonly near: TowerReading;
  readonly far: TowerReading;
  readonly #towers: BlastTower[];
  readonly #tiesLeft: number[][];
  readonly #y0: number[];

  constructor(layout: BlastLayout, positions: Float64Array) {
    this.#towers = [layout.near, layout.far];
    const walls = (t: BlastTower): number => (t.beam0 + t.beamCount - t.tie0) >> 2;
    this.#tiesLeft = this.#towers.map((t) => new Array<number>(walls(t)).fill(4));
    this.#y0 = this.#towers.map((t) => this.#roof(t, positions, 1));
    [this.near, this.far] = this.#towers.map((t) => ({ frameBroken: 0, walls: walls(t), wallsOff: 0, sway: 0, drop: 0 })) as [TowerReading, TowerReading];
  }

  #roof(t: BlastTower, p: Float64Array, axis: number): number {
    let s = 0;
    for (let c = 0; c < 4; c++) s += p[3 * t.node(STANDARD_TOWER.storeys, c) + axis]!;
    return s / 4;
  }

  /** Call after each step with its events and positions. */
  after(events: readonly CoreEvent[], positions: Float64Array): void {
    const reads = [this.near, this.far];
    for (const e of events) {
      if (e.kind !== EVENT_BREAK) continue;
      this.#towers.forEach((t, k) => {
        if (e.index < t.beam0 || e.index >= t.beam0 + t.beamCount) return;
        if (e.index < t.tie0) {
          reads[k]!.frameBroken++;
          return;
        }
        const panel = (e.index - t.tie0) >> 2;
        if (--this.#tiesLeft[k]![panel]! === 0) reads[k]!.wallsOff++;
      });
    }
    this.#towers.forEach((t, k) => {
      const r = reads[k]!;
      r.sway = Math.max(r.sway, Math.abs(this.#roof(t, positions, 0) - t.x));
      r.drop = Math.max(r.drop, this.#y0[k]! - this.#roof(t, positions, 1));
    });
  }
}

export interface CraterReading {
  /** The bowl as dug, metres: depth at the centre and radius along +x (the patch clips it at 16 m). */
  depth: number;
  radius: number;
  /** The law's, before the clip. */
  lawDepth: number;
  lawRadius: number;
  /** How far below the old ground the box's lowest corner rests, metres (NaN before it is down). */
  boxBelow: number;
  /** The save and load check: null until it has run. */
  loadedSame: boolean | null;
  ranSame: boolean | null;
  saveBytes: number;
}

/**
 * The crater check: reads the bowl from the deform grid and where the box rests, then at `CRATER_SAVE_STEP`
 * saves the world, loads the save into a fresh world (the same hash and ground, at once) and runs it beside
 * the page's for `CRATER_CHECK_STEPS` (the same hash and ground at the end).
 */
export class CraterCheck {
  readonly reading: CraterReading;
  readonly #core: Core;
  readonly #scene: ExplosionScene;
  #twin: World | null = null;

  constructor(core: Core, scene: ExplosionScene) {
    this.#core = core;
    this.#scene = scene;
    const r = craterRadius(scene.yieldKg);
    this.reading = { depth: 0, radius: 0, lawDepth: r * CRATER_PRESETS.sand.depthRatio, lawRadius: r, boxBelow: NaN, loadedSame: null, ranSame: null, saveBytes: 0 };
  }

  /** Call after each step. */
  after(world: World): void {
    const at = Number(world.stepCount);
    const g = world.deformGrid();
    const r = this.reading;
    if (g) {
      const mid = DEFORM_GRID_N / 2;
      const row = mid * DEFORM_GRID_N;
      r.depth = -g.heights[row + mid]!;
      let i = mid;
      while (i < DEFORM_GRID_N && g.heights[row + i]! < -0.002) i++;
      r.radius = (i - mid) * DEFORM_GRID_CELL;
    }
    if (this.#scene.box.length) {
      const p = world.positions();
      let low = Infinity;
      for (const n of this.#scene.box) low = Math.min(low, p[3 * n + 1]! - MEMBER.radius);
      r.boxBelow = -low;
    }
    if (at === CRATER_SAVE_STEP) {
      const bytes = world.save();
      r.saveBytes = bytes.length;
      this.#twin = new World(this.#core);
      this.#twin.load(bytes);
      r.loadedSame = this.#twin.stateHash === world.stateHash && sameGround(this.#twin, world);
    } else if (this.#twin) {
      this.#twin.step();
      if (at === CRATER_SAVE_STEP + CRATER_CHECK_STEPS) {
        r.ranSame = this.#twin.stateHash === world.stateHash && sameGround(this.#twin, world);
        this.free();
      }
    }
  }

  free(): void {
    this.#twin?.free();
    this.#twin = null;
  }
}

function sameGround(a: World, b: World): boolean {
  const ga = a.deformGrid();
  const gb = b.deformGrid();
  if (!ga || !gb) return ga === gb;
  if (ga.heights.length !== gb.heights.length) return false;
  for (let i = 0; i < ga.heights.length; i++) if (ga.heights[i] !== gb.heights[i]) return false;
  return true;
}

/** One tank's rupture: the step it went, and the blast it made in kg of TNT (0 for a burst). */
export interface Rupture {
  tank: number;
  step: number;
  yieldKg: number;
}

/** The crash scenes' watch: which tanks ruptured, when, and with what blast. */
export class CrashWatch {
  readonly ruptures: Rupture[] = [];

  after(events: readonly CoreEvent[]): void {
    for (const e of events) if (e.kind === EVENT_TANK_RUPTURED) this.ruptures.push({ tank: e.index, step: Number(e.step), yieldKg: e.value });
  }

  of(tank: number): Rupture | undefined {
    return this.ruptures.find((r) => r.tank === tank);
  }
}
