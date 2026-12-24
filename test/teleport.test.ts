/**
 * Plan 015, phase 15.7: the teleport command (`CMD_SET_MOVE` 46, `CMD_MOVE_VESSEL` 47, ABI 32),
 * judged by the 15.3 checker on every K7 part type nearby.
 *
 * Each scene runs at home, and again with a real move at a step mid-run: one `sendMove` per batch
 * for every vessel of the scene, with the ground (terrain, heights, surface, deform grid, water,
 * air) re-sent at the destination first in the same step, as the game's rebase does. Right after
 * the move, the craft must equal its arithmetic move (`movedState`) within the rounding bound; after
 * steps it must stay within ten times the spread of controls run at home and moved to the
 * destination, one-ulp-sized nudges at the start (frame `moved`: a body keeps its frame). A turned
 * move (90° about y) needs flat ground of one material, so scenes on mixed ground move by the shift
 * alone. Also: the refusals, the staged transform's end, determinism across the thread counts in
 * WebAssembly, and a teleport recording that replays here and natively (`core/tests/teleport.rs`).
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { collisionScenario, DOCK_STEPS } from "../src/collision-page.ts";
import {
  CMD_ADD_WAVE, CMD_SET_AIR, CMD_SET_DEFORM_GRID, CMD_SET_SURFACE, CMD_SET_TERRAIN, CMD_SET_WATER,
  CMD_SURFACE_CELLS, CMD_TERRAIN_HEIGHTS, COMMAND_BYTES, CommandBatch, MOVE_KEEP, MOVE_ROTATE, MOVE_ZERO, NO_SEGMENT,
} from "../src/commands.ts";
import { ABI_VERSION, Core, NODE_ALIVE } from "../src/core.ts";
import { placeGround, ROCK_GROUND, ROVER_CAP, ROVER_PARAMS, ROVER_ROTOR, ROVER_SETTLE_STEPS, roverField } from "../src/ground-scenes.ts";
import { compileRover, driveRover, rover } from "../src/parts/rover.ts";
import { decodeRecording, encodeRecording, Recorder, replayRecording } from "../src/recording.ts";
import {
  capture, checkMove, controlTolerance, instantTolerance, movedState, rebuildAt, Tracked,
  type CheckResult, type Move, type MoveState,
} from "../src/teleport-check.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const fixture = (n: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const fixtureText = (n: string): string => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const MEASURE = process.env.TELEPORT_MEASURE === "1";

/** A scene as command lists: the setup, then the commands of each step (or none). */
interface Scene {
  setup: Uint8Array;
  at: (step: number) => Uint8Array | undefined;
}

function fromRecording(name: string): Scene {
  const r = decodeRecording(fixture(name));
  return { setup: r.lists[0]!, at: (s) => r.lists[s + 1] };
}

