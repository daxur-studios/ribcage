import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_BREAK, EVENT_FREEZE, EVENT_YIELD } from "../src/core.ts";
import type { Flight } from "../src/flight.ts";
import {
  HOP_STEPS,
  PAD,
  ROUGH_SPOTS,
  centreOf,
  hopCommands,
  joinedLegs,
  lostLegs,
  partNodes,
  prepareDrop,
  prepareHop,
  scatterSpots,
  tiltDegrees,
  type Spot,
} from "../src/landing.ts";
import { decodeRecording, encodeRecording, Recorder, replayRecording } from "../src/recording.ts";
import { heightAt } from "../src/terrain.ts";
import { World } from "../src/world.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
const FIXTURE = new URL("./fixtures/hard-landing.rcrd", import.meta.url);
/** The same hop with the engine and pod rigid (plan 005, phase 5.4), recorded on purpose. */
const RIGID_FIXTURE = new URL("./fixtures/hard-landing-rigid.rcrd", import.meta.url);
/** Re-recorded with sleeping on, the flight default from plan 005, phase 5.9 (was 0x5a1c383b76d89ea6 sleeping off), and again in phase 5.10: leg 0 cut off becomes vessel 1 and, torn, no longer sleeps (was 0xa08c8113b3a581c7). */
/** The rigid hop with the air on (phase 6.3; the fixture was re-recorded). */
/** Re-recorded for the shared push on hard ground, the cure for ER 008's 8.8 walk (was 0xa02f999facc4da08). */
const RIGID_HOP_HASH = 0x6d3680249960f548n;
/** The rigid hop with `aero: false`: the phase 5.10 hash, kept as the regression for "no air changes nothing". */
const RIGID_HOP_NO_AIR_HASH = 0xc494b461cf57c8a5n;

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

/** Steps a drop is run for: 20 s. Touchdown is within the first second, so the last 2 s are 17 to 19 s after it. */
const STEPS = 1200;
/** "At rest": no body node faster than this, in metres per second, in the rest window. */
const REST_SPEED = 0.25;

interface Landing {
  touchStep: number;
  steps: number;
  yields: number;
  broken: Set<number>;
  freezes: number;
  /** Deepest a node's surface went below the ground, in metres (negative when never below). */
  deepest: number;
  /** Fastest any node moved in the whole run, m/s. */
  fastest: number;
  /** Fastest body node (tank, pod, engine) and fastest leg node in the rest window, m/s. */
  bodyRest: number;
  legRest: number;
  tilt: number;
  /** Legs still connected to the pod (the walk), and legs lost (cut off, or a crush bay of under three members). */
  legs: boolean[];
  lost: boolean[];
  final: Float64Array;
}

