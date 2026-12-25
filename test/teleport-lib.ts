/**
 * Plan 015, phase 15.8: the scenes and the runner the teleport tests share (`teleport-k7-*.test.ts`,
 * `teleport-k8.test.ts`). Not a test file itself.
 *
 * A scene is a setup list and the commands of each step. `run` steps it and applies moves at chosen
 * steps: each move re-sends the ground at the place the craft now is (the frame), stages the
 * transform and moves the vessels one by one (all of them, or those of chosen nodes), in the
 * chosen velocity mode; a there-and-back move stages the transform, moves, stages the inverse and
 * moves back, all before one step, and leaves the ground where it was. After a move the commands
 * of later steps are rebuilt in the frame. A run can also be built at a place from step 0
 * (`buildAt`), with one-ulp-sized nudges there, as the far controls are. Every run logs what it
 * applied, so the run itself is the recording (`recordingOf`), replayed natively on 1, 2 and 8
 * threads by `core/tests/teleport_matrix.rs`.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { collisionScenario, DOCK_STEPS } from "../src/collision-page.ts";
import {
  CMD_ADD_WAVE, CMD_SET_AIR, CMD_SET_DEFORM_GRID, CMD_SET_SURFACE, CMD_SET_TERRAIN, CMD_SET_WATER,
  CMD_SURFACE_CELLS, CMD_TERRAIN_HEIGHTS, COMMAND_BYTES, CommandBatch, MOVE_KEEP, MOVE_ROTATE, MOVE_ZERO, NO_SEGMENT,
} from "../src/commands.ts";
import { ABI_VERSION, type ApplyResult, Core, NODE_ALIVE } from "../src/core.ts";
import { placeGround, ROCK_GROUND, ROVER_CAP, ROVER_PARAMS, ROVER_ROTOR, ROVER_SETTLE_STEPS, roverField } from "../src/ground-scenes.ts";
import { compileRover, driveRover, rover } from "../src/parts/rover.ts";
import { decodeRecording, encodeRecording, type Recording, replayRecording } from "../src/recording.ts";
import { capture, type Move, type MoveState, movedState, rebuildAt, Tracked, type V3, type VelocityMode } from "../src/teleport-check.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
export const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
export const fixture = (n: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
export const fixtureText = (n: string): string => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
export const MEASURE = process.env.TELEPORT_MEASURE === "1";

/** A scene as command lists: the setup, then the commands of each step (or none). */
export interface Scene {
  setup: Uint8Array;
  at: (step: number) => Uint8Array | undefined;
}

export function fromRecording(name: string): Scene {
  const r = decodeRecording(fixture(name));
  return { setup: r.lists[0]!, at: (s) => r.lists[s + 1] };
}

/** The slider of 15.7 (core/tests/slider.rs's J3 run): pinned rail, a body carriage on a 1000 N/m spring, its corners tied by beams. */
export function sliderScene(): Scene {
  const b = new CommandBatch();
  for (const [x, y, z] of [[-2, 0, 0], [2, 0, 0], [0, 0.5, 0]] as const) b.addNode(x, y, z, 0, 0.05);
  b.addSegment(NO_SEGMENT, 0, 0.01, 1e-5);
  const cart: number[][] = [[-0.5, 0, 0, 0.1], [0.5, 0, 0, 0.1], [0, 0, 0.5, 0.1]];
  for (let k = 0; k < 8; k++) cart.push([k & 1 ? 0.25 : -0.25, 0.3 + (k & 2 ? 0.25 : -0.25), k & 4 ? 0.25 : -0.25, 1]);
  cart.forEach(([x, y, z, m], i) => {
    b.addNode(x!, y!, z!, 1 / m!, 0.05);
    b.setNodeSegment(3 + i, 0);
  });
  for (let k = 0; k < 8; k++) {
    const [x, y, z] = cart[3 + k]!;
    b.addBeam(3 + (k % 3), 6 + k, { rest: Math.hypot(x! - cart[k % 3]![0]!, y! - cart[k % 3]![1]!, z! - cart[k % 3]![2]!), compliance: 1e-7, damping: 0, yieldStrain: 1, breakStrain: 1 });
  }
  b.makeRigid(0);
  b.addSlider(0, 1, 2, 3, 4, 5);
  b.setSliderSpring(0, 1000, 0, 0.1);
  return { setup: b.bytes.slice(), at: () => undefined };
}