/** The slider of core/tests/slider.rs's J3 run (as 15.2's K3): pinned rail, a body carriage on a 1000 N/m spring. */
function sliderScene(): Scene {
  const b = new CommandBatch();
  for (const [x, y, z] of [[-2, 0, 0], [2, 0, 0], [0, 0.5, 0]] as const) b.addNode(x, y, z, 0, 0.05);
  b.addSegment(NO_SEGMENT, 0, 0.01, 1e-5);
  const cart: number[][] = [[-0.5, 0, 0, 0.1], [0.5, 0, 0, 0.1], [0, 0, 0.5, 0.1]];
  for (let k = 0; k < 8; k++) cart.push([k & 1 ? 0.25 : -0.25, 0.3 + (k & 2 ? 0.25 : -0.25), k & 4 ? 0.25 : -0.25, 1]);
  cart.forEach(([x, y, z, m], i) => {
    b.addNode(x!, y!, z!, 1 / m!, 0.05);
    b.setNodeSegment(3 + i, 0);
  });
  // The carriage's corners tied to its slider nodes by beams, as a built part's are: a body ridden
  // by nodes no beam or joint joins is one vessel per node to the vessel check (15.7, logged).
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
function rotorScene(): Scene {
  const r = rover(ROVER_PARAMS);
  const setup = new CommandBatch();
  placeGround(setup, roverField(), ROCK_GROUND);
  compileRover(setup, r);
  const drive = new CommandBatch();
  driveRover(drive, r, ROVER_ROTOR, ROVER_CAP);
  return { setup: setup.bytes.slice(), at: (s) => (s === ROVER_SETTLE_STEPS ? drive.bytes.slice() : undefined) };
}

/** Two tanks docked by their rings (the collision page's dock scene): one vessel once joined. */
function dockScene(): Scene {
  const s = collisionScenario("dock", fixtureText("hopper.craft.json"));
  return { setup: s.flight.setup.bytes.slice(), at: (step) => s.collide!.stepBytes(step) };
}

/** The ground commands of a list (terrain, heights, surface, grid, water, air), in order. */
function groundOf(bytes: Uint8Array): CommandBatch {
  const kinds = new Set([CMD_SET_TERRAIN, CMD_TERRAIN_HEIGHTS, CMD_SET_SURFACE, CMD_SURFACE_CELLS, CMD_SET_DEFORM_GRID, CMD_SET_WATER, CMD_ADD_WAVE, CMD_SET_AIR]);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  for (let o = 0; o < bytes.length; o += COMMAND_BYTES) if (kinds.has(v.getUint32(o, true))) parts.push(bytes.subarray(o, o + COMMAND_BYTES));
  const out = new Uint8Array(parts.length * COMMAND_BYTES);
  parts.forEach((p, i) => out.set(p, i * COMMAND_BYTES));
  return CommandBatch.fromBytes(out);
}

const NEAR_TURNED: Move = { rot: [0, Math.PI / 2, 0], pivot: [0, 0, 0], shift: [10, 0, -7] };
const NEAR: Move = { rot: [0, 0, 0], pivot: [0, 0, 0], shift: [10, 0, -7] };
const STILL: Move = { rot: [0, 0, 0], pivot: [0, 0, 0], shift: [0, 0, 0] };

/** Whether the scene's ground lets the move turn (flat, one material, no waves). */
function turnable(scene: Scene): boolean {
  try {
    rebuildAt(groundOf(scene.setup), NEAR_TURNED);
    return true;
  } catch {
    return false;
  }
}

/** The live nodes, one per vessel, that a group move of everything sends (refreshed after each move). */
function liveNodes(w: World): number[] {
  const flags = w.snapshot().nodeFlags;
  const out: number[] = [];
  for (let i = 0; i < flags.length; i++) if ((flags[i]! & NODE_ALIVE) !== 0) out.push(i);
  return out;
}

/**
 * Moves every vessel of the tracked world by `m` (velocities turned): the ground re-sent at the
 * destination, the transform staged, then one move per vessel, each batch applied before the next
 * so the next vessel is read after the forced vessel check. Returns how many vessels moved.
 */
function moveAll(t: Tracked, setup: Uint8Array, m: Move, mode = MOVE_ROTATE): number {
  const b = rebuildAt(groundOf(setup), m);
  b.setMove(m.shift, m.rot);
  assert.equal(t.apply(b).rejected, 0, "the ground and the staging");
  const done = new Set<number>();
  let moved = 0;
  for (;;) {
    const vessel = t.world.vessels().nodeVessel;
    const next = liveNodes(t.world).find((i) => !done.has(vessel[i] ?? 0));
    if (next === undefined) break;
    const mv = new CommandBatch();
    mv.moveVessel(next, m.pivot, mode);
    const r = t.apply(mv);
    assert.equal(r.results[0], 1, `the vessel of node ${next} moves`);
    moved++;
    const after = t.world.vessels().nodeVessel;
    for (const i of liveNodes(t.world)) if (after[i] === after[next]) done.add(after[i]!);
  }
  return moved;
}

/** Runs a scene; with a move, moves every vessel at `moveAt`; captures at each checkpoint (and the instant pair). */
function run(
  scene: Scene, m: Move | null, moveAt: number, checkpoints: readonly number[], options: { jitter?: number; seed?: number } = {},
): { states: Map<number, MoveState>; instant?: { before: MoveState; after: MoveState }; vessels: number } {
  const t = new Tracked(new World(core));
  const nudge = (b: CommandBatch): CommandBatch => (options.jitter ? rebuildAt(b, STILL, options) : b);
  assert.equal(t.apply(nudge(CommandBatch.fromBytes(scene.setup))).rejected, 0);
  const states = new Map<number, MoveState>();
  let instant: { before: MoveState; after: MoveState } | undefined;
  let vessels = 0;
  const last = Math.max(...checkpoints);
  for (let step = 0; ; step++) {
    if (m && step === moveAt) {
      const before = capture(t);
      vessels = moveAll(t, scene.setup, m);
      const after = capture(t);
      // The checker reads velocity by position difference: give the moved state the previous
      // positions the turned velocities imply (the core keeps the velocities; checked after steps).
      after.prev = movedState(before, m).prev;
      instant = { before, after };
    }
    if (checkpoints.includes(step)) states.set(step, capture(t));
    if (step === last) break;
    const list = scene.at(step);
    if (list) {
      // After the move, world-frame commands (forces, wind, ground) are sent at the destination.
      const b = CommandBatch.fromBytes(list.slice());
      assert.equal(t.apply(m && step >= moveAt ? rebuildAt(b, m) : b).rejected, 0, `step ${step}`);
    }
    t.step();
  }
  t.world.free();
  return { states, instant, vessels };
}

/** The K7 part types, each moved at a step mid-run and judged to a later step. */
const CASES: { name: string; scene: () => Scene; moveAt: number; checkpoints: number[]; controls?: number }[] = [
  { name: "arm (hinges, lock)", scene: () => fromRecording("mech-arm.rcrd"), moveAt: 300, checkpoints: [301, 360, 479, 481, 600, 699, 701, 900] },
  { name: "slider", scene: sliderScene, moveAt: 200, checkpoints: [201, 300, 450, 600] },
  { name: "unit rover", scene: () => fromRecording("mech-unit.rcrd"), moveAt: 300, checkpoints: [301, 400, 479, 481, 600, 779, 781, 900] },
  { name: "leg hopper", scene: () => fromRecording("mech-legs.rcrd"), moveAt: 200, checkpoints: [201, 260, 299, 301, 449, 451, 700], controls: 6 },
  { name: "plane on gear", scene: () => fromRecording("mech-gear.rcrd"), moveAt: 100, checkpoints: [101, 160, 199, 201, 300, 400] },
  { name: "rotor rover", scene: rotorScene, moveAt: ROVER_SETTLE_STEPS + 120, checkpoints: [ROVER_SETTLE_STEPS + 121, ROVER_SETTLE_STEPS + 300, ROVER_SETTLE_STEPS + 600] },
  { name: "catch tower", scene: () => fromRecording("mech-catch.rcrd"), moveAt: 300, checkpoints: [301, 450, 599, 601, 900] },
  { name: "docked pair", scene: dockScene, moveAt: 60, checkpoints: [61, 120, DOCK_STEPS] },
];

for (const c of CASES) {
  test(`15.7: the ${c.name} moved nearby passes the checker`, () => {
    const scene = c.scene();
    const m = turnable(scene) ? NEAR_TURNED : NEAR;
    const home = run(c.scene(), null, c.moveAt, c.checkpoints);
    const moved = run(c.scene(), m, c.moveAt, c.checkpoints);
    assert.ok(moved.vessels >= 1);
    // Right after the move: the arithmetic move within the rounding bound.
    const { before, after } = moved.instant!;
    const floor = instantTolerance(before, m);
    const r0 = checkMove(before, after, m, floor);
    if (MEASURE) console.log(c.name, m === NEAR ? "shift" : "turned", "vessels", moved.vessels, "instant", JSON.stringify(r0.worst));
    assert.deepEqual(r0.failures, [], `${c.name} right after the move`);
    // After steps: within ten times the control spread at home and at the destination.
    const nudge = floor.pos;
    // Two controls undersample a leg that falls asleep on a different step (the hopper takes six).
    const seeds = Array.from({ length: c.controls ?? 2 }, (_, seed) => seed);
    const atHome = seeds.map((seed) => run(c.scene(), null, c.moveAt, c.checkpoints, { jitter: nudge, seed }).states);
    const there = seeds.map((seed) => run(c.scene(), m, c.moveAt, c.checkpoints, { jitter: nudge, seed }).states);
    const spreads: CheckResult[] = [];
    for (const k of c.checkpoints) {
      const [a, b] = [home.states.get(k)!, moved.states.get(k)!];
      for (const ctrl of atHome) spreads.push(checkMove(a, ctrl.get(k)!, STILL, floor));
      for (const ctrl of there) spreads.push(checkMove(b, ctrl.get(k)!, STILL, floor));
      const { tol, skip } = controlTolerance(spreads, floor);
      const r = checkMove(a, b, m, tol, { skip });
      if (MEASURE) console.log(c.name, k, "move", JSON.stringify(r.worst), "ctrl", JSON.stringify(spreads.at(-1)!.worst), "skip", [...skip].join("|"), r.failures.join("; "));
      assert.deepEqual(r.failures, [], `${c.name} at step ${k}`);
    }
  });
}

// ---- the commands themselves ---------------------------------------------------------------------

/** A free cube of eight nodes and its twelve edges plus diagonals, moving, in empty space. */
function cube(): CommandBatch {
  const b = new CommandBatch();
  for (let k = 0; k < 8; k++) b.addNode(k & 1 ? 1 : 0, 5 + (k & 2 ? 1 : 0), k & 4 ? 1 : 0, 1, 0.05);
  const bit = (k: number, m: number): number => ((k & m) !== 0 ? 1 : 0);
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      const rest = Math.hypot(bit(i, 1) - bit(j, 1), bit(i, 2) - bit(j, 2), bit(i, 4) - bit(j, 4));
      b.addBeam(i, j, { rest, compliance: 1e-6, damping: 0, yieldStrain: 1, breakStrain: 1 });
    }
  }
  return b;
}