/** Runs a world from `flight.setup` for `steps` steps with `commands` per step, and reads the landing off it. */
function watch(core: Core, flight: Flight, steps: number, commands?: (batch: CommandBatch, step: number) => void, untilAsleep = false): Landing {
  const craft = flight.loaded.craft;
  const world = new World(core);
  world.apply(flight.setup);
  const body = new Set([...partNodes(craft, "tank"), ...partNodes(craft, "pod"), ...partNodes(craft, "engine")]);
  const out: Landing = { touchStep: -1, steps, yields: 0, broken: new Set(), freezes: 0, deepest: -Infinity, fastest: 0, bodyRest: 0, legRest: 0, tilt: 0, legs: [], lost: [], final: new Float64Array(0) };
  let prev = world.positions().slice();
  const restFrom = steps - 120;
  for (let s = 0; s < steps; s++) {
    const batch = new CommandBatch();
    commands?.(batch, s);
    world.apply(batch);
    world.step();
    heartbeat((s + 1) / 60);
    for (const e of world.events()) {
      if (e.kind === EVENT_YIELD) out.yields++;
      else if (e.kind === EVENT_BREAK) out.broken.add(e.index);
      else if (e.kind === EVENT_FREEZE) out.freezes++;
    }
    const p = world.positions();
    let low = Infinity;
    for (const [i, n] of craft.nodes.entries()) {
      const d = heightAt(flight.field, p[3 * i]!, p[3 * i + 2]!) - (p[3 * i + 1]! - n.radius);
      if (d > out.deepest) out.deepest = d;
      const c = -d;
      if (c < low) low = c;
      const v = Math.hypot(p[3 * i]! - prev[3 * i]!, p[3 * i + 1]! - prev[3 * i + 1]!, p[3 * i + 2]! - prev[3 * i + 2]!) * 60;
      if (v > out.fastest) out.fastest = v;
      if (s >= restFrom) {
        if (body.has(i)) out.bodyRest = Math.max(out.bodyRest, v);
        else out.legRest = Math.max(out.legRest, v);
      }
    }
    if (out.touchStep < 0 && s > 20 && low < 0.002) out.touchStep = s;
    prev = p.slice();
    // Plan 027 phase 23.3: with `untilAsleep`, end the run once every segment is asleep. A sleeping craft
    // does not move, break, yield or freeze until something wakes it, and nothing does in a drop, so the
    // rest of the run would add nothing: no events, rest speeds of 0, the same final positions. `steps`
    // stays the nominal length, so the rest-window checks read the same. LANDING_FULL=1 runs every step.
    if (untilAsleep && !process.env.LANDING_FULL && s > 20) {
      const asleep = world.sleep().asleep;
      if (asleep.length > 0 && asleep.every((a) => a === 1)) break;
    }
  }
  out.final = world.positions().slice();
  out.tilt = tiltDegrees(craft, out.final);
  out.legs = joinedLegs(craft, out.broken);
  out.lost = lostLegs(craft, out.broken);
  world.free();
  return out;
}

/** The safety checks every run must pass, whatever the speed or spot: no sinking, no clamped node, no frozen island. */
function safetyBands(label: string, r: Landing): void {
  const radius = 0.05; // every node of the hopper has this radius
  assert.ok(r.deepest < radius + 0.01, `${label}: a node went ${r.deepest.toFixed(3)} m below the ground`);
  assert.ok(r.fastest < 100, `${label}: a node reached ${r.fastest.toFixed(1)} m/s (clamped nodes would sit at 1000)`);
  assert.equal(r.freezes, 0, `${label}: an island froze`);
}

/** The safety checks and the rest window: the checks every chosen run must pass. */
function commonBands(label: string, r: Landing, unbrokenAtRest: boolean, restSpeed = REST_SPEED): void {
  safetyBands(label, r);
  assert.ok(r.touchStep > 0 && r.touchStep + 900 <= r.steps - 120, `${label}: touchdown at step ${r.touchStep}, so the rest window (the last 2 s) starts under 15 s after it`);
  assert.ok(r.bodyRest < restSpeed, `${label}: the body still moves at ${r.bodyRest.toFixed(2)} m/s at the end`);
  if (unbrokenAtRest) assert.ok(r.legRest < restSpeed, `${label}: a leg still moves at ${r.legRest.toFixed(2)} m/s at the end`);
}

test("the hopper stands 20 s on the pad without a single yield", async () => {
  const core = await loadCore();
  const r = watch(core, prepareDrop(HOPPER, PAD, 0), STEPS, undefined, true);
  assert.equal(r.yields, 0);
  assert.equal(r.broken.size, 0);
  assert.ok(r.tilt < 15, `tilt ${r.tilt}`);
  assert.ok(r.bodyRest < 0.01 && r.legRest < 0.01, `still moving: ${r.bodyRest}, ${r.legRest}`);
  assert.ok(r.deepest < 0.06);
});

test("a 2 m/s touchdown on the pad yields nothing", async () => {
  const core = await loadCore();
  const r = watch(core, prepareDrop(HOPPER, PAD, 2), STEPS, undefined, true);
  assert.equal(r.yields, 0);
  assert.equal(r.broken.size, 0);
  assert.ok(r.tilt < 15, `tilt ${r.tilt}`);
  commonBands("2 m/s pad", r, true);
});

