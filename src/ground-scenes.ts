/**
 * Purpose: the headless scenes of plan 007, phase 7.3: the rover driven over each ground, the
 * hopper's hard landing on each, and the hopper pushed sideways on snow with its feet as skids.
 * Value: the claims "each ground feels different" and "wheels and skids leave ruts and craters that
 * stay" are judged by these functions in tests, and the craft page (7.10) can play the same ones.
 *
 * Every scene sends the same commands whatever the ground: the terrain, one material laid on every
 * cell (none for rock, which is the terrain's own hard contact), and the deformable grid placed over
 * the whole terrain so no scene has to move it. The grid is 31.75 m across (128 vertices at 0.25 m),
 * the scenes' terrains are 32 m, so the grid's corner is the terrain's corner. Nothing here adds a
 * command kind. The readings come from the core's deformable grid (`World.deformGrid`), turned into a
 * depth map: how far each vertex is below the base terrain.
 */

import { CommandBatch, DEFORM_GRID_CELL, DEFORM_GRID_N } from './commands.ts';
import { EVENT_BREAK, EVENT_FREEZE, EVENT_YIELD, type Core } from './core.ts';
import { prepareFlight } from './flight.ts';
import { footNodes, HOP_STEPS, hopCommands, lostLegs, partNodes, prepareHop } from './landing.ts';
import { sendAction } from './parts/actions.ts';
import { compileCraft } from './parts/assemble.ts';
import { loadCraft, saveCraft, type LoadedCraft } from './parts/craft-file.ts';
import { compileRover, driveRover, rover, roverCraftFile, type Rover, type RoverParams } from './parts/rover.ts';
import { cellCount, coverWith, type SurfaceMaterial, SAND, MUD, SNOW } from './surface.ts';
import { compileTerrain, flatTerrain, heightAt, type Terrain } from './terrain.ts';
import { World } from './world.ts';

/** A ground the scenes run on: rock (no material row, the hard contact) or a soft material. */
export interface Ground {
  name: string;
  material: SurfaceMaterial | null;
}

export const ROCK_GROUND: Ground = { name: 'rock', material: null };
/** The four grounds in the order the claims rank them: rock, sand, mud, snow. */
export const GROUNDS: readonly Ground[] = [ROCK_GROUND, { name: 'sand', material: SAND }, { name: 'mud', material: MUD }, { name: 'snow', material: SNOW }];
export const SOFT_GROUND_SCENES: readonly Ground[] = GROUNDS.slice(1);

/** The flat 32 m square the rover drives on (rock friction), 0.5 m cells, corner at (-16, -16). */
export function roverField(): Terrain {
  return flatTerrain(65, 65, -16, -16, 0.5);
}

/**
 * Appends the ground's material (row 1) on the cells `zone` accepts by their centres (every cell
 * when none is given; nothing for rock) and the grid over the terrain. After the terrain command.
 */
export function placeSurface(batch: CommandBatch, field: Terrain, ground: Ground, zone?: (x: number, z: number) => boolean): void {
  const m = ground.material;
  if (m) {
    if (!zone) coverWith(batch, field, 1, m);
    else {
      batch.setSurface(1, m.kp, m.cp, m.friction, m.bearing, m.maxDepth);
      const ids = new Uint8Array(cellCount(field));
      for (let j = 0; j < field.nz - 1; j++) {
        for (let i = 0; i < field.nx - 1; i++) {
          if (zone(field.x0 + (i + 0.5) * field.cell, field.z0 + (j + 0.5) * field.cell)) ids[i + j * (field.nx - 1)] = 1;
        }
      }
      batch.allSurfaceCells(ids);
    }
  }
  batch.setDeformGrid(field.x0, field.z0);
}

/** Appends the terrain, then `placeSurface`. */
export function placeGround(batch: CommandBatch, field: Terrain, ground: Ground): void {
  compileTerrain(batch, field);
  placeSurface(batch, field, ground);
}

/** How deep each grid vertex is below the base terrain, metres (never negative: ground only goes down). */
export interface DentMap {
  x0: number;
  z0: number;
  depth: Float64Array;
}

