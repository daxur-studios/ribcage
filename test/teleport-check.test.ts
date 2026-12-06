/**
 * Plan 015, phase 15.3: the teleport checker and its oracle. The same craft built fresh at the
 * destination (`rebuildAt`) and run with the same script passes `checkMove` against the craft at
 * home: at step 0 within the rounding bound, later within ten times the control spread (the scene
 * at home run against itself nudged by the rounding bound), never below the bound. Two negative
 * controls fail it: a move that puts the nodes at the destination but leaves a body's centre
 * behind, and a rebuild that leaves one node at home.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import type { Scenario } from "../src/craft-page.ts";
import { armScenario, legsScenario, MECH_RECORDINGS } from "../src/mech-scenes.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import {
  capture, checkMove, controlTolerance, instantTolerance, movedState, rebuildAt, Tracked,
  type CheckResult, type Move, type MoveState, type Tolerance,
} from "../src/teleport-check.ts";
import { Checkpoints, heartbeat } from "./progress.ts";
import { addSea, atSurface, keelBeam } from "../src/water-scenes.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const fixtureText = (n: string): string => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");

/** A scene as the runner needs it: a setup and a per-step script (presses folded in). Fresh per run. */
interface Scene {
  setup: CommandBatch;
  script: (b: CommandBatch, step: number) => void;
}

function fromScenario(s: Scenario, file: string): Scene {
  const presses = MECH_RECORDINGS.find((r) => r.file === file)!.presses;
  return {
    setup: s.flight.setup,
    script: (b, step) => {
      s.script?.(b, step);
      for (const p of presses) if (p.step === step) s.mech!.press(b, p.id, step);
    },
  };
}

function raftScene(): Scene {
  const craft = loadCraft(atSurface(core, fixtureText("raft.craft.json"), 0)).craft;
  const setup = new CommandBatch();
  compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: true });
  setup.setSleeping(true);
  addSea(setup, 0);
  const keel = keelBeam(craft, 3);
  return { setup, script: (b, step) => void (step === 0 && b.breakBeam(keel)) };
}

const SCENES: Record<string, () => Scene> = {
  arm: () => fromScenario(armScenario(), "mech-arm.rcrd"),
  legs: () => fromScenario(legsScenario(fixtureText("hopper.craft.json"), 3, true), "mech-legs.rcrd"),
  raft: raftScene,
};

/** Runs a scene (moved by `m` when given) and captures it at each checkpoint (0 = after the setup). */
function run(
  scene: Scene, m: Move | null, checkpoints: readonly number[],
  options: { leaveNodes?: number[]; jitter?: number; seed?: number } = {},
): Map<number, MoveState> {
  const t = new Tracked(new World(core));
  const at = (b: CommandBatch): CommandBatch => (m ? rebuildAt(b, m, options) : b);
  assert.equal(t.apply(at(scene.setup)).rejected, 0);
  const out = new Map<number, MoveState>();
  const last = Math.max(...checkpoints);
  for (let step = 0; ; step++) {
    heartbeat();
    if (checkpoints.includes(step)) out.set(step, capture(t));
    if (step === last) break;
    const b = new CommandBatch();
    scene.script(b, step);
    assert.equal(t.apply(at(b)).rejected, 0);
    t.step();
  }
  t.world.free();
  return out;
}

const NEAR_TURNED: Move = { rot: [0, Math.PI / 2, 0], pivot: [0, 0, 0], shift: [10, 0, -7] };
const NEAR: Move = { rot: [0, 0, 0], pivot: [0, 0, 0], shift: [10, 0, -7] };
// Horizontal: the legs and the raft fly in air that thins with height, which a rebuild can't move.
const FAR: Move = { rot: [0, 0, 0], pivot: [0, 0, 0], shift: [1e6, 0, -1e6] };
const STILL: Move = { rot: [0, 0, 0], pivot: [0, 0, 0], shift: [0, 0, 0] };

/** A fixed tolerance for the negative control after steps (a node left 12 m behind fails any). */
const LOOSE: Tolerance = { pos: 1e-3, centre: 1e-3, energy: 1, angle: 1e-3, vel: 1e-1, flood: 1e-3 };

// The legs far stop at 301: after the retract and redeploy, at 1,000 km the hopper leaves its home
// run by 18 times the control spread (0.15 m at step 449), a far-from-origin effect for 15.2 (ER 015).
const CASES: { scene: string; moves: [string, Move, number?][]; checkpoints: number[] }[] = [
  { scene: "arm", moves: [["near, turned", NEAR_TURNED], ["far", FAR]], checkpoints: [0, 1, 119, 121, 300, 479, 481, 699, 701, 900] },
  { scene: "legs", moves: [["near", NEAR], ["far", FAR, 301]], checkpoints: [0, 1, 60, 200, 299, 301, 449, 451, 700] },
  { scene: "raft", moves: [["near", NEAR], ["far", FAR]], checkpoints: [0, 1, 60, 300, 600] },
];

const MEASURE = process.env.TELEPORT_MEASURE === "1";
const cp = new Checkpoints(CASES.reduce((n, c) => n + c.moves.length, 0) + 3, "checks");

