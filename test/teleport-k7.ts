/**
 * Plan 015, phase 15.8: the K7 matrix, shared by `teleport-k7-near.test.ts` and
 * `teleport-k7-far.test.ts` (one file per place, so they run side by side). Not a test file itself.
 *
 * For each part type and place, the three velocity modes and there and back:
 * - rotate: right after the move the craft equals its arithmetic move within the rounding bound;
 *   after steps it stays within ten times the largest control spread at both places of the run
 *   at home (15.7's rule).
 * - zero: the same against the run at home stopped in place at the same step (a still move, mode zero).
 * - keep: under a pure shift the same run as rotate to the bit (the velocities have nothing to
 *   turn); under a turned move the craft keeps its world velocities, a different run by design, so
 *   it is checked right after the move and for no yield, break or lock lost beyond home's.
 * - there and back in one step: every node back within two ulps of the destination's spacing.
 * Controls nearby are the runs nudged by the rounding bound (15.7). Far away (1,000 km) they are the
 * scene built at the destination from step 0 with one-ulp nudges at that distance, compared seed
 * against seed (15.4's rule for the far hopper, used for every part).
 */
import assert from "node:assert/strict";
import { MOVE_KEEP, MOVE_ROTATE, MOVE_ZERO } from "../src/commands.ts";
import { EVENT_BREAK, EVENT_JOINT_BROKEN, EVENT_YIELD } from "../src/core.ts";
import { type CheckResult, checkMove, controlTolerance, instantTolerance, type Move, type MoveState, movedState, ulp } from "../src/teleport-check.ts";
import { heartbeat } from "./progress.ts";
import { checkRecording, FAR, MEASURE, NEAR, NEAR_TURNED, type Part, run, type RunResult, STILL, turnable } from "./teleport-lib.ts";

export type Place = "near" | "far";

const close = (r: RunResult): RunResult => {
  r.t.world.free();
  return r;
};

/** Yields, breaks and broken locks after `from`, as kind:index strings. */
function damage(r: RunResult, from: bigint): string[] {
  return r.t.events.filter((e) => e.step > from && [EVENT_YIELD, EVENT_BREAK, EVENT_JOINT_BROKEN].includes(e.kind)).map((e) => `${e.kind}:${e.index}`);
}

/** The largest coordinate of the live nodes of a state. */
function reach(s: MoveState): number {
  let x = 0;
  for (const v of s.pos) if (Number.isFinite(v)) x = Math.max(x, Math.abs(v));
  return x;
}

/**
 * Judges `moved` against `ref` moved by `m` at every checkpoint, with the spreads of the controls;
 * the checks over their tolerance are added to `out` as "label at step k: …".
 */
function judge(
  label: string, cps: readonly number[], m: Move, floor: ReturnType<typeof instantTolerance>,
  ref: RunResult, moved: RunResult, homeCtrl: RunResult[], thereCtrl: RunResult[], pairwise: boolean, out: string[],
): number {
  let worstPos = 0;
  for (const k of cps) {
    const spreads: CheckResult[] = [];
    const [a, b] = [ref.states.get(k)!, moved.states.get(k)!];
    for (const c of homeCtrl) spreads.push(checkMove(a, c.states.get(k)!, STILL, floor));
    if (pairwise) {
      for (let i = 1; i < thereCtrl.length; i++) spreads.push(checkMove(thereCtrl[0]!.states.get(k)!, thereCtrl[i]!.states.get(k)!, STILL, floor));
    } else {
      for (const c of thereCtrl) spreads.push(checkMove(b, c.states.get(k)!, STILL, floor));
    }
    const { tol, skip } = controlTolerance(spreads, floor);
    const r = checkMove(a, b, m, tol, { skip });
    worstPos = Math.max(worstPos, r.worst["node position"] ?? 0);
    if (MEASURE) console.log(label, k, "move", JSON.stringify(r.worst), "tol.pos", tol.pos, "skip", [...skip].join("|"), r.failures.join("; "));
    for (const f of r.failures) out.push(`${label} at step ${k}: ${f}`);
  }
  return worstPos;
}

/**
 * The K7 checks of a part at a place. Everything but the control-spread rule is asserted here; the
 * rule's breaches (after steps, against ten times the largest control spread) are returned, so the
 * caller asserts them in a test of their own and a breach at scale is reported as a result.
 */
