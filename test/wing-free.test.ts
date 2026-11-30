/**
 * Purpose: wings free of the fuselage (plan 014, phase 14.4): a root adapter so the root rib's thickness
 * is not the wall's, thickness as a share of chord that tapers with it, sweep (the aerodynamic centre
 * against the planform formula), dihedral and incidence, and several control strips on one wing, an
 * aileron and a flap, each commanded alone.
 * Value: a 12% thick wing stands on a 0.6 m wall; this is J5's geometry and control half (the circuit is
 * in `plane-flight.test.ts`).
 *
 * Measured numbers are in ER 014, phase 14.4.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, NO_SEGMENT, SEG_NEVER_SLEEP } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { preparePlaneFlight, planeState, recordCircuit, START_HEIGHT, trimFromDegrees } from "../src/plane-flight.ts";
import { compileAero, stripLiftSlope } from "../src/parts/aero.ts";
import { assemble } from "../src/parts/assemble.ts";
import { loadCraft, saveCraft, type CraftFile } from "../src/parts/craft-file.ts";
import { compilePart, partBudget, partMass } from "../src/parts/part.ts";
import { wing, wingAerodynamicCentre, type WingParams } from "../src/parts/wing.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const DT = 1 / 60;
const DEG = Math.PI / 180;

/** The plane's wing, 12% thick, on a 0.6 m wall. */
const FREE: WingParams = { span: 5, chord: 1.5, taper: 0.7, thicknessRatio: 0.12, mountThickness: 0.6, bays: 5, material: "carbon", mass: 300, sparArea: 6e-4, skinArea: 1e-4, adapterArea: 4e-4, control: 1, controlBays: 2 };
const PLAIN: WingParams = { span: 4, chord: 1.2, taper: 0.6, thickness: 0.12, bays: 4, material: "aluminium", mass: 150 };

test("thickness as a share of chord tapers with the chord, and the root adapter makes the mount rib the wall's width", () => {
  const w = wing(FREE);
  // Rib 0 is the mount rib: 0.6 wide, a root chord long. Rib 1 is the true root: 12% of 1.5 m.
  const rib = (r: number) => w.nodes.slice(4 * r, 4 * r + 4);
  const thick = (r: number) => rib(r)[0]!.y - rib(r)[2]!.y;
  const chord = (r: number) => rib(r)[0]!.z - rib(r)[1]!.z;
  assert.ok(Math.abs(thick(0) - 0.6) < 1e-12);
  assert.ok(Math.abs(chord(0) - 1.5) < 1e-12);
  for (let k = 0; k <= 5; k++) {
    const c = 1.5 * (1 - (0.3 * k) / 5);
    assert.ok(Math.abs(chord(k + 1) - c) < 1e-12, `rib ${k + 1} chord`);
    assert.ok(Math.abs(thick(k + 1) - 0.12 * c) < 1e-12, `rib ${k + 1} thickness is 12% of ${c}`);
  }
  // One bay more than the strips: the adapter. Strips and segments stay one per wing bay.
  assert.equal(w.segments.length, 5);
  assert.equal(w.aero.length, 5);
  assert.equal(w.nodes.length, 4 * 7);
  assert.equal(partMass(w), 300);
  assert.ok(partBudget(w).withinBudget, JSON.stringify(partBudget(w)));
  // The adapter wedge's members have the adapter's own area, which defaults to four times the spar's.
  const wedge = (q: ReturnType<typeof wing>) => q.beams.filter((b) => b.a < 4 && b.b >= 4 && b.b < 8 && !b.ring);
  assert.ok(wedge(w).length > 0 && wedge(w).every((b) => b.area === FREE.adapterArea));
  assert.ok(wedge(wing({ ...FREE, adapterArea: undefined })).every((b) => b.area === 4 * FREE.sparArea!));
});

test("a 12% wing builds on a 0.6 m fuselage wall, mirrored too, and the assembler seats it", () => {
  const W = 0.6;
  const file: CraftFile = {
    root: "fuselage",
    place: { x: 0, y: 20, z: 0, yaw: 0, pitch: -1 },
    parts: [
      { id: "fuselage", type: "truss", params: { section: "square", length: 4.5, width: W, bays: 3, material: "aluminium", memberArea: 1.4e-3, mass: 500 } },
      { id: "wingR", type: "wing", params: { ...FREE } },
      { id: "wingL", type: "wing", params: { ...FREE, mirror: 1 } },
    ],
    joins: [
      { child: "wingR", childPort: "mount", parent: "fuselage", parentPort: "side-2-3", clock: 0 },
      { child: "wingL", childPort: "mount", parent: "fuselage", parentPort: "side-2-1", clock: 0 },
    ],
  };
  const text = saveCraft(file);
  const { craft } = loadCraft(text);
  assert.equal(saveCraft(loadCraft(text).file), text);
  assert.ok(partBudget(craft).withinBudget, JSON.stringify(partBudget(craft)));
  // A wing as thick as 12% of its chord does not fit a 0.6 m wall without the adapter.
  const bare = { ...FREE, mountThickness: undefined };
  delete bare.mountThickness;
  const bad: CraftFile = { ...file, parts: [file.parts[0]!, { id: "wingR", type: "wing", params: { ...bare } }], joins: [file.joins[0]!] };
  assert.throws(() => loadCraft(saveCraft(bad)), /./);
});