export function dentMap(grid: { x0: number; z0: number; heights: Float64Array }, field: Terrain): DentMap {
  const depth = new Float64Array(DEFORM_GRID_N * DEFORM_GRID_N);
  for (let j = 0; j < DEFORM_GRID_N; j++) {
    for (let i = 0; i < DEFORM_GRID_N; i++) {
      const x = grid.x0 + i * DEFORM_GRID_CELL;
      const z = grid.z0 + j * DEFORM_GRID_CELL;
      const d = heightAt(field, x, z) - grid.heights[i + j * DEFORM_GRID_N]!;
      depth[i + j * DEFORM_GRID_N] = d > 0 ? d : 0;
    }
  }
  return { x0: grid.x0, z0: grid.z0, depth };
}

/** The deepest dent among the vertices inside the box (inclusive), or 0 for a box holding none. */
export function deepestIn(m: DentMap, xa: number, xb: number, za: number, zb: number): number {
  let best = 0;
  const i0 = Math.max(0, Math.ceil((xa - m.x0) / DEFORM_GRID_CELL - 1e-9));
  const i1 = Math.min(DEFORM_GRID_N - 1, Math.floor((xb - m.x0) / DEFORM_GRID_CELL + 1e-9));
  const j0 = Math.max(0, Math.ceil((za - m.z0) / DEFORM_GRID_CELL - 1e-9));
  const j1 = Math.min(DEFORM_GRID_N - 1, Math.floor((zb - m.z0) / DEFORM_GRID_CELL + 1e-9));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) best = Math.max(best, m.depth[i + j * DEFORM_GRID_N]!);
  return best;
}

/** How many vertices are dented by more than `above` metres. */
export function dentedCount(m: DentMap, above = 1e-6): number {
  let n = 0;
  for (const d of m.depth) if (d > above) n++;
  return n;
}

/** What went wrong in a run, summed over its steps. */
export interface Trouble {
  freezes: number;
  breaks: number;
  yields: number;
}

function tally(world: World, t: Trouble): void {
  for (const e of world.events()) {
    if (e.kind === EVENT_FREEZE) t.freezes++;
    else if (e.kind === EVENT_BREAK) t.breaks++;
    else if (e.kind === EVENT_YIELD) t.yields++;
  }
}

// --- The rover ---------------------------------------------------------------------------------

/** The rover of the milestone 5 tests (`test/rover.test.ts`), moved to the near end of the field. */
export const ROVER_START_X = -13;
export const ROVER_PARAMS: RoverParams = {
  length: 2,
  width: 1.2,
  height: 0.5,
  x: ROVER_START_X,
  z: 0,
  axleHeight: 0.452,
  chassisMass: 340,
  stub: 0.3,
  wheel: { rimNodes: 24, radius: 0.4, material: 'steel', memberArea: 2e-4, mass: 30, nodeRadius: 0.05 },
};
/** Drive torque cap per wheel, N·m (as in the milestone 5 rover tests). */
export const ROVER_CAP = 150;
/** The fixed rotor speed, rad/s: 0.8 m/s of rolling on rock, so 20 m takes 25 s. */
export const ROVER_ROTOR = 2;
export const ROVER_SETTLE_STEPS = 180;
export const ROVER_DRIVE_STEPS = 1500;
export const ROVER_REST_STEPS = 600;

export interface RoverRun {
  ground: string;
  hash: bigint;
  trouble: Trouble;
  /** Chassis centre per step. */
  x: Float64Array;
  y: Float64Array;
  /** The wheels' hub height above the ground at the end of the settle, and the chassis `y` then, m. */
  settledY: number;
  /** Mean chassis speed over the last 10 s of the drive, m/s, and the whole run's distance covered, m. */
  speed: number;
  distance: number;
  /** The dent map when the rotors stopped, and at the end of the rest. */
  atStop: DentMap;
  atEnd: DentMap;
  /** Where the four wheels were at the first step of the drive and the last (their hub centres' x). */
  rover: Rover;
  maxSpeedNode: number;
  ms: number;
}

/**
 * Runs the rover on `ground`: settle 3 s, drive 25 s at `ROVER_ROTOR`, rest 10 s. With `file` the
 * rover is the one `roverCraftFile` writes (plan 014, phase 14.0), saved, loaded, sent by
 * `compileCraft` with nothing the hand-wired rover lacks (rigid wheels, no damping, no break groups)
 * and driven by its `throttle` action; `rover` is then still the hand-wired layout, whose chassis
 * nodes 0 to 11 are the file's too.
 */