export function k7(part: Part, place: Place): string[] {
  const scene = part.scene();
  const turned = place === "near" && turnable(scene);
  const m = place === "far" ? FAR : turned ? NEAR_TURNED : NEAR;
  const { moveAt: at, checkpoints: cps } = part;
  const label = `${part.key} ${place}`;
  const one = (mv: Move, mode: number, opts = {}): RunResult => {
    heartbeat();
    return close(run(part.scene(), [{ at, m: mv, mode }], cps, opts));
  };

  // ---- rotate -------------------------------------------------------------------------------------
  const home = close(run(part.scene(), [], cps));
  const moved = one(m, MOVE_ROTATE);
  const i0 = moved.instants[0]!;
  const floor = instantTolerance(i0.before, m);
  const r0 = checkMove(i0.before, i0.after, m, floor, { mode: "rotate" });
  assert.deepEqual(r0.failures, [], `${label} rotate, right after the move`);
  if (part.key === "dock") assert.equal(i0.vessels, 1, "the docked pair moves as one vessel");
  // Controls: nudges of the rounding bound at home; at the destination, the moved run nudged (near)
  // or the scene built there from step 0 with one-ulp nudges at that distance, seed against seed (far).
  const destUlp = ulp(reach(movedState(i0.before, m)));
  const seeds = Array.from({ length: place === "near" ? (part.controls ?? 2) : 2 }, (_, seed) => seed);
  const homeCtrl = seeds.map((seed) => {
    heartbeat();
    return close(run(part.scene(), [], cps, { jitter: floor.pos, seed }));
  });
  const thereCtrl = place === "near"
    ? seeds.map((seed) => one(m, MOVE_ROTATE, { jitter: floor.pos, seed }))
    : [0, 1, 2].map((seed) => {
        heartbeat();
        return close(run(part.scene(), [], cps, { buildAt: FAR, jitter: destUlp, seed }));
      });
  const spread: string[] = [];
  const rotWorst = judge(`${label} rotate`, cps, m, floor, home, moved, homeCtrl, thereCtrl, place === "far", spread);

  // ---- keep ---------------------------------------------------------------------------------------
  const keep = one(m, MOVE_KEEP);
  const k0 = keep.instants[0]!;
  assert.deepEqual(checkMove(k0.before, k0.after, m, floor, { mode: "keep" }).failures, [], `${label} keep, right after the move`);
  let keepNote: string;
  if (!turned) {
    assert.equal(keep.t.world.stateHash, moved.t.world.stateHash, `${label}: keep is rotate to the bit under a pure shift`);
    keepNote = "keep = rotate (hash)";
  } else {
    const extra = damage(keep, BigInt(at)).filter((e) => !damage(home, BigInt(at)).includes(e));
    assert.deepEqual(extra, [], `${label} keep: no yield, break or lock lost beyond home's`);
    const k = cps.at(-1)!;
    const r = checkMove(home.states.get(k)!, keep.states.get(k)!, m, floor);
    keepNote = `keep (turned, velocities not turned) at ${k}: pos ${(r.worst["node position"] ?? 0).toExponential(2)} m from home moved`;
  }

  // ---- zero ---------------------------------------------------------------------------------------
  const ref = one(STILL, MOVE_ZERO);
  const zero = one(m, MOVE_ZERO);
  const z0 = zero.instants[0]!;
  assert.deepEqual(checkMove(z0.before, z0.after, m, floor, { mode: "zero" }).failures, [], `${label} zero, right after the move`);
  const refCtrl = seeds.map((seed) => one(STILL, MOVE_ZERO, { jitter: floor.pos, seed }));
  const zeroCtrl = place === "near"
    ? seeds.map((seed) => one(m, MOVE_ZERO, { jitter: floor.pos, seed }))
    : [0, 1, 2].map((seed) => one(STILL, MOVE_ZERO, { buildAt: FAR, jitter: destUlp, seed }));
  const zeroWorst = judge(`${label} zero`, cps, m, floor, ref, zero, refCtrl, zeroCtrl, place === "far", spread);

  // ---- there and back -----------------------------------------------------------------------------
  // Each coordinate back within two ulps of its value at the destination (a shift is exact there and
  // back but for one rounding at the destination); a turned move rounds in the turn as well, so it
  // is held to twice the rounding bound of one move.
  const back = close(run(part.scene(), [{ at, m, mode: MOVE_ROTATE, back: true }], [at]));
  const b0 = back.instants[0]!;
  const dest = movedState(b0.before, m).pos;
  let backGap = 0;
  let worstUlps = 0;
  for (let i = 0; i < b0.before.pos.length; i++) {
    const d = Math.abs(b0.after.pos[i]! - b0.before.pos[i]!);
    backGap = Math.max(backGap, d);
    worstUlps = Math.max(worstUlps, d / ulp(Math.abs(dest[i]!)));
  }
  console.log(
    `${label}: ${turned ? "turned" : "shift"}, ${i0.vessels} vessel(s); rotate worst ${rotWorst.toExponential(2)} m, zero worst ${zeroWorst.toExponential(2)} m;`,
    `${keepNote}; there and back ${backGap.toExponential(2)} m = ${worstUlps.toFixed(2)} ulps at the destination (spacing up to ${destUlp.toExponential(2)})`,
  );
  if (turned) assert.ok(backGap <= 2 * floor.pos, `${label}: there and back ${backGap} m over twice the rounding bound ${floor.pos}`);
  else assert.ok(worstUlps <= 2, `${label}: there and back ${backGap} m, ${worstUlps} ulps of the destination's spacing`);
  if (spread.length) console.log(`${label}: control-spread rule breached: ${spread.join("; ")}`);
  return spread;
}

/**
 * K9 for a part: one run with every velocity mode, recorded at ABI 33 for the native replay on 1, 2
 * and 8 threads: the near move (turned where the ground allows) in rotate mode, with the ground
 * re-sent there; 30 steps later a far there and back in keep mode, 30 later another in zero mode;
 * then 90 steps more. (The far move with its ground is checked in WebAssembly above; re-sending a
 * terrain once more per move would double the file.)
 */
export function k7Recording(part: Part): void {
  const m = turnable(part.scene()) ? NEAR_TURNED : NEAR;
  const at = part.moveAt;
  const moves = [
    { at, m, mode: MOVE_ROTATE },
    { at: at + 30, m: FAR, mode: MOVE_KEEP, back: true },
    { at: at + 60, m: FAR, mode: MOVE_ZERO, back: true },
  ];
  const r = run(part.scene(), moves, [at + 150]);
  try {
    checkRecording(`teleport-k7-${part.key}.rcrd`, r.t);
  } finally {
    r.t.world.free();
  }
}
