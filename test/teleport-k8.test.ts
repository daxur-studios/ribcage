/**
 * Plan 015, phase 15.8: K8's hard cases of the teleport command, each with an ABI 33 recording
 * (`teleport-k8-*.rcrd`) replayed here in WebAssembly and natively on 1, 2 and 8 threads by
 * `core/tests/teleport_matrix.rs`.
 *
 * - A group: the catch tower and the booster it holds are two vessels; moved together in one step
 *   the booster stays caught for 60 s, nearby (turned) and far; the tower moved alone drops it.
 * - Split: a docked pair moves as one vessel; with its dock beams cut in the move's own batch, moving
 *   one tank leaves the other to the bit, and so does moving one piece of a crashed lander.
 * - Sleep: a sleeping craft stays asleep when moved with its velocities zeroed, and sleeps as it
 *   would have when they are kept.
 * - Overlap: moved into another craft or into the ground, the overlap resolves at the recovery cap
 *   with no explosion.
 * - Contact after a move: a tank moved over a stack begins contact, pairs and islands as one dropped
 *   there fresh.
 * - The far hopper (15.4's rule): `teleport-k7-far.test.ts` judges every part far away against the
 *   spread of the scene built at the destination with one-ulp nudges there.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { collisionScenario, DROP_GAP, STACK_DROP_STEP, TANK_HEIGHT } from "../src/collision-page.ts";
import { CommandBatch, MOVE_KEEP, MOVE_ROTATE, MOVE_ZERO } from "../src/commands.ts";
import { EVENT_BREAK, EVENT_CONTACT_BEGAN, EVENT_JOINT_BROKEN, EVENT_YIELD } from "../src/core.ts";
import { decodeRecording } from "../src/recording.ts";
import { instantTolerance, type Move, type MoveState, STEP_DT } from "../src/teleport-check.ts";
import { Checkpoints, heartbeat } from "./progress.ts";
import { checkRecording, dockScene, FAR, fixture, fixtureText, fromRecording, liveNodes, NEAR, NEAR_TURNED, run, type RunResult, type Scene, STILL } from "./teleport-lib.ts";

const cp = new Checkpoints(11, "cases");

const free = (r: RunResult): RunResult => {
  r.t.world.free();
  return r;
};
const damage = (r: RunResult, from: number): number =>
  r.t.events.filter((e) => e.step > BigInt(from) && [EVENT_YIELD, EVENT_BREAK, EVENT_JOINT_BROKEN].includes(e.kind)).length;

/** The nodes of a state in the vessel of `node`, and the rest. */
function split(s: MoveState, node: number): { mine: number[]; rest: number[] } {
  const v = s.nodeVessel[node]!;
  const mine: number[] = [];
  const rest: number[] = [];
  for (let i = 0; i < s.nodeVessel.length; i++) {
    if (s.nodeVessel[i] === 0xffffffff) continue;
    (s.nodeVessel[i] === v ? mine : rest).push(i);
  }
  return { mine, rest };
}

/** Asserts the nodes `rest` did not move at all and `mine` moved by `m` within the rounding bound. */
function onlyThese(label: string, before: MoveState, after: MoveState, mine: readonly number[], rest: readonly number[], m: Move): void {
  for (const i of rest) for (let c = 0; c < 3; c++) assert.equal(after.pos[3 * i + c], before.pos[3 * i + c], `${label}: node ${i} not moved stays to the bit`);
  const delta = instantTolerance(before, m).pos;
  let worst = 0;
  for (const i of mine) {
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(after.pos[3 * i + c]! - before.pos[3 * i + c]! - m.shift[c]!));
  }
  assert.ok(worst <= delta, `${label}: moved nodes ${worst} m off the shift (bound ${delta})`);
  console.log(`${label}: ${mine.length} nodes moved (worst ${worst.toExponential(2)} m off), ${rest.length} left to the bit`);
}

// ---- a group: the catch tower and its booster ---------------------------------------------------

