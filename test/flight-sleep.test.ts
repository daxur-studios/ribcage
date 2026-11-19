/**
 * Plan 006, phase 6.7: air does not wake, flight does not sleep. The hopper asleep on the pad in a
 * 20 m/s wind stays asleep unless its estimate passes the wake level (the jump trigger never fires
 * on air); the hopper launched at about 30 m/s wakes on leaving the pad and no segment sleeps until
 * it is back in contact; a craft falling through air from height (an air start in a crosswind)
 * has no wake or sleep in flight, where without air it would sleep; the tall rocket on its clamp
 * never counts as flying and still sleeps into one body. Every switch keeps momentum and spin to
 * 1e-12. Wakes and sleeps per second per scenario are printed as diagnostics and logged in ER 006.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_SLEEP, EVENT_WAKE, WAKE_ESTIMATE, WAKE_FLIGHT, WAKE_FORCE, WAKE_NEIGHBOUR, type SwitchCheck } from "../src/core.ts";
import type { Flight } from "../src/flight.ts";
import { clearance, dropHeight, PAD, prepareDrop } from "../src/landing.ts";
import { AIR_RHO0, AIR_SCALE_HEIGHT, AIR_SOUND_SPEED } from "../src/parts/aero.ts";
import { prepareTallRocket, STAND_STEPS, THRUST_STEP, KNOCK_STEP } from "../src/tall-rocket.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
const ROCKET = readFileSync(new URL("./fixtures/tall-rocket.craft.json", import.meta.url), "utf8");
const G = 9.81;
const STEP = 1 / 60;

let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

interface Switch {
  step: number;
  segment: number;
  reason: number;
}

/** A world stepped by hand, collecting wakes, sleeps and switch passes. */
class Run {
  readonly world: World;
  readonly flight: Flight;
  readonly mass: number;
  readonly nodeMass: number[];
  readonly wakes: Switch[] = [];
  readonly sleeps: Switch[] = [];
  readonly checks: SwitchCheck[] = [];
  step = 0;

  constructor(core: Core, flight: Flight) {
    this.flight = flight;
    this.world = new World(core);
    assert.equal(this.world.apply(flight.setup).rejected, 0);
    this.nodeMass = flight.loaded.craft.nodes.map((n) => n.mass);
    this.mass = this.nodeMass.reduce((a, b) => a + b, 0);
  }

  /** One step with `batch` applied first; returns this step's number. */
  advance(batch?: CommandBatch): number {
    if (batch) assert.equal(this.world.apply(batch).rejected, 0);
    this.world.step();
    for (const e of this.world.events()) {
      if (e.kind === EVENT_WAKE) this.wakes.push({ step: this.step, segment: e.index, reason: e.value });
      if (e.kind === EVENT_SLEEP) this.sleeps.push({ step: this.step, segment: e.index, reason: 0 });
    }
    this.checks.push(...this.world.sleep().checks);
    return this.step++;
  }

  /** Mass-weighted mean height of the craft's nodes. */
  height(): number {
    const p = this.world.positions();
    let y = 0;
    for (let i = 0; i < this.nodeMass.length; i++) y += this.nodeMass[i]! * p[3 * i + 1]!;
    return y / this.mass;
  }

  clearance(): number {
    return clearance(this.flight.loaded.craft, this.world.positions(), this.flight.field);
  }

  asleep(): number {
    return [...this.world.sleep().asleep].filter((a) => a !== 0).length;
  }

  flying(): boolean {
    return [...this.world.sleep().flying].some((f) => f !== 0);
  }

  /** The worst switch errors, relative to the craft's mass at 10 m/s (and 20 m from the origin). */
  worstSwitch() {
    const p = this.mass * 10;
    let dp = 0;
    let dl = 0;
    let sleepUp = -Infinity;
    let wakeChange = 0;
    const e = 0.5 * this.mass * 100;
    for (const c of this.checks) {
      dp = Math.max(dp, Math.hypot(...c.momentumAfter.map((x, i) => x - c.momentumBefore[i]!)) / p);
      dl = Math.max(dl, Math.hypot(...c.spinAfter.map((x, i) => x - c.spinBefore[i]!)) / (p * 20));
      const de = (c.energyAfter - c.energyBefore) / e;
      if (c.kind === 2) sleepUp = Math.max(sleepUp, de);
      else wakeChange = Math.max(wakeChange, Math.abs(de));
    }
    return { dp, dl, sleepUp, wakeChange };
  }