/** The area-weighted centre of a wing's strips' force points (the nodes' weights, as the core spreads the force), measured aft of the root's leading edge. */
function aerodynamicCentre(p: WingParams): number {
  const w = wing(p);
  const rootLe = w.nodes[p.mountThickness === undefined ? 0 : 4]!.z;
  let area = 0;
  let moment = 0;
  for (const e of w.aero) {
    let wsum = 0;
    let z = 0;
    for (const n of e.nodes) {
      wsum += n.weight;
      z += n.weight * w.nodes[n.node]!.z;
    }
    area += e.coef[0]!;
    moment += e.coef[0]! * (rootLe - z / wsum);
  }
  return moment / area;
}

test("sweep moves the aerodynamic centre aft as the planform formula says, within 2%", () => {
  const base: WingParams = { span: 6, chord: 1.4, taper: 0.5, thicknessRatio: 0.12, mountThickness: 0.5, bays: 24, material: "carbon", mass: 800, sparArea: 2e-3, skinArea: 4e-4 };
  const straight = aerodynamicCentre(base);
  for (const sweep of [0, 15, 30, 45]) {
    const measured = aerodynamicCentre({ ...base, sweep });
    const formula = wingAerodynamicCentre(base.span, base.chord, base.taper, sweep);
    console.log(`sweep ${sweep}: centre ${measured.toFixed(4)} m aft of the root leading edge, formula ${formula.toFixed(4)} m`);
    assert.ok(Math.abs(measured - formula) <= 0.02 * formula, `sweep ${sweep}: ${measured} against ${formula}`);
  }
  assert.ok(aerodynamicCentre({ ...base, sweep: 30 }) > straight + 1, "30 degrees of sweep moves it aft by metres");
});

test("dihedral lifts the tip, incidence pitches the wing nose up, and both need the adapter", () => {
  const base: WingParams = { ...FREE, bays: 5 };
  const flat = wing(base);
  const dih = wing({ ...base, dihedral: 6 });
  const tipFlat = flat.nodes.at(-4)!;
  const tipDih = dih.nodes.at(-4)!;
  const mid = (w: typeof dih, r: number) => ({ x: (w.nodes[4 * r]!.x + w.nodes[4 * r + 3]!.x) / 2, y: (w.nodes[4 * r]!.y + w.nodes[4 * r + 3]!.y) / 2 });
  const [root, tip] = [mid(dih, 1), mid(dih, 6)];
  const span = Math.hypot(tip.x - root.x, tip.y - root.y);
  assert.ok(Math.abs(Math.atan2(tip.y - root.y, tip.x - root.x) - 6 * DEG) < 1e-9, "the span line rises at 6 degrees");
  assert.ok(Math.abs(span - 5) < 1e-9, `the span keeps its length, ${span}`);
  assert.ok(tipDih.y > tipFlat.y + 0.4);
  // The mount rib stays on the wall.
  for (let i = 0; i < 4; i++) assert.equal(dih.nodes[i]!.x, 0);
  const pitched = wing({ ...base, incidence: 4 });
  const le = pitched.nodes[4]!;
  const te = pitched.nodes[5]!;
  assert.ok(Math.abs(Math.atan2(le.y - te.y, le.z - te.z) - 4 * DEG) < 1e-9, "the chord line is nose up by 4 degrees");
  assert.throws(() => wing({ ...PLAIN, dihedral: 3 }), /adapter/);
  assert.throws(() => wing({ ...PLAIN, incidence: 3 }), /adapter/);
  assert.throws(() => wing({ ...base, sweep: 70 }), /sweep/);
  assert.throws(() => wing({ ...base, thickness: 0.2 }), /not both/);
  assert.throws(() => wing({ ...base, thicknessRatio: undefined }), /thickness/);
  assert.throws(() => wing({ ...base, mountThickness: -1 }), /mount/);
  assert.throws(() => wing({ ...base, control2: 4, controlBays2: 4 }), /control groups/);
  assert.throws(() => wing({ ...base, control2: 5 }), /control is/);
});