/** The catch tower's recording to its 'open' press (600): drop at 60, booster released at ~249, then held. */
function catchScene(): Scene {
  const r = decodeRecording(fixture("mech-catch.rcrd"));
  return { setup: r.lists[0]!, at: (s) => (s < 600 ? r.lists[s + 1] : undefined) };
}
const CATCH_MOVE = 400;
const CATCH_END = CATCH_MOVE + 3600;
const BOOSTER = { node0: 88, nodes: 46 };

/** The booster's mean height over the tower's node 0, metres. */
function hang(s: MoveState): number {
  let y = 0;
  for (let i = 0; i < BOOSTER.nodes; i++) y += s.pos[3 * (BOOSTER.node0 + i) + 1]!;
  return y / BOOSTER.nodes - s.pos[1]!;
}

heartbeat();
const catchHome = free(run(catchScene(), [], [CATCH_MOVE, CATCH_END]));

test("K8 group: the catch tower's booster is its own vessel, caught", () => {
  const s = catchHome.states.get(CATCH_MOVE)!;
  assert.equal(s.pos.length / 3, BOOSTER.node0 + BOOSTER.nodes, "the booster is the last 46 nodes");
  assert.notEqual(s.nodeVessel[0], s.nodeVessel[BOOSTER.node0], "tower and booster are two vessels");
  assert.ok(Math.abs(hang(catchHome.states.get(CATCH_END)!) - hang(s)) < 0.05, "at home the booster stays caught for 60 s");
  cp.next("catch tower");
});

for (const [name, m, file] of [["nearby, turned", NEAR_TURNED, "teleport-k8-catch-group.rcrd"], ["far", FAR, "teleport-k8-catch-far.rcrd"]] as const) {
  test(`K8 group ${name}: tower and booster moved in one step, the booster stays caught for 60 s`, () => {
    heartbeat();
    const r = run(catchScene(), [{ at: CATCH_MOVE, m, mode: MOVE_ROTATE }], [CATCH_MOVE, CATCH_END]);
    try {
      assert.equal(r.instants[0]!.vessels, 2, "two vessels moved");
      const drift = hang(r.states.get(CATCH_END)!) - hang(catchHome.states.get(CATCH_END)!);
      console.log(`catch group ${name}: booster's height over the tower after 60 s ${drift.toExponential(2)} m from home's; ${damage(r, CATCH_MOVE)} yields or breaks`);
      assert.ok(Math.abs(drift) < 0.05, `the booster stays caught (${drift} m from home)`);
      assert.equal(damage(r, CATCH_MOVE), damage(catchHome, CATCH_MOVE), "no yield or break beyond home's");
      checkRecording(file, r.t);
    } finally {
      r.t.world.free();
    }
    cp.next(`group ${name}`);
  });
}

test("K8 group: the tower moved alone drops the booster", () => {
  heartbeat();
  const r = run(catchScene(), [{ at: CATCH_MOVE, m: NEAR, mode: MOVE_ROTATE, only: [0] }], [CATCH_MOVE, CATCH_MOVE + 1, CATCH_END]);
  try {
    const i = r.instants[0]!;
    assert.equal(i.vessels, 1);
    const { mine, rest } = split(i.before, 0);
    onlyThese("catch tower alone", i.before, i.after, mine, rest, NEAR);
    const fell = hang(r.states.get(CATCH_MOVE)!) - hang(r.states.get(CATCH_END)!) - NEAR.shift[1];
    console.log(`catch tower alone: the booster fell ${fell.toFixed(1)} m in 60 s`);
    assert.ok(fell > 5, `the booster falls (${fell} m)`);
    checkRecording("teleport-k8-catch-alone.rcrd", r.t);
  } finally {
    r.t.world.free();
  }
  cp.next("tower alone");
});

// ---- split ---------------------------------------------------------------------------------------

const TANK_B = 16;