  assertSwitches(name: string): void {
    const w = this.worstSwitch();
    assert.ok(w.dp <= 1e-12, `${name}: momentum off by ${w.dp}`);
    assert.ok(w.dl <= 1e-12, `${name}: spin off by ${w.dl}`);
    assert.ok(w.sleepUp <= 1e-12, `${name}: a sleep added energy (${w.sleepUp})`);
    assert.ok(w.wakeChange <= 1e-12, `${name}: a wake changed energy (${w.wakeChange})`);
  }

  /** Wakes and sleeps per second between two step numbers (inclusive start, exclusive end). */
  rates(from: number, to: number): string {
    const secs = (to - from) / 60;
    const w = this.wakes.filter((s) => s.step >= from && s.step < to).length;
    const s = this.sleeps.filter((x) => x.step >= from && x.step < to).length;
    return `${(w / secs).toFixed(2)} wakes/s, ${(s / secs).toFixed(2)} sleeps/s over ${secs.toFixed(1)} s`;
  }

  free(): void {
    this.world.free();
  }
}

const air = (b: CommandBatch, wind: readonly [number, number, number]) => b.setAir(AIR_RHO0, AIR_SCALE_HEIGHT, wind, AIR_SOUND_SPEED);

/** Stands the hopper on the pad for 10 s (it sleeps whole) and returns the run. */
async function standing(): Promise<Run> {
  const r = new Run(await loadCore(), prepareDrop(HOPPER, PAD, 0));
  for (let s = 0; s < 600; s++) r.advance();
  assert.equal(r.asleep(), 8, "the eight sleepable segments are asleep");
  assert.equal(r.flying(), false);
  return r;
}

test("the hopper asleep on the pad in a 20 m/s wind: the jump trigger never fires on air, and it stays asleep", async (t) => {
  const r = await standing();
  const b = new CommandBatch();
  air(b, [20, 0, 0]);
  const start = r.advance(b);
  for (let s = 0; s < 1200; s++) r.advance();
  const after = r.wakes.filter((w) => w.step >= start);
  const reasons = [...new Set(after.map((w) => w.reason))].join(" ");
  t.diagnostic(`pad, 20 m/s wind for 20 s: ${after.length} wakes (reasons ${reasons || "none"}), ${r.asleep()} asleep at the end; ${r.rates(start, r.step)}; standing before it: ${r.rates(0, start)}`);
  assert.ok(after.every((w) => w.reason !== WAKE_FORCE), "air never trips the force-jump trigger");
  assert.ok(after.every((w) => w.reason !== WAKE_FLIGHT), "a craft on the pad is not in flight");
  assert.ok(after.every((w) => w.reason === WAKE_ESTIMATE || w.reason === WAKE_NEIGHBOUR), "only the estimate may wake it");
  // Measured: the wind's load stays under the wake level, so nothing wakes at all.
  assert.equal(after.length, 0, "it stays asleep");
  assert.equal(r.asleep(), 8);
  assert.equal(r.flying(), false);
  r.assertSwitches("pad in wind");
  r.free();
});

/**
 * The launch: a body force proportional to each node's mass, ramped by half a weight per step (so
 * the force-jump trigger never sees a step over a node's weight) to four weights, held until the
 * craft climbs at 28.5 m/s, ramped down again; about 30 m/s at the end. A force like this loads
 * no beam (every node accelerates alike), so nothing but leaving the pad can wake the craft.
 */
const LAUNCH_K = 4;
const LAUNCH_RAMP = 0.5;

