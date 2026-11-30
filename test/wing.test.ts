/**
 * Purpose: the wing part (plan 006, phase 6.6): exact mass, the substep, node-mass and aero-rate
 * budgets, a cantilever against the textbook on its spars, the lift of a wing in a 5 degree stream
 * against a plain-JavaScript reference, never-sleep segments, and a build that repeats to the bit.
 * Value: a wing can be generated, clamped and loaded, and its numbers are the numbers the core flies on.
 *
 * Measured numbers are in ER 006, phase 6.6.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, NO_SEGMENT, SEG_NEVER_SLEEP } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { aeroRate, AERO_DESIGN_SPEED, AERO_RATE_BUDGET, AERO_STRIP, compileAero, stripLiftSlope } from "../src/parts/aero.ts";
import { assemble } from "../src/parts/assemble.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { loadCraft, saveCraft, type CraftFile } from "../src/parts/craft-file.ts";
import { member } from "../src/parts/material.ts";
import { compilePart, partBudget, partMass, type Part } from "../src/parts/part.ts";
import { wing, WING_SPAR_AREA, type WingParams } from "../src/parts/wing.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const DT = 1 / 60;

/** The default wing: 4 m by 1.2 m tapering to 0.72 m, 12 cm thick, four bays, 150 kg of aluminium. */
const BASE: WingParams = { span: 4, chord: 1.2, taper: 0.6, thickness: 0.12, bays: 4, material: "aluminium", mass: 150 };

function bits(part: Part): Buffer {
  const b = new CommandBatch();
  compilePart(b, part);
  compileAero(b, part);
  return Buffer.from(b.bytes);
}

test("the mass is exactly the stated mass, and the nodes sit where the layout says", () => {
  for (const mass of [150, 151.3, 333.333]) {
    const w = wing({ ...BASE, mass });
    assert.equal(partMass(w), mass);
  }
  const w = wing(BASE);
  assert.equal(w.nodes.length, 4 * (BASE.bays + 1));
  // Rib k: x = k span / bays, chord shrinking linearly, a straight leading edge at z = 0.
  for (let k = 0; k <= BASE.bays; k++) {
    const c = BASE.chord * (1 - ((1 - BASE.taper) * k) / BASE.bays);
    const [le, te] = [w.nodes[4 * k]!, w.nodes[4 * k + 1]!];
    assert.ok(Math.abs(le.x - (k * BASE.span) / BASE.bays) < 1e-12);
    assert.equal(le.z, 0);
    assert.ok(Math.abs(te.z + c) < 1e-12, `rib ${k} chord ${-te.z} against ${c}`);
    assert.equal(le.y, 0.06);
    assert.equal(w.nodes[4 * k + 2]!.y, -0.06);
  }
});

test("it sits inside the substep, node-mass and aero-rate budgets, and its substep count is no more than the hopper's 19", () => {
  const w = wing(BASE);
  const b = partBudget(w);
  console.log(`wing: ${w.nodes.length} nodes, ${w.beams.length} beams, ${b.substeps} substeps, mass ratio ${b.massRatio.toFixed(3)}, aero rate ${b.aeroRate.toFixed(4)} at ${AERO_DESIGN_SPEED} m/s`);
  assert.ok(b.withinBudget, b.problems.join("; "));
  assert.ok(b.substeps <= 19, `the wing needs ${b.substeps} substeps; the hopper's is 19`);
  assert.ok(b.massRatio <= 10);
  assert.ok(b.aeroRate < AERO_RATE_BUDGET, `aero rate ${b.aeroRate}`);
  assert.equal(b.aeroRate, aeroRate(w));
  // The tapered, controlled and many-bay wings stay inside the same budgets or are refused.
  const ctl = wing({ ...BASE, control: 1, controlBays: 2 });
  assert.ok(partBudget(ctl).withinBudget);
});

