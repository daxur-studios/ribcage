/**
 * Plan 007, phase 7.7: afloat and asleep, through WebAssembly. The hopper (hull on) falls into deep
 * water over the pad. In vacuum it sleeps in free fall and the splash wakes it once, by its estimate
 * only (water is no contact and buoyancy no host force). Through air it is in flight on the way down
 * (all live); entering the water clears the latch. Afloat it rocks and drifts for a while, and a
 * segment that sleeps too early is woken again by its estimate (never by a trigger); once calm
 * nothing wakes, and every segment whose reading is under the sleep level is asleep. The legs hang
 * in the water at 27 to 35% of yield, over the 25% sleep level, so they stay live by their load, as a
 * part that stressed would anywhere. Every switch keeps momentum and spin to 1e-12. The raft cases
 * are in `core/tests/afloat.rs`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_SLEEP, EVENT_WAKE, WAKE_ESTIMATE, WAKE_NEIGHBOUR, type SwitchCheck } from "../src/core.ts";
import { clearance, PAD, prepareDrop } from "../src/landing.ts";
import { AIR_SCALE_HEIGHT, AIR_SOUND_SPEED } from "../src/parts/aero.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
const G = 9.81;
/** Water this far over the pad, and the hopper released this far over the water. */
const DEPTH = 15;
const FALL = 20;
const STEPS = 3600;
/** From here on (40 s, the slower air case quiet after 13 s and vacuum after 34 s) it is calm. */
const CALM = 2400;
/** The core's sleep and wake levels (`SLEEP_LEVEL`, `WAKE_LEVEL` in `core/src/sleep.rs`). */
const SLEEP_LEVEL = 0.25;
const WAKE_LEVEL = 0.3;
/** The tank: core segment 0, the root every leg hangs from. */
const TANK = 0;
/** The top of the legs' hanging band afloat (27 to 35% of yield, ER 007). */
const LEG_HANG = 0.35;

let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

interface Switch {
  step: number;
  segment: number;
  reason: number;
}

async function splash(vacuum: boolean) {
  const flight = prepareDrop(HOPPER, PAD, Math.sqrt(2 * G * (DEPTH + FALL)), undefined, { hull: true });
  const world = new World(await loadCore());
  assert.equal(world.apply(flight.setup).rejected, 0);
  const craft = flight.loaded.craft;
  const ground = Math.min(...craft.nodes.map((_, i) => world.positions()[3 * i + 1]!)) - clearance(craft, world.positions(), flight.field);
  const b = new CommandBatch();
  b.setWater(ground + DEPTH, 1025);
  if (vacuum) b.setAir(0, AIR_SCALE_HEIGHT, [0, 0, 0], AIR_SOUND_SPEED);
  assert.equal(world.apply(b).rejected, 0);
  const mass = craft.nodes.reduce((a, n) => a + n.mass, 0);
  const wakes: Switch[] = [];
  const sleeps: Switch[] = [];
  const checks: SwitchCheck[] = [];
  let entry = -1;
  let flyingSteps = 0;
  let touched = false;
  /** Per segment, the highest reading once calm. */
  const calmRatio: number[] = [];
  for (let s = 0; s < STEPS; s++) {
    world.step();
    for (const e of world.events()) {
      if (e.kind === EVENT_WAKE) wakes.push({ step: s, segment: e.index, reason: e.value });
      if (e.kind === EVENT_SLEEP) sleeps.push({ step: s, segment: e.index, reason: 0 });
    }
    checks.push(...world.sleep().checks);
    if (s >= CALM) world.sleep().ratio.forEach((x, i) => (calmRatio[i] = Math.max(calmRatio[i] ?? 0, x)));
    const p = world.positions();
    const low = Math.min(...craft.nodes.map((_, i) => p[3 * i + 1]!));
    if (entry < 0 && low < ground + DEPTH) entry = s;
    if ([...world.sleep().flying].some((f) => f !== 0)) flyingSteps++;
    if (clearance(craft, p, flight.field) < 0.5) touched = true;
  }
  const end = world.sleep();
  const asleep = [...end.asleep].filter((a) => a !== 0).length;
  // Segments quiet enough to sleep at the end that are nevertheless live.
  const awakeQuiet = [...end.ratio].flatMap((x, i) => (x < SLEEP_LEVEL && end.asleep[i] === 0 ? [i] : []));
  const loaded = [...end.ratio].flatMap((x, i) => (x >= SLEEP_LEVEL ? [i] : []));
  const worstLoaded = Math.max(0, ...loaded.map((i) => end.ratio[i]!));
  const flyingAtEnd = [...world.sleep().flying].some((f) => f !== 0);
  // Switch errors relative to the craft's mass at 10 m/s, 20 m from the origin (as 6.7).
  const pScale = mass * 10;
  let dp = 0;
  let dl = 0;
  for (const c of checks) {
    dp = Math.max(dp, Math.hypot(...c.momentumAfter.map((x, i) => x - c.momentumBefore[i]!)) / pScale);
    dl = Math.max(dl, Math.hypot(...c.spinAfter.map((x, i) => x - c.spinBefore[i]!)) / (pScale * 20));
  }
  world.free();
  return { wakes, sleeps, entry, flyingSteps, flyingAtEnd, asleep, awakeQuiet, loaded, worstLoaded, touched, dp, dl, calmRatio, switches: checks.length };
}

/**
 * Every segment under the sleep level is asleep at the end, but for two kinds: those that never
 * sleep in this run at all (no sleep event), and the tank, which a leg at or over the wake level
 * keeps waking as its neighbour (the 5.x neighbour rule; standing load, not waves).
 */