test("K8 split: a docked pair moves as one vessel; cut in the move's batch, one tank moves alone", () => {
  heartbeat();
  const at = 120;
  const whole = free(run(dockScene(), [{ at, m: NEAR, mode: MOVE_ROTATE, only: [TANK_B] }], [at]));
  const w = whole.instants[0]!;
  assert.equal(w.vessels, 1);
  const joined = split(w.before, TANK_B);
  assert.equal(joined.rest.length, 0, "docked: tank b's vessel is both tanks");
  onlyThese("docked pair", w.before, w.after, joined.mine, [], NEAR);

  const cut = (world: { beamCount: number }): CommandBatch => {
    const b = new CommandBatch();
    for (let k = world.beamCount - 8; k < world.beamCount; k++) b.breakBeam(k);
    return b;
  };
  const r = run(dockScene(), [{ at, m: NEAR, mode: MOVE_ROTATE, only: [TANK_B], first: cut }], [at, at + 60]);
  try {
    const i = r.instants[0]!;
    const { mine, rest } = split(i.after, TANK_B);
    assert.deepEqual(mine, Array.from({ length: 16 }, (_, k) => TANK_B + k), "tank b alone is its vessel after the cut");
    onlyThese("undocked in the move's batch", i.before, i.after, mine, rest, NEAR);
    assert.equal(damage(r, at), 0, "no yield or break after");
    checkRecording("teleport-k8-dock-split.rcrd", r.t);
  } finally {
    r.t.world.free();
  }
  cp.next("docked pair");
});

const LANDING_AT = 600;
/** A node of the crashed lander outside node 0's vessel (the lander splits on landing). */
function landingPiece(): number {
  const s = free(run(fromRecording("hard-landing-rigid.rcrd"), [], [LANDING_AT])).states.get(LANDING_AT)!;
  const vessels = new Set([...s.nodeVessel].filter((v) => v !== 0xffffffff));
  assert.equal(vessels.size, 3, "the crashed lander is three pieces");
  return s.nodeVessel.findIndex((v) => v !== 0xffffffff && v !== s.nodeVessel[0]);
}
heartbeat();
const PIECE = landingPiece();

test("K8 split: one piece of the crashed lander moves, the others stay to the bit", () => {
  heartbeat();
  const r = run(fromRecording("hard-landing-rigid.rcrd"), [{ at: LANDING_AT, m: NEAR, mode: MOVE_ZERO, only: [PIECE] }], [LANDING_AT, LANDING_AT + 60]);
  try {
    const i = r.instants[0]!;
    assert.equal(i.vessels, 1);
    const { mine, rest } = split(i.before, PIECE);
    onlyThese("lander piece", i.before, i.after, mine, rest, NEAR);
    checkRecording("teleport-k8-landing-split.rcrd", r.t);
  } finally {
    r.t.world.free();
  }
  cp.next("lander piece");
});

// ---- sleep ---------------------------------------------------------------------------------------

const asleep = (s: MoveState): number[] => [...s.asleep].flatMap((a, i) => (a ? [i] : []));

for (const [scene, at, label] of [[() => fromRecording("mech-legs.rcrd"), 200, "leg hopper"], [() => fromRecording("hard-landing-rigid.rcrd"), LANDING_AT, "crashed lander"]] as const) {
  test(`K8 sleep: the ${label} moved asleep stays asleep (zero) or sleeps as at home (keep)`, () => {
    heartbeat();
    const home = free(run(scene(), [], [at, at + 1, at + 30]));
    const before = asleep(home.states.get(at)!);
    assert.ok(before.length > 0, `some of the ${label} is asleep at ${at}`);
    for (const mode of [MOVE_ZERO, MOVE_KEEP]) {
      heartbeat();
      const r = run(scene(), [{ at, m: NEAR, mode }], [at, at + 1, at + 30]);
      try {
        const i = r.instants[0]!;
        assert.deepEqual(asleep(i.after), before, `${label}: the move keeps the asleep set`);
        const next = asleep(r.states.get(at + 1)!);
        if (mode === MOVE_KEEP) {
          // A shift with the velocities kept is the run at home, moved.
          assert.deepEqual(next, asleep(home.states.get(at + 1)!), `${label} keep: asleep as at home a step later`);
          assert.deepEqual(asleep(r.states.get(at + 30)!), asleep(home.states.get(at + 30)!), `${label} keep: and 30 steps later`);
        } else {
          for (const s of before) assert.ok(next.includes(s), `${label} zero: segment ${s} still asleep a step later`);
        }
        console.log(`sleep ${label} ${mode === MOVE_ZERO ? "zero" : "keep"}: asleep ${before.length} before, ${asleep(i.after).length} after the move, ${next.length} a step later, ${asleep(r.states.get(at + 30)!).length} at +30 (home ${asleep(home.states.get(at + 30)!).length})`);
        if (mode === MOVE_ZERO && label === "leg hopper") checkRecording("teleport-k8-legs-sleep.rcrd", r.t);
      } finally {
        r.t.world.free();
      }
    }
    cp.next(`sleep ${label}`);
  });
}