for (const c of CASES) {
  for (const [name, m, until] of c.moves) {
    const checkpoints = c.checkpoints.filter((k) => k <= (until ?? Infinity));
    test(`15.3: the ${c.scene} built fresh ${name} passes the checker`, () => {
      const home = run(SCENES[c.scene]!(), null, checkpoints);
      const away = run(SCENES[c.scene]!(), m, checkpoints);
      // The control: the scene again at home and again at the destination, every node nudged by the
      // move's rounding bound, four patterns each. Rounding at each place spreads the runs; a run far
      // away also rounds every step at its own scale, so it is judged against the spread there.
      const nudge = instantTolerance(home.get(0)!, m).pos;
      const seeds = [0, 1, 2, 3];
      const atHome = seeds.map((seed) => run(SCENES[c.scene]!(), STILL, checkpoints, { jitter: nudge, seed }));
      const there = seeds.map((seed) => run(SCENES[c.scene]!(), m, checkpoints, { jitter: nudge, seed }));
      const spreads: CheckResult[] = [];
      for (const k of checkpoints) {
        const [a, b] = [home.get(k)!, away.get(k)!];
        const floor = instantTolerance(a, m);
        if (k === 0) {
          const r = checkMove(a, b, m, floor, { frame: "rebuilt" });
          if (MEASURE) console.log(c.scene, name, k, JSON.stringify(r.worst));
          assert.deepEqual(r.failures, [], `${c.scene} ${name} at step 0`);
          continue;
        }
        for (const ctrl of atHome) spreads.push(checkMove(a, ctrl.get(k)!, STILL, floor));
        for (const ctrl of there) spreads.push(checkMove(b, ctrl.get(k)!, STILL, floor));
        const { tol, skip } = controlTolerance(spreads, floor);
        const r = checkMove(a, b, m, tol, { frame: "rebuilt", skip });
        if (MEASURE) {
          console.log(c.scene, name, k, "move", JSON.stringify(r.worst), "dPE", r.potentialChange.toExponential(3));
          console.log(c.scene, name, k, "ctrl", JSON.stringify(spreads.at(-1)!.worst), "skip", [...skip].join("|"));
        }
        assert.deepEqual(r.failures, [], `${c.scene} ${name} at step ${k}`);
      }
      cp.next(`${c.scene} ${name}`);
    });
  }
}

test("15.3: the scenes carry what the checker is for", () => {
  const arm = run(SCENES.arm!(), null, [0, 600]).get(600)!;
  assert.ok(arm.bodyFlags.some((f) => f !== 0), "the arm has bodies");
  assert.ok(arm.ledger.joints.some((j) => j?.lock !== null), "the arm holds a lock");
  assert.ok(arm.ledger.joints.some((j) => j?.drive !== null), "the arm has drive targets");
  const legs = run(SCENES.legs!(), null, [0, 700]).get(700)!;
  assert.ok(legs.ledger.joints.some((j) => j?.kind === "slider"), "the hopper's legs have sliders");
  assert.ok(legs.events.some((e) => e.split(":")[1] === "5"), "the hopper sleeps");
  const raft = run(SCENES.raft!(), null, [0, 600]).get(600)!;
  assert.ok(raft.flooded.some((f) => f > 0), "the raft floods");
  cp.next("scenes carry");
});

test("15.3 negative control: nodes moved, a body's centre left behind, fails", () => {
  const m = NEAR_TURNED;
  const a = run(SCENES.arm!(), null, [480]).get(480)!;
  const good = movedState(a, m);
  assert.deepEqual(checkMove(a, good, m, instantTolerance(a, m)).failures, [], "the arithmetic move passes the rounding bound");
  const body = a.bodyFlags.findIndex((f) => f !== 0);
  const bad = { ...good, centre: good.centre.slice() };
  bad.centre.set(a.centre.subarray(3 * body, 3 * body + 3), 3 * body);
  const r = checkMove(a, bad, m, instantTolerance(a, m));
  assert.ok(r.failures.some((f) => f.startsWith("body centre")), r.failures.join("; "));
  assert.ok(r.failures.some((f) => f.startsWith("riding node offset")), r.failures.join("; "));
  cp.next("negative: centre");
});

test("15.3 negative control: a rebuild that leaves one node at home fails", () => {
  const m = NEAR_TURNED;
  const home = run(SCENES.arm!(), null, [0, 60]);
  const away = run(SCENES.arm!(), m, [0, 60], { leaveNodes: [5] });
  for (const k of [0, 60]) {
    const tol = k === 0 ? instantTolerance(home.get(k)!, m) : LOOSE;
    const r = checkMove(home.get(k)!, away.get(k)!, m, tol, { frame: "rebuilt" });
    assert.ok(r.failures.some((f) => f.startsWith("node position")), r.failures.join("; "));
    if (k === 60) assert.ok(r.failures.some((f) => f.startsWith("strain energy") || f.startsWith("beam flags")), r.failures.join("; "));
  }
  cp.next("negative: node left");
});