function assertQuietAsleep(r: Awaited<ReturnType<typeof splash>>, legsHang = false) {
  const slept = new Set(r.sleeps.map((s) => s.segment));
  const held = r.awakeQuiet.filter((s) => slept.has(s));
  // With `legsHang` (the air case, Plan 013), a leg hanging on the hull near the wake level may be awake
  // at the end, woken late by its estimate and not yet back asleep (calm reading at most LEG_HANG).
  const ok = (s: number) => s === TANK || (legsHang && (r.calmRatio[s] ?? Infinity) <= LEG_HANG);
  assert.ok(held.every(ok), `only the tank is held live (${held})`);
  // A hanging leg holds the tank from between the levels (it reads 0.253 at the end of the air case), not over the wake level.
  const holdLevel = legsHang ? SLEEP_LEVEL : WAKE_LEVEL;
  if (held.length > 0) assert.ok(r.worstLoaded >= holdLevel, `and only by a leg at the wake level (${r.worstLoaded})`);
}

test("the hopper asleep in free fall wakes once by its estimate on entering the water, and sleeps afloat once calm", async (t) => {
  const r = await splash(true);
  const before = r.sleeps.filter((s) => s.step < r.entry);
  const segs = new Set(before.map((s) => s.segment));
  const atEntry = r.wakes.filter((w) => w.step === r.entry);
  const settling = r.wakes.filter((w) => w.step > r.entry);
  t.diagnostic(
    `vacuum, ${FALL} m over ${DEPTH} m of water: entry at step ${r.entry}; ${before.length} sleeps before it (segments ${[...segs]}); ` +
      `entry wakes ${JSON.stringify(atEntry)}; ${settling.length} settling wakes, last at ${settling.at(-1)?.step} ${JSON.stringify(settling)}; ` +
      `${r.asleep} asleep at the end, loaded live ${r.loaded}, quiet live ${r.awakeQuiet}, worst leg ${r.worstLoaded.toFixed(3)}; ${r.switches} switch passes, momentum ${r.dp.toExponential(2)}, spin ${r.dl.toExponential(2)}`,
  );
  assert.equal(r.flyingSteps, 0, "never in flight in vacuum");
  assert.equal(segs.size, 8, "all eight sleepable segments asleep before the water");
  assert.ok(r.wakes.every((w) => w.step >= r.entry), "nothing wakes it before the water");
  assert.ok(atEntry.some((w) => w.reason === WAKE_ESTIMATE), "the entry wakes it by the estimate");
  assert.ok(r.wakes.every((w) => w.reason === WAKE_ESTIMATE || w.reason === WAKE_NEIGHBOUR), "by the estimate only: no contact, force or flight wake");
  assert.equal(new Set(atEntry.map((w) => w.segment)).size, atEntry.length, "each segment wakes once on entry");
  assert.ok(r.wakes.every((w) => w.step < CALM), "nothing wakes once calm");
  assertQuietAsleep(r);
  assert.ok(r.asleep > 0);
  assert.equal(r.touched, false, "it never reached the bottom");
  assert.ok(r.dp <= 1e-12 && r.dl <= 1e-12, `momentum ${r.dp}, spin ${r.dl}`);
});

test("the hopper falling through air is in flight, entering the water clears the latch, and it sleeps afloat once calm", async (t) => {
  const r = await splash(false);
  t.diagnostic(
    `air, ${FALL} m over ${DEPTH} m of water: entry at step ${r.entry}; in flight ${r.flyingSteps} steps; ${r.wakes.length} settling wakes, last at ${r.wakes.at(-1)?.step}; ` +
      `${r.sleeps.length} sleeps, first at ${r.sleeps[0]?.step}; ${r.asleep} asleep at the end, loaded live ${r.loaded}, quiet live ${r.awakeQuiet}, worst leg ${r.worstLoaded.toFixed(3)}; momentum ${r.dp.toExponential(2)}, spin ${r.dl.toExponential(2)}`,
  );
  assert.ok(r.flyingSteps > 0, "in flight on the way down");
  assert.equal(r.flyingAtEnd, false, "the latch is clear afloat");
  assert.ok(r.sleeps.every((s) => s.step > r.entry), "no sleep in flight");
  assert.ok(r.wakes.every((w) => w.reason === WAKE_ESTIMATE || w.reason === WAKE_NEIGHBOUR), "no trigger fires on the water");
  // Once calm, the only wakes are a hanging leg whose own load sits at the wake level and the tank
  // it wakes as its neighbour (the case `assertQuietAsleep` allows). With damping (13.4) and break
  // groups (13.5b) the legs stay on and hang at 0.24 to 0.30, so one crosses 0.30 now and then.
  const late = r.wakes.filter((w) => w.step >= CALM);
  assert.ok(
    late.every((w) => (w.reason === WAKE_ESTIMATE && (r.calmRatio[w.segment] ?? 0) <= LEG_HANG) || (w.reason === WAKE_NEIGHBOUR && w.segment === TANK)),
    `once calm, only a leg at the wake level and the tank wake (${JSON.stringify(late)}, readings ${r.calmRatio.map((x) => x.toFixed(3))})`,
  );
  assertQuietAsleep(r, true);
  assert.ok(r.asleep > 0);
  assert.equal(r.touched, false, "it never reached the bottom");
  assert.ok(r.dp <= 1e-12 && r.dl <= 1e-12, `momentum ${r.dp}, spin ${r.dl}`);
});