test("15.7: refusals return 0 and change nothing; the staging ends with its step", () => {
  const w = new World(core);
  assert.equal(w.apply(cube()).rejected, 0);
  const h0 = w.stateHash;
  const b = new CommandBatch();
  b.moveVessel(0, [0, 0, 0], MOVE_KEEP); // nothing staged
  b.setMove([NaN, 0, 0], [0, 0, 0]); // not finite
  b.setMove([0, 0, 0], [Math.PI * 1.001, 0, 0]); // above pi (exactly pi is accepted since ABI 36)
  const r = w.apply(b);
  assert.deepEqual(Array.from(r.results), [0, 0, 0]);
  assert.equal(r.rejected, 0, "a refusal is a result of 0, not a rejected record");
  assert.equal(w.stateHash, h0, "a world that only saw refusals hashes as before");
  const ok = new CommandBatch();
  ok.setMove([1, 2, 3], [0, 0, 0]);
  ok.moveVessel(99, [0, 0, 0], MOVE_KEEP); // no such node
  ok.moveVessel(0, [0, 0, 0], 3); // no such mode
  ok.moveVessel(0, [0, Infinity, 0], MOVE_KEEP); // pivot not finite
  ok.moveVessel(0, [0, 0, 0], MOVE_KEEP);
  ok.moveVessel(3, [0, 0, 0], MOVE_KEEP); // the same vessel again
  assert.deepEqual(Array.from(w.apply(ok).results), [1, 0, 0, 0, 1, 0]);
  const p = w.positions();
  assert.deepEqual([p[0], p[1], p[2]], [1, 7, 3], "a pure shift is exact");
  w.step();
  const late = new CommandBatch();
  late.moveVessel(0, [0, 0, 0], MOVE_KEEP);
  assert.deepEqual(Array.from(w.apply(late).results), [0], "the staging ended with the step");
  w.free();
});