// ---- overlap -------------------------------------------------------------------------------------

/** The stack: tank a on rock, tank b dropped on it at step 10 (both live, 16 nodes each). */
function stackScene(): Scene {
  const s = collisionScenario("stack", fixtureText("hopper.craft.json"));
  return { setup: s.flight.setup.bytes.slice(), at: (step) => s.collide!.stepBytes(step) };
}

/** The fastest node speed (by difference) over a run's probe, m/s; and the steps it was seen at.
 * `nodes` limits it to those nodes (all live nodes when left out). */
function fastest(nodes?: readonly number[]): { probe: (step: number, t: RunResult["t"]) => void; worst: { v: number; step: number } } {
  const worst = { v: 0, step: -1 };
  return {
    worst,
    probe: (step, t) => {
      if (!t.prev) return;
      const p = t.world.positions();
      for (const i of nodes ?? liveNodes(t.world)) {
        const v = Math.hypot(p[3 * i]! - t.prev[3 * i]!, p[3 * i + 1]! - t.prev[3 * i + 1]!, p[3 * i + 2]! - t.prev[3 * i + 2]!) / STEP_DT;
        if (v > worst.v) [worst.v, worst.step] = [v, step];
      }
    },
  };
}

const lowest = (s: MoveState, nodes: readonly number[]): number => Math.min(...nodes.map((i) => s.pos[3 * i + 1]!));
const highest = (s: MoveState, nodes: readonly number[]): number => Math.max(...nodes.map((i) => s.pos[3 * i + 1]!));
const TANK_A = Array.from({ length: 16 }, (_, k) => k);
const TANK_B_NODES = Array.from({ length: 16 }, (_, k) => TANK_B + k);
const OVERLAP_AT = 200;
/** The recovery speed of craft against craft and against the ground (`DEFAULT_CRAFT_RECOVERY`, `RECOVERY_SPEED`), m/s. */
const RECOVERY = 2;

/**
 * Steps after the move that cover the separation itself: 0.9 m at the 2 m/s cap is 27 substeps'
 * worth at 60 steps a second only if pushed straight up, but the walls meet at an angle and tank b
 * is out of tank a's walls within about 12 steps; after that it slides and falls, which is not recovery.
 */
const RESOLVE_STEPS = 15;