for (const spot of [PAD, ...ROUGH_SPOTS] as Spot[]) {
  test(`a 3 m/s touchdown at ${spot.name} breaks nothing and the craft stands`, async () => {
    const core = await loadCore();
    const r = watch(core, prepareDrop(HOPPER, spot, 3), STEPS, undefined, true);
    assert.equal(r.broken.size, 0, `${r.broken.size} beams broke`);
    assert.deepEqual(r.legs, [true, true, true, true]);
    assert.ok(r.tilt < 15, `tilt ${r.tilt.toFixed(1)}°`);
    commonBands(`3 m/s ${spot.name}`, r, true);
  });
}

test("a 7 m/s touchdown on the five rough spots loses a leg and tips the craft over, on at least four of five", async (t) => {
  const core = await loadCore();
  let snapped = 0;
  const cp = new Checkpoints(ROUGH_SPOTS.length, "rough spots");
  for (const spot of ROUGH_SPOTS) {
    const r = watch(core, prepareDrop(HOPPER, spot, 7), STEPS, undefined, true);
    cp.next(spot.name);
    const lost = r.lost.filter((l) => l).length;
    const tipped = r.tilt > 60;
    t.diagnostic(`${spot.name}: lost ${r.lost.map((l) => (l ? 1 : 0)).join("")} joined ${r.legs.map((j) => (j ? 1 : 0)).join("")} tilt ${r.tilt.toFixed(0)}° broken ${r.broken.size} yields ${r.yields}`);
    if (lost > 0 && tipped) snapped++;
    commonBands(`7 m/s ${spot.name}`, r, false);
  }
  assert.ok(snapped >= 4, `a leg was lost and the craft tipped on ${snapped} of 5 spots`);
});

