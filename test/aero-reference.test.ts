/**
 * Purpose: phase 6.9 of plan 006: the reference plane (test/fixtures/plane.craft.json) in the core's air,
 * against the reference model (src/aero-reference.ts), and against the owner's numbers when they are given.
 * Value: the second opinion on the air. The core's summed lift and drag, pitching moment slope and trim
 * of a rigid plane must agree with the same formulas summed in plain floating point on the undeformed
 * geometry; a disagreement is a bug in one of the two.
 *
 * The owner's fixture is optional: `test/fixtures/game-aero.json`, `{ "points": [{ "alphaDeg", "speed",
 * "lift", "drag" }], "trim": { "speed", "alphaDeg", "elevatorDeg" } }`, newtons and degrees, from the
 * consuming game's model for this plane. Without it the test says it was skipped.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { airVelocity, centreOfMass, G, inertiaTensor, loadsOf, momentSlope, referenceLoads, trim, type Controls, type Loads, type Vec, type Wrench } from '../src/aero-reference.ts';
import { AIR_RHO0, AIR_SCALE_HEIGHT, AIR_SOUND_SPEED, aeroElementsFor } from '../src/parts/aero.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { loadCraft } from '../src/parts/craft-file.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const PLANE = new URL('./fixtures/plane.craft.json', import.meta.url);
const GAME = new URL('./fixtures/game-aero.json', import.meta.url);
const DT = 1 / 60;
const DEG = Math.PI / 180;

const loaded = loadCraft(readFileSync(PLANE, 'utf8'));
const craft = loaded.craft;
const plane = { ...craft, segments: craft.segments.map((s) => ({ ...s, neverLive: true })) };
const { mass, centre } = centreOfMass(craft);
const inertia = inertiaTensor(craft);
const elements = aeroElementsFor(craft);

/** The core's force and torque on the rigid plane, from one step in the air minus one step without it. */
function coreRig(core: Core): (alpha: number, speed: number, controls?: Controls) => Wrench {
  const run = (wind: Vec | null, controls: Controls): { v: Vec; w: Vec } => {
    const world = new World(core);
    const b = new CommandBatch();
    compileCraft(b, plane, { segments: true, rigid: true, aero: wind !== null });
    if (wind !== null) {
      b.setAir(AIR_RHO0, AIR_SCALE_HEIGHT, wind, AIR_SOUND_SPEED);
      elements.forEach((e, k) => {
        if (e.control !== undefined) b.setAeroDeflection(k, (controls[e.control] ?? 0));
      });
    }
    assert.equal(world.apply(b).rejected, 0);
    world.step();
    const bodies = world.bodies();
    let live = -1;
    for (let s = 0; s < bodies.flags.length; s++) if (bodies.flags[s] !== 0) live = s;
    assert.ok(live >= 0, 'the plane is one rigid body');
    let count = 0;
    for (let s = 0; s < bodies.flags.length; s++) if (bodies.flags[s] !== 0) count++;
    assert.equal(count, 1, 'the whole plane is one body');
    assert.ok(Math.abs(bodies.mass[live]! - mass) < 1e-6, `body mass ${bodies.mass[live]} against ${mass}`);
    return { v: [bodies.vel[3 * live]!, bodies.vel[3 * live + 1]!, bodies.vel[3 * live + 2]!], w: [bodies.omega[3 * live]!, bodies.omega[3 * live + 1]!, bodies.omega[3 * live + 2]!] };
  };
  const still = run(null, { aileron: 0, elevator: 0, rudder: 0 });
  return (alpha, speed, controls = { aileron: 0, elevator: 0, rudder: 0 }) => {
    const air = run(airVelocity(alpha, speed), controls);
    const force: Vec = [0, 1, 2].map((i) => (mass * (air.v[i]! - still.v[i]!)) / DT) as Vec;
    const dw = [0, 1, 2].map((i) => (air.w[i]! - still.w[i]!) / DT);
    const torque = [0, 1, 2].map((i) => inertia[3 * i]! * dw[0]! + inertia[3 * i + 1]! * dw[1]! + inertia[3 * i + 2]! * dw[2]!) as Vec;
    return { force, torque };
  };
}

test('the reference plane is about 2 t, 10 m across, inside the budgets', () => {
  assert.ok(mass > 1800 && mass < 2500, `mass ${mass}`);
  const xs = craft.nodes.map((n) => n.x);
  const span = Math.max(...xs) - Math.min(...xs);
  assert.ok(span >= 10 && span < 11.5, `span ${span}`);
  assert.ok(craft.budget.withinBudget, craft.budget.problems.join('; '));
  assert.ok(craft.budget.substeps <= 24);
  for (const c of ['aileron', 'elevator', 'rudder'] as const) assert.ok(elements.some((e) => e.control === c), `a ${c}`);
  assert.ok(craft.thrusters.length >= 1, 'an engine');
  console.log(`plane: ${mass.toFixed(0)} kg, span ${span.toFixed(2)} m, ${craft.nodes.length} nodes, ${craft.beams.length} beams, ${craft.budget.substeps} substeps, centre of mass z ${centre[2].toFixed(3)} m`);
});