test("K8 overlap: a tank moved 0.9 m into the one below separates at the recovery cap, no explosion", () => {
  heartbeat();
  const f = fastest();
  const later = fastest();
  const m: Move = { ...STILL, shift: [0, -0.9, 0] };
  const r = run(stackScene(), [{ at: OVERLAP_AT, m, mode: MOVE_ZERO, only: [TANK_B] }], [OVERLAP_AT, OVERLAP_AT + RESOLVE_STEPS, OVERLAP_AT + 300], {
    probe: (s, t) => {
      if (s > OVERLAP_AT && s <= OVERLAP_AT + RESOLVE_STEPS) f.probe(s, t);
      else if (s > OVERLAP_AT) later.probe(s, t);
    },
  });
  try {
    const end = r.states.get(OVERLAP_AT + 300)!;
    // Found by 15.8: tank b comes out level but not centred (the overlap is resolved along each
    // pair's normal, and the walls of the two tanks meet at an angle), so it slides off tank a and
    // lands on the rock beside it; the fall, not the recovery, is the run's fastest motion.
    console.log(`overlap craft: fastest node ${f.worst.v.toFixed(3)} m/s in the ${RESOLVE_STEPS} steps after the move (step ${f.worst.step}), later (the fall) ${later.worst.v.toFixed(3)} m/s at step ${later.worst.step}, tank b's bottom at ${lowest(end, TANK_B_NODES).toFixed(3)} m after 300 steps; ${damage(r, OVERLAP_AT)} yields or breaks`);
    assert.ok(f.worst.v < 1.5 * RECOVERY, `no explosion: fastest node ${f.worst.v} m/s while the overlap resolves`);
    assert.equal(damage(r, OVERLAP_AT), 0, "no yield or break");
    checkRecording("teleport-k8-overlap-craft.rcrd", r.t);
  } finally {
    r.t.world.free();
  }
  cp.next("overlap craft");
});

/**
 * Found by 15.8, fixed by 15.13: overlap with the ground made by a move was drained once per contact
 * touching a node (the node's own and each beam midpoint beside it), so a tank moved into the rock
 * left it at 2.3 to 11 m/s and a stack moved in launched its top tank. Each contact's drain now
 * reads its overlap at the substep's start, so the cap holds per end. A tank alone moved down is
 * logged (tank b falls onto it, so it is not judged); the stack moved together is judged.
 */
const GROUND_MARGIN = 1.5;
/** A craft struck by the one coming out (tank b, on top) may leave at up to (1 + e) times the
 * striking speed for a restitution e of at most 1; the elastic tanks measure e about 0.6. */
const STRUCK_MARGIN = 2;
/** Tank a's bottom after 300 steps may sit this far from where it sits at home, m. */
const HOME_TOLERANCE = 0.01;

test("K8 overlap: the stack moved 0.3 m into the rock comes out at the recovery cap, no explosion", () => {
  for (const depth of [0.02, 0.05, 0.3]) {
    heartbeat();
    const g = fastest();
    const a = run(stackScene(), [{ at: OVERLAP_AT, m: { ...STILL, shift: [0, -depth, 0] }, mode: MOVE_ZERO, only: [0] }], [OVERLAP_AT + 120], { probe: (s, t) => s > OVERLAP_AT && g.probe(s, t) });
    console.log(`overlap ground, tank a alone ${depth} m in: fastest node ${g.worst.v.toFixed(3)} m/s at step ${g.worst.step}; ${damage(a, OVERLAP_AT)} yields or breaks`);
    a.t.world.free();
  }
  heartbeat();
  const home = free(run(stackScene(), [], [OVERLAP_AT + 300]));
  const f = fastest();
  const fa = fastest(TANK_A);
  let top = -Infinity;
  const m: Move = { ...STILL, shift: [0, -0.3, 0] };
  const r = run(stackScene(), [{ at: OVERLAP_AT, m, mode: MOVE_ZERO, only: [0, TANK_B] }], [OVERLAP_AT, OVERLAP_AT + 300], {
    probe: (s, t) => {
      if (s <= OVERLAP_AT) return;
      f.probe(s, t);
      fa.probe(s, t);
      const p = t.world.positions();
      for (const i of TANK_B_NODES) top = Math.max(top, p[3 * i + 1]!);
    },
  });
  try {
    assert.equal(r.instants[0]!.vessels, 2);
    checkRecording("teleport-k8-overlap-ground.rcrd", r.t);
    const [a, b] = [lowest(r.states.get(OVERLAP_AT + 300)!, TANK_A), lowest(home.states.get(OVERLAP_AT + 300)!, TANK_A)];
    console.log(`overlap ground, the stack 0.3 m in: fastest node ${f.worst.v.toFixed(3)} m/s at step ${f.worst.step}, tank a's ${fa.worst.v.toFixed(3)} m/s at step ${fa.worst.step}; tank b's highest node ${top.toFixed(2)} m; after 300 steps tank a's bottom at ${a.toFixed(4)} m (home ${b.toFixed(4)}); ${damage(r, OVERLAP_AT)} yields or breaks`);
    assert.ok(fa.worst.v < GROUND_MARGIN * RECOVERY, `tank a out at the cap: fastest node ${fa.worst.v} m/s against ${GROUND_MARGIN} x the ${RECOVERY} m/s cap`);
    assert.ok(f.worst.v < STRUCK_MARGIN * RECOVERY, `no explosion: fastest node ${f.worst.v} m/s against ${STRUCK_MARGIN} x the ${RECOVERY} m/s cap`);
    assert.equal(damage(r, OVERLAP_AT), 0, "no yield or break");
    assert.ok(Math.abs(a - b) < HOME_TOLERANCE, `tank a's bottom ${a} m after 300 steps, home ${b} m`);
  } finally {
    r.t.world.free();
  }
  cp.next("overlap ground");
});