test("the rest window with the air on: the creep ER 004 noted is not air's job", async (t) => {
  // ER 004 expected drag to close the creep of the rough 3 m/s runs. Measured here, air on against
  // air off, at the end of the run (the last 2 s, 20 s after the drop).
  const core = await loadCore();
  let worstOn = 0;
  let worstOff = 0;
  const cp = new Checkpoints(1 + ROUGH_SPOTS.length, "spots, air on");
  const restOn: number[] = [];
  const restOff: number[] = [];
  for (const spot of [PAD, ...ROUGH_SPOTS] as Spot[]) {
    const off = watch(core, prepareDrop(HOPPER, spot, 3, undefined, { aero: false }), STEPS);
    const on = watch(core, prepareDrop(HOPPER, spot, 3), STEPS);
    cp.next(spot.name);
    t.diagnostic(`3 m/s ${spot.name}: body ${off.bodyRest.toFixed(4)} -> ${on.bodyRest.toFixed(4)} m/s, legs ${off.legRest.toFixed(4)} -> ${on.legRest.toFixed(4)} m/s (air off -> on)`);
    worstOn = Math.max(worstOn, on.bodyRest, on.legRest);
    worstOff = Math.max(worstOff, off.bodyRest, off.legRest);
    restOn.push(Math.max(on.bodyRest, on.legRest));
    restOff.push(Math.max(off.bodyRest, off.legRest));
    commonBands(`3 m/s ${spot.name} with air`, on, true);
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  t.diagnostic(`worst rest speed: ${worstOff.toFixed(4)} m/s without air, ${worstOn.toFixed(4)} m/s with it; median ${median(restOff).toFixed(4)} -> ${median(restOn).toFixed(4)} m/s`);
  // Air does not close it: the creep with the air on is at least a third of the one without, spot for
  // spot at the median. Plan 013: not the worst spot, since rough-e with the air off now slips once at
  // 19 to 20 s inside the window (0.415 m/s, at rest by 24 s; ER 013), a one-run max, not a creep.
  assert.ok(median(restOn) >= median(restOff) / 3, `air closed the creep after all: ${median(restOff)} -> ${median(restOn)}`);
});

/** How many unchosen spots (`scatterSpots`) the claims below are read on. */
const SCATTER = 30;

test("on 30 unchosen spots a 3 m/s touchdown is nearly always clean", async (t) => {
  const core = await loadCore();
  let clean = 0;
  const cp = new Checkpoints(SCATTER, "unchosen spots");
  for (const spot of scatterSpots(SCATTER)) {
    const r = watch(core, prepareDrop(HOPPER, spot, 3), STEPS, undefined, true);
    cp.next(spot.name);
    if (r.broken.size === 0 && r.tilt < 15) clean++;
    safetyBands(`3 m/s ${spot.name}`, r);
  }
  t.diagnostic(`3 m/s: ${clean} of ${SCATTER} clean (nothing broken, tilt under 15°)`);
  assert.ok(clean >= 24, `only ${clean} of ${SCATTER} unchosen spots are clean at 3 m/s`);
});

test("on 30 unchosen spots a 7 m/s touchdown usually loses a leg", async (t) => {
  const core = await loadCore();
  let lostOne = 0;
  let tipped = 0;
  const cp = new Checkpoints(SCATTER, "unchosen spots");
  for (const spot of scatterSpots(SCATTER)) {
    const r = watch(core, prepareDrop(HOPPER, spot, 7), STEPS, undefined, true);
    cp.next(spot.name);
    if (r.lost.some((l) => l)) lostOne++;
    if (r.tilt > 60) tipped++;
    safetyBands(`7 m/s ${spot.name}`, r);
  }
  t.diagnostic(`7 m/s: a leg lost on ${lostOne} of ${SCATTER}, craft tipped on ${tipped}`);
  assert.ok(lostOne >= 22, `a leg was lost on only ${lostOne} of ${SCATTER} unchosen spots at 7 m/s`);
});

/**
 * The rest band of the 7 m/s pad case only. With every leg crushed the craft stands on the
 * engine's bottom ring and eight feet and keeps a small bounded wobble: the pod peaks at 0.18 m/s
 * all-live and 0.29 m/s with the engine and pod rigid, flat from 40 s to 120 s (ER 005, phase 5.4).
 */
const PAD_7_REST_SPEED = 0.5;

test("a 7 m/s touchdown on the flat pad: recorded, not required", async (t) => {
  const core = await loadCore();
  for (const rigid of [true, false]) {
    const r = watch(core, prepareDrop(HOPPER, PAD, 7, undefined, { rigid }), STEPS);
    t.diagnostic(`pad at 7 m/s, ${rigid ? "rigid" : "all-live"}: legs ${r.legs.map((j) => (j ? 1 : 0)).join("")} tilt ${r.tilt.toFixed(0)}° broken ${r.broken.size} yields ${r.yields} body at rest ${r.bodyRest.toFixed(2)} m/s`);
    commonBands(`7 m/s pad ${rigid ? "rigid" : "all-live"}`, r, false, PAD_7_REST_SPEED);
  }
});

/** Records the scripted hop for `HOP_STEPS` steps, and what happened to the craft. */
type Hop = { bytes: Uint8Array; hash: bigint; landing: Landing };
/** The hop is a pure function of (rigid, aero): the five tests that need it share one run each (Plan 027, 23.4). Readers must not change the result. */
const hopRuns = new Map<string, Hop>();
function recordHop(core: Core, rigid = true, aero = rigid): Hop {
  const key = `${rigid}/${aero}`;
  const cached = hopRuns.get(key);
  if (cached) return cached;
  const run = recordHopOnce(core, rigid, aero);
  hopRuns.set(key, run);
  return run;
}
function recordHopOnce(core: Core, rigid: boolean, aero: boolean): Hop {
  const hop = prepareHop(HOPPER, { rigid, aero });
  const landing = watch(core, hop.flight, HOP_STEPS, (b, s) => hopCommands(b, hop, s));
  const world = new World(core);
  const recorder = new Recorder(world);
  assert.equal(recorder.setup(hop.flight.setup).rejected, 0);
  for (let s = 0; s < HOP_STEPS; s++) {
    const cmds = new CommandBatch();
    hopCommands(cmds, hop, s);
    recorder.step(cmds);
  }
  const rec = recorder.finish();
  const hash = world.stateHash;
  world.free();
  return { bytes: encodeRecording(rec), hash, landing };
}

for (const rigid of [true, false]) {
  test(`the scripted hop (${rigid ? "rigid" : "all-live"}) lands hard in the rough, loses a leg, and tips the craft over`, async () => {
    const core = await loadCore();
    const { landing: r } = recordHop(core, rigid);
    assert.ok(r.lost.some((l) => l), `no leg was lost (lost ${r.lost.join(",")})`);
    assert.ok(r.tilt > 60, `tilt ${r.tilt.toFixed(0)}°`);
    commonBands("hop", r, false);
    const tank = centreOf(r.final, partNodes(prepareHop(HOPPER).flight.loaded.craft, "tank"));
    assert.ok(tank[0] > 7.5, `it came down at x ${tank[0].toFixed(1)}, short of the rough area`);
  });
}

test("the committed all-live hard landing replays to its hash, and recording it again gives the same file", async () => {
  const core = await loadCore();
  const { bytes: fresh, hash } = recordHop(core, false);
  if (process.env.RIBCAGE_UPDATE_FIXTURE) writeFileSync(FIXTURE, fresh);
  assert.ok(existsSync(FIXTURE), "fixture missing: run once with RIBCAGE_UPDATE_FIXTURE=1");
  const stored = new Uint8Array(readFileSync(FIXTURE));
  assert.ok(stored.byteLength < 150 * 1024, `the fixture is ${stored.byteLength} bytes, over the 150 KB budget`);
  const result = replayRecording(() => new World(core), decodeRecording(stored));
  assert.equal(result.ok, true);
  assert.equal(result.steps, HOP_STEPS);
  assert.equal(result.hash, hash);
  // Same bytes except the ABI field: the stored file was made at ABI 4, before the segment
  // commands (ABI 5 only added command kinds), and replaying it above is the real check.
  const atStoredAbi = fresh.slice();
  atStoredAbi.set(stored.subarray(8, 12), 8);
  assert.deepEqual(atStoredAbi, stored);
});

test("the rigid hop with the air off still ends on the phase 5.10 hash", async () => {
  const core = await loadCore();
  const { hash } = recordHop(core, true, false);
  assert.equal(hash, RIGID_HOP_NO_AIR_HASH);
});

test("the committed rigid hard landing replays to its hash, and recording it again gives the same file", async () => {
  const core = await loadCore();
  const { bytes: fresh, hash } = recordHop(core, true);
  // Recorded on purpose (plan 005, phase 5.4; again with sleeping on in 5.9, and for the split in 5.10): run once with
  // RIBCAGE_UPDATE_RIGID_FIXTURE=1.
  if (process.env.RIBCAGE_UPDATE_RIGID_FIXTURE) writeFileSync(RIGID_FIXTURE, fresh);
  assert.ok(existsSync(RIGID_FIXTURE), "fixture missing: run once with RIBCAGE_UPDATE_RIGID_FIXTURE=1");
  const stored = new Uint8Array(readFileSync(RIGID_FIXTURE));
  assert.ok(stored.byteLength < 150 * 1024, `the fixture is ${stored.byteLength} bytes, over the 150 KB budget`);
  assert.equal(hash, RIGID_HOP_HASH, "the rigid hop's final hash");
  const result = replayRecording(() => new World(core), decodeRecording(stored));
  assert.equal(result.ok, true);
  assert.equal(result.steps, HOP_STEPS);
  assert.equal(result.hash, RIGID_HOP_HASH);
  // Same bytes except the ABI field: the stored file was made at ABI 10 (re-recorded in phase 5.10);
  // ABI 11 and 12 only added command kinds and a segment flag (6.3 re-recorded it with the air on), and replaying it above is the real check.
  const atStoredAbi = fresh.slice();
  atStoredAbi.set(stored.subarray(8, 12), 8);
  assert.deepEqual(atStoredAbi, stored);
});