test("a wing carries an aileron and a flap, tagged by group from the tip, and each moves alone in the core", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const p: WingParams = { ...FREE, control: 1, controlBays: 1, controlTau: 0.4, control2: 4, controlBays2: 2, controlTau2: 0.6 };
  const w = wing(p);
  assert.deepEqual(
    w.aero.map((e) => e.control),
    [undefined, undefined, "flap", "flap", "aileron"],
  );
  assert.deepEqual(
    w.aero.map((e) => e.coef[3]),
    [0, 0, 0.6, 0.6, 0.4],
  );
  const V = 60;
  const aoa = 3 * DEG;
  const wind: [number, number, number] = [0, V * Math.sin(aoa), -V * Math.cos(aoa)];
  /** The lift the wing makes in the wind with the given deflection on each strip. */
  const lift = (deflect: (k: number) => number): number => {
    const world = new World(core);
    const b = new CommandBatch();
    compilePart(b, w);
    for (let k = 0; k < w.segments.length; k++) b.addSegment(k === 0 ? NO_SEGMENT : k - 1, SEG_NEVER_SLEEP, k === 0 ? 0 : w.seams[k - 1]!.area, k === 0 ? 0 : w.seams[k - 1]!.bending);
    for (const [i, n] of w.nodes.entries()) b.setNodeSegment(i, n.segment);
    for (let k = 0; k < w.segments.length; k++) {
      if (k === 0) b.makeRigid(0);
      else b.makeRigid(k, k - 1);
    }
    compileAero(b, w);
    b.setAir(1.225, 1e12, wind, 340);
    w.aero.forEach((e, k) => {
      if (e.control !== undefined) b.setAeroDeflection(k, deflect(k));
    });
    assert.equal(world.apply(b).rejected, 0);
    world.step();
    const bodies = world.bodies();
    let live = -1;
    for (let s = 0; s < bodies.flags.length; s++) if (bodies.flags[s] !== 0) live = s;
    const m = bodies.mass[live]!;
    return (bodies.vel[3 * live + 1]! * m) / DT;
  };
  const zero = lift(() => 0);
  const aileron = lift((k) => (w.aero[k]!.control === "aileron" ? 0.1 : 0)) - zero;
  const flap = lift((k) => (w.aero[k]!.control === "flap" ? 0.1 : 0)) - zero;
  const both = lift((k) => (w.aero[k]!.control === undefined ? 0 : 0.1)) - zero;
  console.log(`aileron strip adds ${aileron.toFixed(1)} N, flap strips ${flap.toFixed(1)} N, both ${both.toFixed(1)} N`);
  assert.ok(aileron > 0 && flap > 0, "a positive deflection adds lift");
  assert.ok(Math.abs(both - (aileron + flap)) < 1e-6 * both, "the two surfaces add up and do not couple");
  // The flap's two bays of 0.6 effectiveness against the aileron's one bay of 0.4: the ratio is the strips' own slope times area times tau.
  const share = (kind: string): number => w.aero.filter((e) => e.control === kind).reduce((s, e) => s + e.coef[0]! * e.coef[3]! * stripLiftSlope(e.coef[1]!, 0), 0);
  const expected = share("flap") / share("aileron");
  assert.ok(Math.abs(flap / aileron - expected) < 0.03 * expected, `flap over aileron ${flap / aileron} against ${expected}`);
});

/** The trim of the thin-wing plane at the cruise point, in degrees, found on the core (ER 014, phase 14.4). */
const THIN_TRIM = { alpha: 6.3631, elevator: -0.5836, throttle: 0.29979, aileron: 0.0001, rudder: -0.0091 };

test("J5: the plane with 12% thick wings on a 0.6 m wall flies the circuit", async () => {
  const text = readFileSync(new URL("./fixtures/plane-thin.craft.json", import.meta.url), "utf8");
  const flight = preparePlaneFlight(text, { trim: trimFromDegrees(THIN_TRIM) });
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const w0 = new World(core);
  w0.apply(flight.setup);
  const s0 = planeState(w0, flight);
  w0.free();
  const world = new World(core);
  const { pilot, maxSubsteps } = recordCircuit(world, flight);
  const end = planeState(world, flight);
  world.free();
  const miss = Math.hypot(end.centre[0] - s0.centre[0], end.centre[2] - s0.centre[2]);
  console.log(`  thin circuit: heading ${pilot.heading.toFixed(1)} deg, ends ${miss.toFixed(1)} m from its start at ${end.height.toFixed(1)} m, ${maxSubsteps} substeps`);
  assert.equal(pilot.done, true, "the pilot did not finish the circuit");
  assert.ok(Math.abs(pilot.heading - 360) < 10, `heading flown ${pilot.heading}`);
  assert.ok(miss < 200, `ends ${miss} m from its start`);
  assert.ok(Math.abs(end.height - START_HEIGHT) < 25, `ends at ${end.height} m`);
  assert.ok(maxSubsteps <= 24);
});