export function runRover(core: Core, ground: Ground, rotor = ROVER_ROTOR, options: { file?: boolean } = {}): RoverRun {
  const field = roverField();
  const r = rover(ROVER_PARAMS);
  const world = new World(core);
  const setup = new CommandBatch();
  placeGround(setup, field, ground);
  const built = options.file ? loadCraft(saveCraft(roverCraftFile(ROVER_PARAMS, ROVER_CAP))).craft : null;
  if (built === null) compileRover(setup, r);
  else compileCraft(setup, built, { rigid: true, structDamp: 0, breakGroups: false });
  const drive = (cmds: CommandBatch, speed: number): void => {
    if (built === null) driveRover(cmds, r, speed, ROVER_CAP);
    else sendAction(cmds, built, 'throttle', speed);
  };
  const nodeCount = built === null ? r.craft.nodes.length : built.nodes.length;
  if (world.apply(setup).rejected !== 0) throw new Error('the rover setup was rejected');
  const total = ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS + ROVER_REST_STEPS;
  const x = new Float64Array(total);
  const y = new Float64Array(total);
  const trouble: Trouble = { freezes: 0, breaks: 0, yields: 0 };
  let maxSpeedNode = 0;
  let prev = world.positions().slice();
  let atStop: DentMap | null = null;
  const t0 = performance.now();
  for (let s = 0; s < total; s++) {
    const cmds = new CommandBatch();
    if (s === ROVER_SETTLE_STEPS) drive(cmds, rotor);
    if (s === ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS) drive(cmds, 0);
    world.apply(cmds);
    world.step();
    tally(world, trouble);
    const p = world.positions();
    let cx = 0;
    let cy = 0;
    for (const i of r.chassisNodes) {
      cx += p[3 * i]!;
      cy += p[3 * i + 1]!;
    }
    x[s] = cx / r.chassisNodes.length;
    y[s] = cy / r.chassisNodes.length;
    for (let i = 0; i < nodeCount; i++) {
      const v = Math.hypot(p[3 * i]! - prev[3 * i]!, p[3 * i + 1]! - prev[3 * i + 1]!, p[3 * i + 2]! - prev[3 * i + 2]!) * 60;
      if (v > maxSpeedNode) maxSpeedNode = v;
    }
    prev = p.slice();
    if (s === ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS - 1) atStop = dentMap(world.deformGrid()!, field);
  }
  const ms = (performance.now() - t0) / total;
  const atEnd = dentMap(world.deformGrid()!, field);
  const hash = world.stateHash;
  world.free();
  const driveEnd = ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS - 1;
  const from = driveEnd - 600;
  return {
    ground: ground.name,
    hash,
    trouble,
    x,
    y,
    settledY: y[ROVER_SETTLE_STEPS - 1]!,
    speed: (x[driveEnd]! - x[from]!) / ((driveEnd - from) / 60),
    distance: x[driveEnd]! - x[ROVER_SETTLE_STEPS - 1]!,
    atStop: atStop!,
    atEnd,
    rover: r,
    maxSpeedNode,
    ms,
  };
}

/**
 * The rover of these scenes built at x = 0, z = 0, as command bytes: the craft as `compileRover`
 * sends it, then `driveRover` at `ROVER_ROTOR` with `ROVER_CAP` (the last four records). The native
 * two-rover scene of plan 008, phase 8.2 (`core/tests/threads.rs`) reads it from
 * `test/fixtures/rover.cmds`, written by `scripts/rover-fixture.mjs`.
 */
export function roverFixture(): Uint8Array {
  const r = rover({ ...ROVER_PARAMS, x: 0, z: 0 });
  const b = new CommandBatch();
  compileRover(b, r);
  driveRover(b, r, ROVER_ROTOR, ROVER_CAP);
  return b.bytes;
}

/**
 * The rut of a wheel track: for every 0.25 m station of x from `xa` to `xb`, the deepest dent in the
 * band `±half` about the track's z, as an array. A continuous rut has no station near zero.
 */