test("15.7: the velocity modes (rotate, zero, keep) on a spinning cube", () => {
  const rot: [number, number, number] = [0, Math.PI / 2, 0];
  const after = (mode: number): Float64Array => {
    const w = new World(core);
    const b = cube();
    b.addForce(7, 600, 0, 0);
    assert.equal(w.apply(b).rejected, 0);
    w.step();
    const p0 = w.positions().slice();
    const mv = new CommandBatch();
    mv.sendMove([0, 0, 0], rot, [{ node: 0, pivot: [0.5, 5.5, 0.5], mode }]);
    assert.deepEqual(Array.from(w.apply(mv).results), [1, 1]);
    const p1 = w.positions().slice();
    w.step();
    const p2 = w.positions().slice();
    w.free();
    // Velocity after the move, by difference over the next step, less gravity's share.
    const v = new Float64Array(24);
    for (let i = 0; i < 24; i++) v[i] = (p2[i]! - p1[i]!) * 60 + (i % 3 === 1 ? 9.81 / 60 : 0);
    void p0;
    return v;
  };
  const rotate = after(MOVE_ROTATE);
  const zero = after(MOVE_ZERO);
  const keep = after(MOVE_KEEP);
  // Momentum (unit masses): kept is +x, turned by 90° about y is -z, zeroed is nothing.
  const sum = (v: Float64Array, k: number): number => [0, 1, 2, 3, 4, 5, 6, 7].reduce((s, i) => s + v[3 * i + k]!, 0);
  assert.ok(Math.abs(sum(keep, 0) - 10) < 0.1 && Math.abs(sum(keep, 2)) < 0.1, `kept ${sum(keep, 0)}, ${sum(keep, 2)}`);
  assert.ok(Math.abs(sum(rotate, 2) + 10) < 0.1 && Math.abs(sum(rotate, 0)) < 0.1, `turned ${sum(rotate, 0)}, ${sum(rotate, 2)}`);
  assert.ok(Math.abs(sum(zero, 0)) < 0.1 && Math.abs(sum(zero, 2)) < 0.1, `zeroed ${sum(zero, 0)}, ${sum(zero, 2)}`);
});