test("a wing too light for its air is refused with the rate, and bad parameters are refused with the reason", () => {
  assert.throws(() => wing({ ...BASE, mass: undefined }), /aero rate is [0-9.]+ at 150 m\/s.*budget of 0\.5/);
  assert.throws(() => wing({ ...BASE, mass: 80 }), /aero rate/);
  assert.throws(() => wing({ ...BASE, span: 0 }), /span/);
  assert.throws(() => wing({ ...BASE, taper: 1.5 }), /taper/);
  assert.throws(() => wing({ ...BASE, taper: 0 }), /taper/);
  assert.throws(() => wing({ ...BASE, bays: 0 }), /bays/);
  assert.throws(() => wing({ ...BASE, control: 5 }), /control/);
  assert.throws(() => wing({ ...BASE, control: 1, controlBays: 9 }), /control bays/);
  assert.throws(() => wing({ ...BASE, control: 1, controlTau: 0 }), /effectiveness/);
});

test("one segment and one strip per bay, never-sleep segments, seams with area and bending", () => {
  const w = wing(BASE);
  assert.equal(w.segments.length, BASE.bays);
  assert.ok(w.segments.every((s) => s.neverSleep === true && s.neverLive === false));
  assert.equal(w.seams.length, BASE.bays - 1);
  for (const [i, s] of w.seams.entries()) {
    assert.equal(s.segmentA, i);
    assert.equal(s.segmentB, i + 1);
    assert.equal(s.area, 4 * WING_SPAR_AREA);
    assert.equal(s.bending, 4 * WING_SPAR_AREA * 0.06 * 0.06);
  }
  assert.equal(w.aero.length, BASE.bays);
  const planform = (BASE.span * (BASE.chord * (1 + BASE.taper))) / 2;
  const aspect = (2 * BASE.span * BASE.span) / planform;
  let total = 0;
  for (const [b, e] of w.aero.entries()) {
    assert.equal(e.kind, AERO_STRIP);
    assert.equal(e.segment, b);
    assert.equal(e.coef[1], aspect);
    assert.equal(e.coef[3], 0);
    total += e.coef[0];
    // The weights put the force at the quarter chord of the bay's mean chord, at mid span and mid thickness.
    let [x, y, z, wsum] = [0, 0, 0, 0];
    for (const n of e.nodes) {
      const p = w.nodes[n.node]!;
      x += n.weight * p.x;
      y += n.weight * p.y;
      z += n.weight * p.z;
      wsum += n.weight;
    }
    const mean = (BASE.chord * (2 - ((1 - BASE.taper) * (2 * b + 1)) / BASE.bays)) / 2;
    assert.ok(Math.abs(x / wsum - ((b + 0.5) * BASE.span) / BASE.bays) < 1e-12);
    assert.ok(Math.abs(y / wsum) < 1e-12);
    assert.ok(Math.abs(z / wsum + 0.25 * mean) < 1e-12, `bay ${b} force at z ${z / wsum}, quarter chord ${-0.25 * mean}`);
    // The frame is [TE, LE, root, tip] on the bay's corners.
    assert.deepEqual(e.frame, [4 * b + 1, 4 * b, 4 * b, 4 * b + 4]);
  }
  assert.ok(Math.abs(total - planform) < 1e-12, `strip areas add to ${total}, planform ${planform}`);
  const r = w.rings.find((g) => g.id === "root")!;
  assert.deepEqual([...r.nodes], [0, 1, 2, 3]);
  assert.deepEqual([...r.axis], [-1, 0, 0]);
});

test("the controls are the outermost strips with tau above zero, tagged by kind", () => {
  for (const [code, name] of [[1, "aileron"], [2, "elevator"], [3, "rudder"]] as const) {
    const w = wing({ ...BASE, control: code, controlBays: 2, controlTau: 0.4 });
    for (const [b, e] of w.aero.entries()) {
      if (b >= 2) {
        assert.equal(e.control, name);
        assert.equal(e.coef[3], 0.4);
      } else {
        assert.equal(e.control, undefined);
        assert.equal(e.coef[3], 0);
      }
    }
  }
  const plain = wing(BASE);
  assert.ok(plain.aero.every((e) => e.control === undefined && e.coef[3] === 0));
});