export function rutProfile(m: DentMap, trackZ: number, xa: number, xb: number, half = 0.3): number[] {
  const out: number[] = [];
  for (let x = xa; x <= xb + 1e-9; x += DEFORM_GRID_CELL) out.push(deepestIn(m, x - 1e-6, x + 1e-6, trackZ - half, trackZ + half));
  return out;
}

/** The z of each wheel track of the rover (the wheels' mid-planes): half the width plus half the stub, both sides. */
export function trackZs(p: RoverParams = ROVER_PARAMS): [number, number] {
  const z = p.width / 2 + p.stub / 2;
  return [p.z - z, p.z + z];
}

// --- The hopper's hard landing ---------------------------------------------------------------

/** The landing field's whole 32 m square carries the material; its corner is the grid's corner. */
export interface HopRun {
  ground: string;
  hash: bigint;
  trouble: Trouble;
  /** Legs lost (cut off or crushed) by `lostLegs`, and how many. */
  lost: boolean[];
  lostCount: number;
  /** The dent map at the end, and where each leg's feet ended: the deepest dent within 0.5 m of any of its feet at the end of the touchdown (the feet's resting places). */
  atEnd: DentMap;
  /** The deepest a foot node sank below the base ground at any step, m. */
  deepestFoot: number;
  /** Per leg: where its deepest-sinking foot node was at its deepest (x, z), and how deep it sank, m. */
  footAt: { x: number; z: number; sank: number }[];
  /** Fastest node, m/s (clamped nodes sit at 1000). */
  fastest: number;
  final: Float64Array;
  nodeCount: number;
  field: Terrain;
  craft: LoadedCraft['craft'];
  ms: number;
}

/** Runs the 4.8 hop (the engine lifts, the nudge pushes across, both cut, the craft falls and lands) on `ground`. */
export function runHop(core: Core, craftText: string, ground: Ground): HopRun {
  const hop = prepareHop(craftText);
  const flight = hop.flight;
  placeSurface(flight.setup, flight.field, ground);
  const craft = flight.loaded.craft;
  const world = new World(core);
  if (world.apply(flight.setup).rejected !== 0) throw new Error('the hop setup was rejected');
  const trouble: Trouble = { freezes: 0, breaks: 0, yields: 0 };
  const broken = new Set<number>();
  const feet = new Set<number>();
  for (let l = 0; l < 4; l++) for (const i of footNodes(craft, l)) feet.add(i);
  let fastest = 0;
  let deepestFoot = 0;
  const footAt = [0, 1, 2, 3].map(() => ({ x: 0, z: 0, sank: 0 }));
  const legOf = new Map<number, number>();
  for (let l = 0; l < 4; l++) for (const i of footNodes(craft, l)) legOf.set(i, l);
  let prev = world.positions().slice();
  const t0 = performance.now();
  for (let s = 0; s < HOP_STEPS; s++) {
    const cmds = new CommandBatch();
    hopCommands(cmds, hop, s);
    world.apply(cmds);
    world.step();
    for (const e of world.events()) {
      if (e.kind === EVENT_FREEZE) trouble.freezes++;
      else if (e.kind === EVENT_BREAK) {
        trouble.breaks++;
        broken.add(e.index);
      } else if (e.kind === EVENT_YIELD) trouble.yields++;
    }
    const p = world.positions();
    for (const [i, n] of craft.nodes.entries()) {
      const v = Math.hypot(p[3 * i]! - prev[3 * i]!, p[3 * i + 1]! - prev[3 * i + 1]!, p[3 * i + 2]! - prev[3 * i + 2]!) * 60;
      if (v > fastest) fastest = v;
      if (feet.has(i)) {
        const d = heightAt(flight.field, p[3 * i]!, p[3 * i + 2]!) - (p[3 * i + 1]! - n.radius);
        if (d > deepestFoot) deepestFoot = d;
        const f = footAt[legOf.get(i)!]!;
        if (d > f.sank) {
          f.sank = d;
          f.x = p[3 * i]!;
          f.z = p[3 * i + 2]!;
        }
      }
    }
    prev = p.slice();
  }
  const ms = (performance.now() - t0) / HOP_STEPS;
  const atEnd = dentMap(world.deformGrid()!, flight.field);
  const final = world.positions().slice();
  const hash = world.stateHash;
  world.free();
  const lost = lostLegs(craft, broken);
  return { ground: ground.name, hash, trouble, lost, lostCount: lost.filter((l) => l).length, atEnd, deepestFoot, footAt, fastest, final, nodeCount: craft.nodes.length, field: flight.field, craft, ms };
}