// ---- K9: deterministic and recorded --------------------------------------------------------------

/** The teleport recording: the leg hopper moved nearby at step 200 (a shift: its ground is mixed), run to 450. */
const TELEPORT_FIXTURE = new URL("./fixtures/teleport-legs.rcrd", import.meta.url);
const TELEPORT_STEPS = 450;
const TELEPORT_AT = 200;

function recordTeleport(threads: number): { bytes: Uint8Array; hash: bigint } {
  const scene = fromRecording("mech-legs.rcrd");
  const m = turnable(scene) ? NEAR_TURNED : NEAR;
  void threads;
  const w = new World(core);
  const rec = new Recorder(w, 30);
  assert.equal(rec.setup(CommandBatch.fromBytes(scene.setup)).rejected, 0);
  for (let s = 0; s < TELEPORT_STEPS; s++) {
    const list = scene.at(s);
    let b = list ? CommandBatch.fromBytes(list.slice()) : new CommandBatch();
    if (s >= TELEPORT_AT) b = rebuildAt(b, m);
    if (s === TELEPORT_AT) {
      const g = rebuildAt(groundOf(scene.setup), m);
      // The hopper is one vessel: one staged move, one vessel move, after the ground.
      const all = new Uint8Array(g.bytes.length + b.bytes.length);
      all.set(g.bytes, 0);
      all.set(b.bytes, g.bytes.length);
      b = CommandBatch.fromBytes(all);
      b.sendMove(m.shift, m.rot, [{ node: 0, pivot: m.pivot, mode: MOVE_ROTATE }]);
    }
    rec.step(b);
  }
  const r = rec.finish();
  w.free();
  return { bytes: encodeRecording(r), hash: r.finalHash };
}

// WebAssembly runs one thread; the native replay on 1, 2 and 8 threads in any task order is
// core/tests/teleport.rs, on these same bytes, so one hash covers both.
test("15.7 K9: the teleport recording replays to its hash in WebAssembly", () => {
  const made = recordTeleport(1);
  if (process.env.TELEPORT_RECORD === "1" || !existsSync(TELEPORT_FIXTURE)) writeFileSync(TELEPORT_FIXTURE, made.bytes);
  const fixed = new Uint8Array(readFileSync(TELEPORT_FIXTURE));
  assert.deepEqual(made.bytes, fixed, "recording the move again gives the committed bytes");
  const rec = decodeRecording(fixed);
  assert.equal(new DataView(fixed.buffer, fixed.byteOffset).getUint32(8, true), ABI_VERSION);
  const r = replayRecording(() => new World(core), rec);
  assert.ok(r.ok, JSON.stringify(r.mismatch));
  assert.equal(r.hash, rec.finalHash);
});