test("the same build twice is byte-identical", () => {
  for (const p of [BASE, { ...BASE, control: 1 }, { ...BASE, bays: 6, mass: 200, taper: 0.5 }]) {
    const a = bits(wing(p));
    const b = bits(wing({ ...p }));
    assert.ok(a.equals(b));
    assert.deepEqual(JSON.stringify(wing(p)), JSON.stringify(wing({ ...p })));
  }
});

/** The wing alone in a world: every node free but the root rib when `clamp`. */
function worldOf(core: Core, part: Part, clamp: boolean): World {
  const world = new World(core);
  const b = new CommandBatch();
  compilePart(b, part);
  if (clamp) for (let i = 0; i < 4; i++) b.setInvMass(i, 0);
  assert.equal(world.apply(b).rejected, 0);
  return world;
}

test("clamped at the root, the tip deflects under a uniform load as the cantilever formula says of its spars", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const w = wing(BASE);
  const world = worldOf(core, w, true);
  const wPerMetre = 150; // N/m, upwards
  const bayLength = BASE.span / BASE.bays;
  // The load of a rib is its two half bays, shared over its four nodes (the end ribs have one half).
  const load = (k: number): number => (wPerMetre * bayLength * (k === 0 || k === BASE.bays ? 0.5 : 1)) / 4;
  const drag = 110; // N s/m: about critical for the fundamental (about 7 rad/s) at 7.5 kg a node
  let before = world.positions();
  let speed = 0;
  for (let s = 0; s < 720; s++) {
    const b = new CommandBatch();
    for (let i = 4; i < w.nodes.length; i++) {
      const v = (world.positions()[3 * i + 1]! - before[3 * i + 1]!) / DT;
      // The core has gravity: hold the wing's own weight up, so only the stated load bends it.
      b.addForce(i, 0, load(Math.floor(i / 4)) + w.nodes[i]!.mass * 9.81 - drag * v, 0);
    }
    before = world.positions();
    assert.equal(world.apply(b).rejected, 0);
    world.step();
    if (s === 719) {
      const after = world.positions();
      speed = 0;
      for (let i = 0; i < w.nodes.length; i++) speed = Math.max(speed, Math.abs(after[3 * i + 1]! - before[3 * i + 1]!) / DT);
    }
  }
  const p = world.positions();
  let tip = 0;
  for (let j = 0; j < 4; j++) tip += (p[3 * (4 * BASE.bays + j) + 1]! - w.nodes[4 * BASE.bays + j]!.y) / 4;
  // EI of the spars: four of them, at ±t/2 from the neutral line, with the beams' effective modulus.
  const ei = member("aluminium", 1).ea * 4 * WING_SPAR_AREA * 0.06 * 0.06;
  const textbook = (wPerMetre * BASE.span ** 4) / (8 * ei);
  const ratio = tip / textbook;
  console.log(`cantilever: tip ${tip.toFixed(4)} m, textbook ${textbook.toFixed(4)} m, ratio ${ratio.toFixed(3)}, last speed ${speed.toExponential(2)} m/s`);
  assert.ok(speed < 1e-3, `still moving at ${speed} m/s`);
  assert.ok(tip > 0, "the tip went the wrong way");
  assert.ok(ratio > CANTILEVER_BAND[0] && ratio < CANTILEVER_BAND[1], `tip ${tip} against the textbook ${textbook}: ratio ${ratio}`);
});

/**
 * The stated band of settled tip over the textbook tip on the spars (bending only, EI of the four spars).
 * Above 1 because the thin skin diagonals add shear flexibility the formula leaves out (at a skin area of
 * 1.5e-5 the ratio was 3.05, at 6e-5 it is about 1.65, at 2.4e-4 it is 1.06), and the lumped rib loads
 * sag a little more than a smooth one. The default skin area is the dial: stiffer skin, more substeps.
 */
const CANTILEVER_BAND = [0.9, 1.8] as const;

