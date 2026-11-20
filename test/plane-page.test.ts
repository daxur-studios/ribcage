/**
 * Plan 006, phase 6.12: what the craft page does for the reference plane, without a browser. The
 * keyboard becomes a control script that replays to the same hash; the lift and drag arrows are the
 * core's own per-element forces (ABI 14) split along and across the air; the status line's numbers
 * read right at cruise; and a wing that comes off is its own vessel with its own colour.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { GRAVITY, planeCommands, type ControlKey, planeState, preparePlaneFlight } from "../src/plane-flight.ts";
import { LoadPilot, pullSchedule, trimAt } from "../src/plane-load.ts";
import { ARROW_WEIGHT_METRES, KEY_DEFLECTION_DEGREES, LoadMeter, PIECE_RGB, PLANE_RGB, PlaneKeyboard, arrowLines, arrowScale, elementArrows, flightState, isPlaneKey, planeStatus, planeThrottleKey, vesselBeamColours } from "../src/plane-page.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
const DEG = Math.PI / 180;

let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

test("keys become control keys: held keys give full deflection, a change writes one key, no change none", () => {
  const flight = preparePlaneFlight(PLANE);
  const kb = new PlaneKeyboard(flight);
  const at = (step: number) => kb.commands(new CommandBatch(), step);
  at(1);
  assert.equal(kb.script.length, 0, "no key held, no key written");
  assert.ok(kb.down("s") && kb.down("d") && !kb.down("p"));
  at(2);
  at(3);
  assert.deepEqual(kb.script, [{ step: 2, elevator: KEY_DEFLECTION_DEGREES * DEG, aileron: KEY_DEFLECTION_DEGREES * DEG }]);
  kb.up("s");
  kb.down("ArrowUp");
  at(4);
  assert.deepEqual(kb.script[1], { step: 4, elevator: -KEY_DEFLECTION_DEGREES * DEG });
  kb.down("s");
  assert.equal(kb.deflection().elevator, 0, "opposite keys cancel");
  kb.release();
  at(5);
  assert.deepEqual(kb.script[2], { step: 5, elevator: 0, aileron: 0 });
  assert.equal(planeThrottleKey(0.5, "="), 0.6);
  assert.equal(planeThrottleKey(0.95, "+"), 1);
  assert.equal(planeThrottleKey(0.5, "x"), 0);
  assert.ok(isPlaneKey("a") && isPlaneKey("z") && !isPlaneKey("Tab"));
  kb.down("-");
  at(6);
  assert.equal((kb.script[3] as ControlKey).throttle, Math.round((flight.trim.throttle - 0.1) * 10) / 10);
});

test("a hand flight's recorded script replays to the same hash, and banking right rolls right", async () => {
  const flight = preparePlaneFlight(PLANE);
  const world = new World(await loadCore());
  world.apply(flight.setup);
  const kb = new PlaneKeyboard(flight);
  let roll = 0;
  for (let s = 1; s <= 360; s++) {
    if (s === 60) kb.down("d");
    if (s === 180) kb.up("d");
    if (s === 200) kb.down("s");
    if (s === 240) kb.up("s");
    const batch = new CommandBatch();
    kb.commands(batch, s);
    world.apply(batch);
    world.step();
    if (s === 150) roll = planeState(world, flight).roll;
  }
  const hash = world.stateHash;
  world.free();
  assert.ok(roll > 3, `held right aileron rolled only ${roll} degrees`);
  const replay = new World(await loadCore());
  replay.apply(flight.setup);
  for (let s = 1; s <= 360; s++) {
    const batch = new CommandBatch();
    planeCommands(batch, flight, kb.script, s);
    replay.apply(batch);
    replay.step();
  }
  const again = replay.stateHash;
  replay.free();
  assert.equal(again, hash);
});

test("the arrows are the core's element forces: lift across the air, drag along it, together the whole force; at cruise the lift is the weight", async () => {
  const flight = preparePlaneFlight(PLANE);
  const world = new World(await loadCore());
  world.apply(flight.setup);
  for (let s = 1; s <= 120; s++) {
    const batch = new CommandBatch();
    planeCommands(batch, flight, [], s);
    world.apply(batch);
    world.step();
  }
  const aero = world.aero();
  const arrows = elementArrows(flight, world.positions(), aero);
  assert.ok(arrows.length > 20, `only ${arrows.length} elements took a force`);
  let liftY = 0;
  let dragZ = 0;
  for (const a of arrows) {
    const e = a.element;
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(a.lift[k]! + a.drag[k]! - aero.force[3 * e + k]!) <= 1e-9 * (1 + Math.abs(aero.force[3 * e + k]!)), `element ${e}: lift and drag do not add to its force`);
    const u = [aero.flow[3 * e]!, aero.flow[3 * e + 1]!, aero.flow[3 * e + 2]!];
    const ul = Math.hypot(...u);
    const liftAlongAir = (a.lift[0] * u[0]! + a.lift[1] * u[1]! + a.lift[2] * u[2]!) / ul;
    assert.ok(Math.abs(liftAlongAir) <= 1e-6 * (1 + Math.hypot(...a.lift)), `element ${e}: lift has a part along the air`);
    liftY += a.lift[1];
    dragZ += a.drag[2];
  }
  const weight = flight.mass * GRAVITY;
  console.log(`  cruise: ${arrows.length} arrows, lift ${(liftY / weight).toFixed(3)} of the weight, drag ${dragZ.toFixed(0)} N along z`);
  assert.ok(liftY / weight > 0.85 && liftY / weight < 1.15, `lift is ${liftY / weight} of the weight`);
  assert.ok(dragZ < 0, "drag does not point back");
  // Drawn: three line segments (shaft and two barbs) per arrow longer than the minimum, at the stated scale.
  const scale = arrowScale(flight.mass);
  const lines = arrowLines(arrows, scale);
  assert.equal(lines.positions.length, lines.count * 6);
  assert.equal(lines.colours.length, lines.count * 6);
  assert.ok(lines.count > 0 && lines.count % 3 === 0);
  const biggest = Math.max(...arrows.map((a) => Math.hypot(...a.lift) * scale));
  assert.ok(biggest < ARROW_WEIGHT_METRES, `the biggest arrow is ${biggest} m`);
  world.free();
  // Before the air has run there is no force to show.
  const fresh = new World(await loadCore());
  fresh.apply(flight.setup);
  assert.equal(elementArrows(flight, fresh.positions(), fresh.aero()).length, 0);
  fresh.free();
});

test("the status reads right at cruise: airspeed, angle of attack, dynamic pressure, one g, in flight", async () => {
  const flight = preparePlaneFlight(PLANE);
  const world = new World(await loadCore());
  world.apply(flight.setup);
  const meter = new LoadMeter(flight);
  for (let s = 1; s <= 240; s++) {
    const batch = new CommandBatch();
    planeCommands(batch, flight, [], s);
    world.apply(batch);
    world.step();
    meter.look(world, s);
  }
  const st = planeStatus(world, flight, meter.n);
  world.free();
  console.log(`  cruise status: ${st.airspeed.toFixed(1)} m/s, alpha ${st.alpha.toFixed(1)} deg, q ${st.q.toFixed(0)} Pa, ${st.load.toFixed(2)} g, flying ${st.flying}/${st.segments}`);
  assert.ok(Math.abs(st.airspeed - 70) < 4, `airspeed ${st.airspeed}`);
  assert.ok(st.alpha > 2 && st.alpha < 9, `alpha ${st.alpha}`);
  assert.ok(Math.abs(st.q - 0.5 * 1.225 * Math.exp(-st.height / 8500) * st.airspeed ** 2) < 1e-6);
  assert.ok(Math.abs(st.load - 1) < 0.15, `load ${st.load} g`);
  assert.equal(st.vessels, 1);
  assert.ok(st.flying > 0, "no segment is in flight");
  assert.equal(flightState(st), "in flight");
  assert.equal(flightState({ ...st, flying: 0 }), "not flying");
  assert.equal(flightState({ ...st, alpha: 20 }), "in flight, near stall");
});

test("in the hard pull the load meter agrees with the pilot, and the wing that comes off is a vessel with its own colour", async () => {
  const flight = preparePlaneFlight(PLANE, { speed: 180, trim: trimAt(loadCraft(PLANE).craft, 180) });
  const world = new World(await loadCore());
  world.apply(flight.setup);
  const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
  const meter = new LoadMeter(flight);
  let before: ReturnType<typeof planeStatus> | null = null;
  let worst = 0;
  for (let s = 1; s <= 340; s++) {
    const batch = new CommandBatch();
    pilot.commands(batch, world, s);
    meter.look(world, s);
    world.apply(batch);
    world.step();
    worst = Math.max(worst, Math.abs(meter.n - pilot.n));
    if (s === 200) before = planeStatus(world, flight, meter.n);
  }
  const after = planeStatus(world, flight, meter.n);
  const snap = world.snapshot();
  const rgb = new Uint8Array(snap.beams.flags.length * 3);
  vesselBeamColours(snap.beams.ends, world.vessels(), flight.marks.nose, rgb);
  const colours = new Set<string>();
  for (let b = 0; b < rgb.length / 3; b++) colours.add(`${rgb[3 * b]},${rgb[3 * b + 1]},${rgb[3 * b + 2]}`);
  world.free();
  assert.equal(worst, 0, "the meter reads the same as the pilot's own");
  assert.equal(before!.vessels, 1);
  assert.ok(after.vessels >= 2, `${after.vessels} vessels with nodes`);
  assert.ok(colours.has(PLANE_RGB.join(",")));
  assert.ok(colours.has(PIECE_RGB[0]!.join(",")), "the wing that came off has no colour of its own");
});