test('rigid plane in the core: summed lift and drag agree with the reference within 2% over alpha -4 to 12 degrees at 50, 70 and 100 m/s', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const rig = coreRig(core);
  let worst = 0;
  for (const speed of [50, 70, 100]) {
    for (let deg = -4; deg <= 12; deg += 2) {
      const alpha = deg * DEG;
      const measured = loadsOf(rig(alpha, speed), alpha);
      const reference = referenceLoads(craft, alpha, speed);
      const mag = Math.hypot(reference.lift, reference.drag);
      const dl = Math.abs(measured.lift - reference.lift) / mag;
      const dd = Math.abs(measured.drag - reference.drag) / mag;
      worst = Math.max(worst, dl, dd);
      assert.ok(dl <= 0.02, `lift at ${deg} deg, ${speed} m/s: ${measured.lift} against ${reference.lift}`);
      assert.ok(dd <= 0.02, `drag at ${deg} deg, ${speed} m/s: ${measured.drag} against ${reference.drag}`);
      assert.ok(Math.abs(measured.side) <= 0.02 * mag, `side force ${measured.side}`);
    }
  }
  console.log(`lift and drag: worst difference ${(worst * 100).toFixed(3)}% of the force`);
});

test('the pitching-moment slope is negative, and trim at 70 m/s agrees within 0.5 degrees', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const rig = coreRig(core);
  const speed = 70;
  const weight = mass * G;
  const fromCore = (alpha: number, elevator: number): Loads =>
    loadsOf(rig(alpha, speed, { aileron: 0, elevator, rudder: 0 }), alpha);
  const fromReference = (alpha: number, elevator: number): Loads => referenceLoads(craft, alpha, speed, { aileron: 0, elevator, rudder: 0 });

  const slopeReference = momentSlope(fromReference, 4 * DEG);
  const slopeCore = momentSlope(fromCore, 4 * DEG);
  console.log(`pitching-moment slope at 4 deg, 70 m/s: reference ${(slopeReference / 1000).toFixed(2)} kN·m/rad, core ${(slopeCore / 1000).toFixed(2)} kN·m/rad`);
  assert.ok(slopeReference < 0, `the reference slope ${slopeReference}`);
  assert.ok(slopeCore < 0, `the core slope ${slopeCore}`);

  const ref = trim(fromReference, weight);
  const got = trim(fromCore, weight);
  console.log(`trim at 70 m/s: reference alpha ${(ref.alpha / DEG).toFixed(3)} deg, elevator ${(ref.elevator / DEG).toFixed(3)} deg; core alpha ${(got.alpha / DEG).toFixed(3)} deg, elevator ${(got.elevator / DEG).toFixed(3)} deg`);
  assert.ok(Math.abs(got.alpha - ref.alpha) <= 0.5 * DEG, `trim angle ${got.alpha / DEG} against ${ref.alpha / DEG}`);
  assert.ok(Math.abs(got.elevator - ref.elevator) <= 0.5 * DEG, `trim elevator ${got.elevator / DEG} against ${ref.elevator / DEG}`);
});

test("the owner's numbers from the game's model agree with the reference plane (skipped without the fixture)", async (t) => {
  if (!existsSync(GAME)) {
    const message = "SKIPPED: test/fixtures/game-aero.json is absent, so the owner's numbers from the game's model were not checked";
    console.log(message);
    t.skip(message);
    return;
  }
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const rig = coreRig(core);
  const game = JSON.parse(readFileSync(GAME, 'utf8')) as { points: { alphaDeg: number; speed: number; lift: number; drag: number }[]; trim?: { speed: number; alphaDeg: number; elevatorDeg: number } };
  for (const p of game.points) {
    const alpha = p.alphaDeg * DEG;
    const measured = loadsOf(rig(alpha, p.speed), alpha);
    const mag = Math.hypot(p.lift, p.drag);
    assert.ok(Math.abs(measured.lift - p.lift) <= 0.02 * mag, `lift at ${p.alphaDeg} deg, ${p.speed} m/s: ${measured.lift} against the game's ${p.lift}`);
    assert.ok(Math.abs(measured.drag - p.drag) <= 0.02 * mag, `drag at ${p.alphaDeg} deg, ${p.speed} m/s: ${measured.drag} against the game's ${p.drag}`);
  }
  if (game.trim !== undefined) {
    const speed = game.trim.speed;
    const got = trim((alpha, elevator) => loadsOf(rig(alpha, speed, { aileron: 0, elevator, rudder: 0 }), alpha), mass * G);
    assert.ok(Math.abs(got.alpha / DEG - game.trim.alphaDeg) <= 0.5, `trim angle ${got.alpha / DEG} against the game's ${game.trim.alphaDeg}`);
    assert.ok(Math.abs(got.elevator / DEG - game.trim.elevatorDeg) <= 0.5, `trim elevator ${got.elevator / DEG} against the game's ${game.trim.elevatorDeg}`);
  }
});