/** The 7.3 rover on rock, its four wheels driven as rotors from the end of the settle. */
export function rotorScene(): Scene {
  const r = rover(ROVER_PARAMS);
  const setup = new CommandBatch();
  placeGround(setup, roverField(), ROCK_GROUND);
  compileRover(setup, r);
  const drive = new CommandBatch();
  driveRover(drive, r, ROVER_ROTOR, ROVER_CAP);
  return { setup: setup.bytes.slice(), at: (s) => (s === ROVER_SETTLE_STEPS ? drive.bytes.slice() : undefined) };
}

/** Two tanks docked by their rings (the collision page's dock scene): one vessel once joined. */
export function dockScene(): Scene {
  const s = collisionScenario("dock", fixtureText("hopper.craft.json"));
  return { setup: s.flight.setup.bytes.slice(), at: (step) => s.collide!.stepBytes(step) };
}

/** The ground commands of a list (terrain, heights, surface, grid, water, air), in order. */
export function groundOf(bytes: Uint8Array): CommandBatch {
  const kinds = new Set([CMD_SET_TERRAIN, CMD_TERRAIN_HEIGHTS, CMD_SET_SURFACE, CMD_SURFACE_CELLS, CMD_SET_DEFORM_GRID, CMD_SET_WATER, CMD_ADD_WAVE, CMD_SET_AIR]);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  for (let o = 0; o < bytes.length; o += COMMAND_BYTES) if (kinds.has(v.getUint32(o, true))) parts.push(bytes.subarray(o, o + COMMAND_BYTES));
  return CommandBatch.fromBytes(concat(parts));
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export const NEAR_TURNED: Move = { rot: [0, Math.PI / 2, 0], pivot: [0, 0, 0], shift: [10, 0, -7] };
export const NEAR: Move = { rot: [0, 0, 0], pivot: [0, 0, 0], shift: [10, 0, -7] };
/** 1,000 km along x: the far edge of the stated range (15.4). A shift: the game's rebase never turns. */
export const FAR: Move = { rot: [0, 0, 0], pivot: [0, 0, 0], shift: [1e6, 0, 0] };
export const STILL: Move = { rot: [0, 0, 0], pivot: [0, 0, 0], shift: [0, 0, 0] };

export const MODE_NAME: Record<number, VelocityMode> = { [MOVE_ROTATE]: "rotate", [MOVE_ZERO]: "zero", [MOVE_KEEP]: "keep" };

const turnedMove = (m: Move): boolean => m.rot.some((x) => x !== 0);
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];

/** `b` after `a` as one move (at most one of them turned). */
export function compose(a: Move | null, b: Move): Move {
  if (a === null) return b;
  if (!turnedMove(b)) return { rot: a.rot, pivot: a.pivot, shift: add(a.shift, b.shift) };
  if (!turnedMove(a)) return { rot: b.rot, pivot: sub(b.pivot, a.shift), shift: add(a.shift, b.shift) };
  throw new Error("compose: two turned moves");
}

/** The move that undoes `m`: `x = R^-1 (x' - (p + s)) + p`. */
export function inverse(m: Move): Move {
  return { rot: [-m.rot[0], -m.rot[1], -m.rot[2]], pivot: add(m.pivot, m.shift), shift: [-m.shift[0], -m.shift[1], -m.shift[2]] };
}

/** Whether the scene's ground lets a move turn (flat, one material, no waves). */
export function turnable(scene: Scene): boolean {
  try {
    rebuildAt(groundOf(scene.setup), NEAR_TURNED);
    return true;
  } catch {
    return false;
  }
}

/** The live nodes. */
export function liveNodes(w: World): number[] {
  const flags = w.snapshot().nodeFlags;
  const out: number[] = [];
  for (let i = 0; i < flags.length; i++) if ((flags[i]! & NODE_ALIVE) !== 0) out.push(i);
  return out;
}

/** A tracked world that logs every batch it applies, so its run is its own recording. */
export class Logged extends Tracked {
  readonly lists: Uint8Array[] = [];
  readonly checkpoints: bigint[] = [];
  #pending: Uint8Array[] = [];
  #steps = 0;
  static readonly INTERVAL = 30;