// --- The hopper pushed sideways ----------------------------------------------------------------

/** Settle 3 s, push (a steady force on the body) until it has moved 3 m, then rest 5 s. */
export const PUSH_SETTLE_STEPS = 180;
export const PUSH_DISTANCE = 3;
export const PUSH_REST_STEPS = 300;
export const PUSH_MAX_STEPS = 1800;
/**
 * The push holds the body's speed along the push at `PUSH_SPEED` m/s, like a hand shoving at a
 * pace: a push-and-hold controller (the shortfall over `PUSH_TAU` seconds times the craft's
 * mass, plus its running sum), never above `PUSH_FORCE_CAP` newtons nor below zero, shared over the
 * body's nodes. A fixed force either sticks (the ground plows) or runs away once the feet break free.
 */
export const PUSH_SPEED = 0.5;
export const PUSH_TAU = 0.5;
export const PUSH_FORCE_CAP = 40000;
export const PUSH_MASS = 4600;

export interface PushRun {
  ground: string;
  hash: bigint;
  trouble: Trouble;
  /** Unit push direction in x, z: along the bisector of legs 0 and 1, so legs 0 and 3 share a trench and 1 and 2 the other. */
  dir: [number, number];
  /** Body centroid at the start of the push, and at its end (x, z), and the distance moved along `dir`. */
  from: [number, number];
  to: [number, number];
  moved: number;
  pushSteps: number;
  /** Lateral offsets (metres across `dir`) of the two lanes the feet follow. */
  lanes: [number, number];
  /** The stretch of `along` (from `from`, metres) the feet swept: the rear feet's start to the front feet's end. */
  reach: [number, number];
  atEnd: DentMap;
  fastest: number;
  final: Float64Array;
  craft: LoadedCraft['craft'];
  ms: number;
}

/** The deepest dent per 0.25 m of `along` (from `a0` to `a1`) within `half` of the lane at `lateral`, for a frame at `origin` and unit `dir`. */
export function laneProfile(m: DentMap, origin: readonly [number, number], dir: readonly [number, number], lateral: number, a0: number, a1: number, half = 0.35): number[] {
  const bins = Math.floor((a1 - a0) / DEFORM_GRID_CELL) + 1;
  const out = new Array<number>(bins).fill(0);
  for (let j = 0; j < DEFORM_GRID_N; j++) {
    for (let i = 0; i < DEFORM_GRID_N; i++) {
      const x = m.x0 + i * DEFORM_GRID_CELL - origin[0];
      const z = m.z0 + j * DEFORM_GRID_CELL - origin[1];
      const a = x * dir[0] + z * dir[1];
      const l = -x * dir[1] + z * dir[0];
      if (Math.abs(l - lateral) > half) continue;
      const b = Math.round((a - a0) / DEFORM_GRID_CELL);
      if (b < 0 || b >= bins) continue;
      const d = m.depth[i + j * DEFORM_GRID_N]!;
      if (d > out[b]!) out[b] = d;
    }
  }
  return out;
}