/** The core's strip law in plain floating point (library trigonometry), for a rigid wing at rest in the wind. */
function stripReference(coef: readonly number[], chord: readonly number[], span: readonly number[], u: readonly number[], rho: number, sound: number): number[] {
  const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const cross = (a: readonly number[], b: readonly number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const [s, aspect, cd0, tau, cf] = coef as [number, number, number, number, number];
  const n = cross(chord, span);
  const us = dot(u, span);
  const up = [u[0]! - span[0]! * us, u[1]! - span[1]! * us, u[2]! - span[2]! * us];
  const upl = Math.sqrt(dot(up, up));
  const alpha = Math.atan2(dot(up, n), -dot(up, chord)) + tau * 0;
  const mach = Math.sqrt(dot(u, u)) / sound;
  const slope = stripLiftSlope(aspect, mach);
  const t = Math.min(1, Math.max(0, (Math.abs(alpha) - (14 * Math.PI) / 180) / ((10 * Math.PI) / 180)));
  const w = t * t * (3 - 2 * t);
  const cl = (1 - w) * slope * alpha + w * 2 * Math.sin(alpha) * Math.cos(alpha);
  const cd = cd0 + ((1 - w) * cl * cl) / (Math.PI * 0.8 * aspect) + w * 2 * Math.sin(alpha) ** 2;
  const qp = 0.5 * rho * upl * upl;
  const lift = cross(span, up);
  const f = [0, 1, 2].map((i) => lift[i]! * ((qp * s * cl) / upl) + up[i]! * ((qp * s * cd) / upl));
  void cf;
  return f;
}

test("in a stream at 5 degrees on a rigid wing, the summed strip lift equals the reference sum within 1%", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const w = wing({ ...BASE, control: 1, controlBays: 1 });
  const V = 60;
  const aoa = (5 * Math.PI) / 180;
  const wind: [number, number, number] = [0, V * Math.sin(aoa), -V * Math.cos(aoa)];
  const rho = 1.225;
  const sound = 340;

  /** One step in the wind with every bay a rigid body in one chain; returns the body's momentum change. */
  const push = (withAir: boolean): { dp: number[]; mass: number } => {
    const world = new World(core);
    const b = new CommandBatch();
    compilePart(b, w);
    for (let k = 0; k < w.segments.length; k++) b.addSegment(k === 0 ? NO_SEGMENT : k - 1, SEG_NEVER_SLEEP, k === 0 ? 0 : w.seams[k - 1]!.area, k === 0 ? 0 : w.seams[k - 1]!.bending);
    for (const [i, n] of w.nodes.entries()) b.setNodeSegment(i, n.segment);
    for (let k = 0; k < w.segments.length; k++) {
      if (k === 0) b.makeRigid(0);
      else b.makeRigid(k, k - 1);
    }
    if (withAir) {
      compileAero(b, w); // sends calm air; the wind replaces it
      b.setAir(rho, 1e12, wind, sound);
    }
    assert.equal(world.apply(b).rejected, 0);
    world.step();
    const bodies = world.bodies();
    let live = -1;
    for (let s = 0; s < bodies.flags.length; s++) if (bodies.flags[s] !== 0) live = s;
    assert.ok(live >= 0, "a rigid body exists");
    const m = bodies.mass[live]!;
    return { dp: [bodies.vel[3 * live]! * m, bodies.vel[3 * live + 1]! * m, bodies.vel[3 * live + 2]! * m], mass: m };
  };

  const air = push(true);
  const still = push(false);
  assert.ok(Math.abs(air.mass - 150) < 1e-9, `body mass ${air.mass}`);
  const measured = [0, 1, 2].map((i) => (air.dp[i]! - still.dp[i]!) / DT);

  let reference = [0, 0, 0];
  for (const e of w.aero) {
    const f = stripReference(e.coef, [0, 0, 1], [1, 0, 0], wind, rho, sound);
    reference = reference.map((v, i) => v + f[i]!);
  }
  const mag = Math.sqrt(reference[0]! ** 2 + reference[1]! ** 2 + reference[2]! ** 2);
  console.log(`stream: measured lift ${measured[1]!.toFixed(2)} N, reference ${reference[1]!.toFixed(2)} N; drag ${measured[2]!.toFixed(2)} against ${reference[2]!.toFixed(2)}`);
  assert.ok(reference[1]! > 0, "the reference lifts");
  assert.ok(Math.abs(measured[1]! - reference[1]!) <= 0.01 * reference[1]!, `lift ${measured[1]} against ${reference[1]}`);
  assert.ok(Math.abs(measured[2]! - reference[2]!) <= 0.01 * mag, `drag ${measured[2]} against ${reference[2]}`);
  assert.ok(Math.abs(measured[0]!) <= 0.01 * mag, `side force ${measured[0]}`);
});