// ---- contact after a move ------------------------------------------------------------------------

test("K8 contact: a tank moved over the stack begins contact, pairs and islands as one dropped there fresh", () => {
  const SIDE = 3;
  const beside = (): Scene => {
    const s = collisionScenario("stack", fixtureText("hopper.craft.json"));
    const drop = s.collide!.dropTank(SIDE, 0, 0);
    return { setup: s.flight.setup.bytes.slice(), at: (step) => (step === STACK_DROP_STEP ? drop : undefined) };
  };
  const m: Move = { ...STILL, shift: [-SIDE, TANK_HEIGHT + DROP_GAP, 0] };
  const SPAN = 120;
  const fresh = free(run(stackScene(), [], Array.from({ length: SPAN }, (_, k) => STACK_DROP_STEP + 1 + k)));
  const r = run(beside(), [{ at: OVERLAP_AT, m, mode: MOVE_ZERO, only: [TANK_B] }], Array.from({ length: SPAN }, (_, k) => OVERLAP_AT + k));
  try {
    const began = (x: RunResult, from: number): number => Number(x.t.events.find((e) => e.kind === EVENT_CONTACT_BEGAN && e.step > BigInt(from))?.step ?? -1n) - from;
    const [kf, km] = [began(fresh, STACK_DROP_STEP), began(r, OVERLAP_AT)];
    assert.ok(kf > 0 && km > 0, `both begin contact (fresh ${kf}, moved ${km} steps after)`);
    // Ten steps into the contact: the same vessels, the same vessel pairs touching, and the node pairs compared.
    const at = Math.min(kf, km) + 10;
    const [sf, sm] = [fresh.states.get(STACK_DROP_STEP + at)!, r.states.get(OVERLAP_AT + at)!];
    const islands = (s: MoveState): string => [...new Set([...s.nodeVessel].filter((v) => v !== 0xffffffff))].length.toString();
    const kinds = (s: MoveState): string => [...new Set(s.pairs.key.map((k) => k.split(":")[0]))].sort().join(",");
    const [kfSet, kmSet] = [new Set(sf.pairs.key), new Set(sm.pairs.key)];
    const shared = [...kfSet].filter((k) => kmSet.has(k)).length;
    console.log(`contact: began ${kf} steps after the fresh drop, ${km} after the move; at +${at} pairs ${kfSet.size} fresh, ${kmSet.size} moved, ${shared} shared; vessels ${islands(sf)} and ${islands(sm)}; pair kinds ${kinds(sf)} / ${kinds(sm)}`);
    assert.ok(Math.abs(kf - km) <= 1, `contact begins at the same step after (fresh ${kf}, moved ${km})`);
    assert.equal(islands(sm), islands(sf), "the same vessels");
    assert.equal(kinds(sm), kinds(sf), "the same kinds of pairs");
    checkRecording("teleport-k8-contact.rcrd", r.t);
  } finally {
    r.t.world.free();
  }
  cp.next("contact");
});
