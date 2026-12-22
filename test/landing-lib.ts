/**
 * Shared support for `landing.test.ts`, `landing-scatter-3.test.ts` and `landing-scatter-7.test.ts`
 * (Plan 027: split so the two 30-spot scatter sweeps run side by side with the pad, rough and hop tests).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_BREAK, EVENT_FREEZE, EVENT_YIELD } from "../src/core.ts";
import type { Flight } from "../src/flight.ts";
import { joinedLegs, lostLegs, partNodes, tiltDegrees } from "../src/landing.ts";
import { heightAt } from "../src/terrain.ts";
import { World } from "../src/world.ts";
import { heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
export const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");

export async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

/** Steps a drop is run for: 20 s. Touchdown is within the first second, so the last 2 s are 17 to 19 s after it. */
export const STEPS = 1200;
/** "At rest": no body node faster than this, in metres per second, in the rest window. */
export const REST_SPEED = 0.25;

export interface Landing {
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
export function watch(core: Core, flight: Flight, steps: number, commands?: (batch: CommandBatch, step: number) => void, untilAsleep = false): Landing {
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
export function safetyBands(label: string, r: Landing): void {
  const radius = 0.05; // every node of the hopper has this radius
  assert.ok(r.deepest < radius + 0.01, `${label}: a node went ${r.deepest.toFixed(3)} m below the ground`);
  assert.ok(r.fastest < 100, `${label}: a node reached ${r.fastest.toFixed(1)} m/s (clamped nodes would sit at 1000)`);
  assert.equal(r.freezes, 0, `${label}: an island froze`);
}

/** The safety checks and the rest window: the checks every chosen run must pass. */
export function commonBands(label: string, r: Landing, unbrokenAtRest: boolean, restSpeed = REST_SPEED): void {
  safetyBands(label, r);
  assert.ok(r.touchStep > 0 && r.touchStep + 900 <= r.steps - 120, `${label}: touchdown at step ${r.touchStep}, so the rest window (the last 2 s) starts under 15 s after it`);
  assert.ok(r.bodyRest < restSpeed, `${label}: the body still moves at ${r.bodyRest.toFixed(2)} m/s at the end`);
  if (unbrokenAtRest) assert.ok(r.legRest < restSpeed, `${label}: a leg still moves at ${r.legRest.toFixed(2)} m/s at the end`);
}