/** A craft file with one wing for a root. */
function wingCraft(params: WingParams): string {
  const file: CraftFile = { root: "wing", place: { x: 0, y: 10, z: 0, yaw: 0 }, parts: [{ id: "wing", type: "wing", params }], joins: [] };
  return saveCraft(file);
}

test("a wing is saved, loaded and assembled, and its segments never sleep in the core", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const text = wingCraft(BASE);
  const loaded = loadCraft(text);
  assert.equal(saveCraft(loaded.file), text);
  const craft = loaded.craft;
  assert.equal(craft.segments.length, BASE.bays);
  assert.ok(craft.segments.every((s) => s.neverSleep === true));
  assert.equal(craft.aero.length, BASE.bays);
  assert.ok(craft.aero.every((e) => e.kind === AERO_STRIP));
  assert.equal(partMass(craft), 150);
  assert.ok(partBudget(craft).withinBudget);
  // The same craft from the generator alone and from the assembler has the same numbers.
  assert.equal(assemble({ parts: [{ id: "wing", part: wing(BASE) }], root: "wing", joins: [], place: { x: 0, y: 10, z: 0, yaw: 0 } }).nodes.length, craft.nodes.length);

  const run = (neverSleep: boolean): number => {
    const world = new World(core);
    const b = new CommandBatch();
    const c = { ...craft, segments: craft.segments.map((s) => ({ ...s, neverSleep })) };
    compileCraft(b, c, { segments: true, aero: true });
    b.setSleeping(true);
    assert.equal(world.apply(b).rejected, 0);
    for (let s = 0; s < 600; s++) world.step();
    return [...world.sleep().asleep].filter((a) => a === 1).length;
  };
  assert.equal(run(true), 0, "a never-sleep wing stays awake");
  console.log(`sleep check: ${run(false)} of ${BASE.bays} segments sleep without the flag`);
});

test("the flutter fixture is the default wing as the generator builds it", () => {
  // core/tests/flutter.rs (phase 6.8) flies these bytes; scripts/wing-fixture.mjs writes them.
  const b = new CommandBatch();
  const part = wing(BASE);
  compilePart(b, part);
  compileAero(b, part);
  const file = readFileSync(new URL("./fixtures/wing-default.cmds", import.meta.url));
  assert.deepEqual(Buffer.from(b.bytes), file, "run node scripts/wing-fixture.mjs");
});

test("a mirrored wing is the right wing reflected across x, keeps the core's span direction, and mirror is 0 or 1", () => {
  const base: WingParams = { span: 4, chord: 1.2, taper: 0.6, thickness: 0.12, bays: 4, material: "aluminium", mass: 150 };
  const right = wing(base);
  const left = wing({ ...base, mirror: 1 });
  assert.equal(left.nodes.length, right.nodes.length);
  for (let i = 0; i < right.nodes.length; i++) {
    assert.equal(left.nodes[i]!.x, -right.nodes[i]!.x + 0, `node ${i} x`);
    assert.equal(left.nodes[i]!.y, right.nodes[i]!.y);
    assert.equal(left.nodes[i]!.z, right.nodes[i]!.z);
  }
  assert.ok(left.nodes.every((n) => !Object.is(n.x, -0)), "no negative zero");
  assert.deepEqual(left.patches.map((p) => p.id), right.patches.map((p) => p.id));
  assert.ok(left.patches.some((p) => p.id === "mount") && left.patches.some((p) => p.id === "carry"));
  assert.throws(() => wing({ ...base, mirror: 2 }), /mirror/);
});