test("the hopper launched at 30 m/s wakes on leaving the pad and no segment sleeps until it is back in contact", async (t) => {
  const r = await standing();
  const launch = r.step;
  let k = 0;
  let up = true;
  let lastY = r.height();
  let vy = 0;
  let firstFlying = -1;
  let maxVy = 0;
  let landed = -1;
  let leftPad = -1;
  for (let s = 0; s < 1200 && landed < 0; s++) {
    if (up && vy >= 28.5) up = false;
    k = up ? Math.min(LAUNCH_K, k + LAUNCH_RAMP) : Math.max(0, k - LAUNCH_RAMP);
    const b = new CommandBatch();
    if (k > 0) for (let i = 0; i < r.nodeMass.length; i++) b.addForce(i, 0, k * r.nodeMass[i]! * G, 0);
    const step = r.advance(b);
    const y = r.height();
    vy = (y - lastY) / STEP;
    lastY = y;
    maxVy = Math.max(maxVy, vy);
    const c = r.clearance();
    if (leftPad < 0 && c > 0.05) leftPad = step;
    if (firstFlying < 0 && r.flying()) firstFlying = step;
    if (firstFlying >= 0 && r.flying()) assert.equal(r.asleep(), 0, `step ${step}: asleep in flight`);
    if (leftPad >= 0 && vy < 0 && c < 0.05) landed = step;
  }
  const flightWakes = r.wakes.filter((w) => w.reason === WAKE_FLIGHT);
  const firstWake = r.wakes.find((w) => w.step >= launch);
  const sleepsAloft = r.sleeps.filter((s) => s.step >= launch && s.step < landed);
  t.diagnostic(
    `launch from step ${launch}: off the pad at ${leftPad}, in flight from ${firstFlying}, peak climb ${maxVy.toFixed(1)} m/s, back in contact at ${landed}; ` +
      `first wake step ${firstWake?.step} reason ${firstWake?.reason}; ${flightWakes.length} flight wakes; sleeps aloft ${sleepsAloft.length}; in flight ${r.rates(firstFlying + 1, landed)}`,
  );
  assert.ok(maxVy > 29 && maxVy < 32, `launched at ${maxVy} m/s`);
  assert.ok(landed > 0, "it came back down");
  assert.ok(firstWake !== undefined && firstWake.reason === WAKE_FLIGHT, "the first wake is the flight wake");
  assert.equal(firstWake!.step, firstFlying, "it wakes on the step it enters flight");
  assert.equal(new Set(flightWakes.map((w) => w.segment)).size, 8, "all eight sleeping segments wake, once");
  assert.equal(flightWakes.length, 8, "once each");
  assert.equal(sleepsAloft.length, 0, "no segment sleeps until it is back in contact");
  assert.equal(r.wakes.filter((w) => w.step > firstFlying && w.step < landed).length, 0, "no wake in flight after the entry");
  r.assertSwitches("launch");
  r.free();
});

test("an air start in a crosswind: no wake and no sleep in flight; without air the same fall sleeps", async (t) => {
  const core = await loadCore();
  const HEIGHT = 1000;
  const STEPS = 600;
  const fall = async (aero: boolean) => {
    const r = new Run(core, prepareDrop(HOPPER, PAD, Math.sqrt(2 * G * HEIGHT), undefined, { aero }));
    assert.ok(dropHeight(Math.sqrt(2 * G * HEIGHT)) > 999);
    if (aero) {
      const b = new CommandBatch();
      air(b, [25, 0, 0]);
      assert.equal(r.world.apply(b).rejected, 0);
    }
    let flyingSteps = 0;
    for (let s = 0; s < STEPS; s++) {
      r.advance();
      if (r.flying()) {
        flyingSteps++;
        assert.equal(r.asleep(), 0, `step ${s}: asleep in flight`);
      }
    }
    assert.ok(r.clearance() > 100, "still well above the ground");
    return { r, flyingSteps };
  };
  const on = await fall(true);
  const off = await fall(false);
  t.diagnostic(`air start, 25 m/s crosswind, ${STEPS / 60} s: in flight ${on.flyingSteps} steps; ${on.r.rates(0, STEPS)}. Without air: ${off.r.rates(0, STEPS)}, ${off.r.asleep()} asleep at the end`);
  assert.equal(on.flyingSteps, STEPS, "in flight from the first step");
  assert.equal(on.r.wakes.length + on.r.sleeps.length, 0, "zero wakes and sleeps per second in flight");
  assert.ok(off.r.sleeps.length > 0, "without air the falling craft would sleep");
  on.r.assertSwitches("air start");
  off.r.assertSwitches("fall without air");
  on.r.free();
  off.r.free();
});

test("the tall rocket on its clamp never counts as flying and still sleeps into one body", async (t) => {
  const rocket = prepareTallRocket(ROCKET, { sleeping: true });
  const r = new Run(await loadCore(), rocket.flight);
  let oneBody = -1;
  let flying = 0;
  for (let s = 0; s < KNOCK_STEP; s++) {
    const b = new CommandBatch();
    if (s === THRUST_STEP) for (let th = 0; th < rocket.flight.thrusterCount; th++) b.setThrottle(th, 1);
    r.advance(b);
    if (r.flying()) flying++;
    const bodies = [...r.world.bodies().flags].filter((f) => f & 1).length;
    if (oneBody < 0 && bodies === 1) oneBody = s;
  }
  t.diagnostic(`tall rocket on the clamp, standing ${STAND_STEPS / 60} s and full thrust ${(KNOCK_STEP - THRUST_STEP) / 60} s: one body from step ${oneBody}; flying steps ${flying}; standing ${r.rates(0, THRUST_STEP)}, thrust ${r.rates(THRUST_STEP, KNOCK_STEP)}`);
  assert.equal(flying, 0, "a clamped rocket is never in flight");
  assert.ok(oneBody >= 0, "the whole stack becomes one body");
  r.assertSwitches("tall rocket");
  r.free();
});