  override apply(batch: CommandBatch): ApplyResult {
    this.#pending.push(batch.bytes.slice());
    return super.apply(batch);
  }

  /** Closes list 0, the setup. */
  endSetup(): void {
    this.lists.push(concat(this.#pending));
    this.#pending = [];
  }

  override step(): void {
    this.lists.push(concat(this.#pending));
    this.#pending = [];
    super.step();
    this.#steps++;
    if (this.#steps % Logged.INTERVAL === 0) this.checkpoints.push(this.world.stateHash);
  }

  recording(): Recording {
    return { steps: this.#steps, interval: Logged.INTERVAL, lists: this.lists.map((l) => l.slice()), checkpoints: [...this.checkpoints], finalHash: this.world.stateHash };
  }
}

/** One move of a run. */
export interface MoveAt {
  at: number;
  m: Move;
  mode: number;
  /** Move only the vessels holding these nodes (default: every vessel, and the ground with them). */
  only?: readonly number[];
  /** There and back before one step: move, stage the inverse, move back; the ground stays. */
  back?: boolean;
  /** Commands applied first in the move's batch (say, beams broken by the move's own step). */
  first?: (w: World) => CommandBatch;
}

/**
 * Stages `m` and moves vessels one by one, each batch applied before the next so the next vessel
 * is read after the forced vessel check. Returns how many vessels moved.
 */
export function moveVessels(t: Tracked, m: Move, mode: number, only?: readonly number[], ground?: CommandBatch): number {
  const b = ground ?? new CommandBatch();
  b.setMove(m.shift, m.rot);
  const r = t.apply(b);
  assert.equal(r.rejected, 0, "the ground and the staging");
  assert.equal(r.results[r.results.length - 1], 1, "the staging");
  const done = new Set<number>();
  let moved = 0;
  const targets = only ?? null;
  for (;;) {
    const vessel = t.world.vessels().nodeVessel;
    const pool = targets ?? liveNodes(t.world);
    const next = pool.find((i) => !done.has(vessel[i] ?? 0));
    if (next === undefined) break;
    const mv = new CommandBatch();
    mv.moveVessel(next, m.pivot, mode);
    assert.equal(t.apply(mv).results[0], 1, `the vessel of node ${next} moves`);
    moved++;
    const after = t.world.vessels().nodeVessel;
    for (const i of liveNodes(t.world)) if (after[i] === after[next]) done.add(after[i]!);
  }
  return moved;
}

export interface Instant {
  move: MoveAt;
  before: MoveState;
  after: MoveState;
  vessels: number;
}

export interface RunOptions {
  /** Metres of nudge per node coordinate (the control spread), and the pattern. */
  jitter?: number;
  seed?: number;
  /** Build the whole scene at this place from step 0 (the far controls). */
  buildAt?: Move;
  /** Steps after the last checkpoint to keep running (recordings end at the last checkpoint). */
  probe?: (step: number, t: Logged) => void;
}

export interface RunResult {
  states: Map<number, MoveState>;
  instants: Instant[];
  t: Logged;
}

/** Runs a scene to its last checkpoint; the world is left open in `t` (free it with `t.world.free()`). */
export function run(scene: Scene, moves: readonly MoveAt[], checkpoints: readonly number[], options: RunOptions = {}): RunResult {
  const t = new Logged(new World(core));
  let frame: Move | null = options.buildAt ?? null;
  const place = (b: CommandBatch): CommandBatch => (frame ? rebuildAt(b, frame) : b);
  const setup = CommandBatch.fromBytes(scene.setup.slice());
  const built = options.buildAt || options.jitter ? rebuildAt(setup, options.buildAt ?? STILL, { jitter: options.jitter, seed: options.seed }) : setup;
  assert.equal(t.apply(built).rejected, 0, "the setup");
  t.endSetup();
  const states = new Map<number, MoveState>();
  const instants: Instant[] = [];
  const last = Math.max(...checkpoints);
  for (let step = 0; ; step++) {
    for (const mv of moves.filter((x) => x.at === step)) {
      const before = capture(t);
      if (mv.first) assert.equal(t.apply(mv.first(t.world)).rejected, 0, "the move's first commands");
      let vessels: number;
      if (mv.back) {
        vessels = moveVessels(t, mv.m, mv.mode, mv.only);
        moveVessels(t, inverse(mv.m), mv.mode, mv.only);
      } else if (mv.only) {
        // Some vessels only: the ground stays where it is, under the others.
        vessels = moveVessels(t, mv.m, mv.mode, mv.only);
      } else {
        frame = compose(frame, mv.m);
        vessels = moveVessels(t, mv.m, mv.mode, mv.only, rebuildAt(groundOf(scene.setup), frame));
      }
      const after = capture(t);
      // The checker reads velocity by position difference: give the moved state the previous
      // positions its mode implies (the core keeps the velocities; checked after steps).
      if (!mv.back) after.prev = movedState(before, mv.m, MODE_NAME[mv.mode]).prev;
      instants.push({ move: mv, before, after, vessels });
    }
    if (checkpoints.includes(step)) states.set(step, capture(t));
    options.probe?.(step, t);
    if (step === last) break;
    const list = scene.at(step);
    if (list) assert.equal(t.apply(place(CommandBatch.fromBytes(list.slice()))).rejected, 0, `step ${step}`);
    t.step();
  }
  return { states, instants, t };
}

/**
 * K9 for a run: its log as a recording, written to `test/fixtures/<name>` when missing or with
 * `TELEPORT_RECORD=1`, else equal to the committed bytes; replayed in WebAssembly to its hash.
 */
export function checkRecording(name: string, t: Logged): void {
  const rec = t.recording();
  const bytes = encodeRecording(rec);
  const url = new URL(`./fixtures/${name}`, import.meta.url);
  if (process.env.TELEPORT_RECORD === "1" || !existsSync(url)) writeFileSync(url, bytes);
  const fixed = new Uint8Array(readFileSync(url));
  assert.equal(new DataView(fixed.buffer, fixed.byteOffset).getUint32(8, true), ABI_VERSION);
  assert.ok(Buffer.from(bytes).equals(Buffer.from(fixed)), `${name}: running the scene again gives the committed bytes`);
  const r = replayRecording(() => new World(core), decodeRecording(fixed));
  assert.ok(r.ok, `${name}: ${JSON.stringify(r.mismatch, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  assert.equal(r.hash, rec.finalHash);
}

/** Largest distance between matching live nodes of two states, metres. */
export function nodeGap(a: Float64Array, b: Float64Array, nodes: readonly number[]): number {
  let worst = 0;
  for (const i of nodes) worst = Math.max(worst, Math.hypot(a[3 * i]! - b[3 * i]!, a[3 * i + 1]! - b[3 * i + 1]!, a[3 * i + 2]! - b[3 * i + 2]!));
  return worst;
}

/** The K7 part types: each moved at a step mid-run and judged to a later step. */
export interface Part {
  key: string;
  name: string;
  scene: () => Scene;
  moveAt: number;
  checkpoints: number[];
  /** Nudged control runs per place nearby (default 2). */
  controls?: number;
}

export const PARTS: Part[] = [
  { key: "arm", name: "arm (hinges, lock)", scene: () => fromRecording("mech-arm.rcrd"), moveAt: 300, checkpoints: [301, 360, 479, 481, 600] },
  { key: "slider", name: "slider", scene: sliderScene, moveAt: 200, checkpoints: [201, 300, 450] },
  { key: "unit", name: "unit rover", scene: () => fromRecording("mech-unit.rcrd"), moveAt: 300, checkpoints: [301, 400, 479, 481, 600] },
  { key: "legs", name: "leg hopper", scene: () => fromRecording("mech-legs.rcrd"), moveAt: 200, checkpoints: [201, 260, 299, 301, 449, 451, 600], controls: 6 },
  { key: "gear", name: "plane on gear", scene: () => fromRecording("mech-gear.rcrd"), moveAt: 100, checkpoints: [101, 160, 199, 201, 300] },
  { key: "rotor", name: "rotor rover", scene: rotorScene, moveAt: ROVER_SETTLE_STEPS + 120, checkpoints: [ROVER_SETTLE_STEPS + 121, ROVER_SETTLE_STEPS + 300, ROVER_SETTLE_STEPS + 420] },
  { key: "catch", name: "catch tower", scene: () => fromRecording("mech-catch.rcrd"), moveAt: 300, checkpoints: [301, 450, 599, 601, 700] },
  { key: "dock", name: "docked pair", scene: dockScene, moveAt: 60, checkpoints: [61, 120, DOCK_STEPS] },
];