/** Pushes the craft sideways on `ground`: its feet act as skids and trench the ground. */
export function runPush(core: Core, craftText: string, ground: Ground, cap = PUSH_FORCE_CAP): PushRun {
  const flight = prepareFlight(craftText);
  placeSurface(flight.setup, flight.field, ground);
  const craft = flight.loaded.craft;
  const body = [...new Set([...partNodes(craft, 'tank'), ...partNodes(craft, 'pod'), ...partNodes(craft, 'engine')])];
  // The shove goes in at the feet, so it slides the craft rather than tipping it over.
  const pushed = [0, 1, 2, 3].flatMap((l) => footNodes(craft, l));
  const p0 = flight.loaded.craft.nodes.map((n) => [n.x, n.y, n.z] as const);
  const mid = (nodes: readonly number[]): [number, number] => [nodes.reduce((s, i) => s + p0[i]![0], 0) / nodes.length, nodes.reduce((s, i) => s + p0[i]![2], 0) / nodes.length];
  const c = mid(body);
  const unit = (leg: number): [number, number] => {
    const f = mid(footNodes(craft, leg));
    const h = Math.hypot(f[0] - c[0], f[1] - c[1]);
    return [(f[0] - c[0]) / h, (f[1] - c[1]) / h];
  };
  const u0 = unit(0);
  const u1 = unit(1);
  const hh = Math.hypot(u0[0] + u1[0], u0[1] + u1[1]);
  const dir: [number, number] = [(u0[0] + u1[0]) / hh, (u0[1] + u1[1]) / hh];
  const world = new World(core);
  if (world.apply(flight.setup).rejected !== 0) throw new Error('the push setup was rejected');
  const trouble: Trouble = { freezes: 0, breaks: 0, yields: 0 };
  const centroid = (p: Float64Array): [number, number] => [body.reduce((s, i) => s + p[3 * i]!, 0) / body.length, body.reduce((s, i) => s + p[3 * i + 2]!, 0) / body.length];
  let from: [number, number] = [0, 0];
  let prevCentroid: [number, number] = [0, 0];
  let hold = 0;
  let to: [number, number] = [0, 0];
  let pushing = false;
  let pushSteps = 0;
  let doneAt = -1;
  let fastest = 0;
  let prev = world.positions().slice();
  const t0 = performance.now();
  let steps = 0;
  for (let s = 0; s < PUSH_SETTLE_STEPS + PUSH_MAX_STEPS; s++) {
    const cmds = new CommandBatch();
    if (s === PUSH_SETTLE_STEPS) {
      pushing = true;
      from = centroid(world.positions());
      prevCentroid = from;
    }
    if (pushing) {
      const q = centroid(prev);
      const v = ((q[0] - prevCentroid[0]) * dir[0] + (q[1] - prevCentroid[1]) * dir[1]) * 60;
      prevCentroid = q;
      hold = Math.max(0, Math.min(cap, hold + (PUSH_MASS * (PUSH_SPEED - v)) / (PUSH_TAU * PUSH_TAU) / 60));
      const f = Math.max(0, Math.min(cap, hold + (PUSH_MASS * (PUSH_SPEED - v)) / PUSH_TAU));
      for (const i of pushed) cmds.addForce(i, (f * dir[0]) / pushed.length, 0, (f * dir[1]) / pushed.length);
    }
    world.apply(cmds);
    world.step();
    steps++;
    tally(world, trouble);
    const p = world.positions();
    for (let i = 0; i < craft.nodes.length; i++) {
      const v = Math.hypot(p[3 * i]! - prev[3 * i]!, p[3 * i + 1]! - prev[3 * i + 1]!, p[3 * i + 2]! - prev[3 * i + 2]!) * 60;
      if (v > fastest) fastest = v;
    }
    prev = p.slice();
    if (pushing) {
      pushSteps++;
      const q = centroid(p);
      if ((q[0] - from[0]) * dir[0] + (q[1] - from[1]) * dir[1] >= PUSH_DISTANCE) {
        pushing = false;
        to = q;
        doneAt = s;
      }
    }
    if (doneAt >= 0 && s >= doneAt + PUSH_REST_STEPS) break;
  }
  const ms = (performance.now() - t0) / steps;
  const atEnd = dentMap(world.deformGrid()!, flight.field);
  const final = world.positions().slice();
  const hash = world.stateHash;
  world.free();
  const lat = (leg: number): number => {
    const f = mid(footNodes(craft, leg));
    return -(f[0] - c[0]) * dir[1] + (f[1] - c[1]) * dir[0];
  };
  const a = (lat(0) + lat(3)) / 2;
  const b = (lat(1) + lat(2)) / 2;
  const along = (leg: number): number => {
    const f = mid(footNodes(craft, leg));
    return (f[0] - c[0]) * dir[0] + (f[1] - c[1]) * dir[1];
  };
  const alongs = [0, 1, 2, 3].map(along);
  const moved = doneAt >= 0 ? (to[0] - from[0]) * dir[0] + (to[1] - from[1]) * dir[1] : 0;
  return { ground: ground.name, hash, trouble, dir, from, to, moved, pushSteps, lanes: [a, b], reach: [Math.min(...alongs), Math.max(...alongs) + moved], atEnd, fastest, final, craft, ms };
}
