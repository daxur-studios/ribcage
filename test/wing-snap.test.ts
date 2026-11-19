/**
 * Plan 006, phase 6.11: the wing flexes and snaps. The reference plane (carbon wings since 6.11)
 * is flown by the load pilot of `src/plane-load.ts`: steady turns at 2 and 4 g at 150 m/s bend
 * the wing more with each g and break nothing; a hard pull at 180 m/s (6 g/s towards 10 g) breaks
 * the right wing's root seam above 6 g and the wing flies off as its own vessel, the masses of
 * the pieces adding to the plane's; the same pull at 70 m/s stalls (lift falls past 14° to 24°)
 * long before the wing is loaded and breaks nothing. The pull's recorded script, replayed with no
 * pilot, gives the same hash. Stated values are logged in ER 006 (phase 6.11).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { DT, GRAVITY, planeCommands, planeState, preparePlaneFlight, type PlaneFlight } from "../src/plane-flight.ts";
import { LoadPilot, noseVelocity, pullSchedule, readWing, tipOffset, trimAt, turnSchedule, wingMarks, type LoadSchedule, type WingReading } from "../src/plane-load.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");

let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

interface Look {
  step: number;
  /** The nose vessel's velocity, m/s. */
  v: [number, number, number];
  n: number;
  alpha: number;
  speed: number;
  wing: WingReading;
}

interface Flown {
  flight: PlaneFlight;
  world: World;
  pilot: LoadPilot;
  looks: Look[];
  maxSubsteps: number;
  /** First step a root seam beam broke, and the load factor then. */
  firstBreak: { step: number; n: number } | null;
  /** First step with more than one vessel. */
  split: number;
  /** Largest root-seam strain as a fraction of yield over the flight. */
  maxRootRatio: number;
}

/** Flies `schedule` for `steps` steps from an air start at `speed`. The caller frees the world. */
async function fly(speed: number, schedule: LoadSchedule, steps: number): Promise<Flown> {
  const flight = preparePlaneFlight(PLANE, { speed, trim: trimAt(loadCraft(PLANE).craft, speed) });
  const world = new World(await loadCore());
  world.apply(flight.setup);
  const marks = wingMarks(flight);
  const zero = tipOffset(world.positions(), flight, marks);
  const pilot = new LoadPilot(flight, schedule);
  const looks: Look[] = [];
  let maxSubsteps = 0;
  let firstBreak: Flown["firstBreak"] = null;
  let split = -1;
  let maxRootRatio = 0;
  for (let s = 1; s <= steps; s++) {
    const batch = new CommandBatch();
    pilot.commands(batch, world, s);
    world.apply(batch);
    maxSubsteps = Math.max(maxSubsteps, world.step());
    const wing = readWing(world, flight, marks, zero);
    maxRootRatio = Math.max(maxRootRatio, wing.rootRatio);
    if (firstBreak === null && wing.rootBroken > 0) firstBreak = { step: s, n: pilot.n };
    if (split < 0 && wing.vessels > 1) split = s;
    const st = planeState(world, flight);
    looks.push({ step: s, v: noseVelocity(world, flight) as [number, number, number], n: pilot.n, alpha: st.alpha, speed: st.speed, wing });
  }
  return { flight, world, pilot, looks, maxSubsteps, firstBreak, split, maxRootRatio };
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

test("in steady turns the tip deflects more with each g (1, 2 and 4 g at 150 m/s), and a 4 g turn yields nothing", async () => {
  // 1 g for 4 s, then 2 g and 4 g turns, each reached over 1 s and held 4 s.
  const run = await fly(150, turnSchedule(240, [2, 4]), 840);
  // Each level is read over the last 2 s of its hold (the pilot's correction has settled by then).
  const level = (end: number) => {
    const w = run.looks.slice(end - 120, end);
    return { n: mean(w.map((l) => l.n)), tip: mean(w.map((l) => (l.wing.tip[0] + l.wing.tip[1]) / 2)) };
  };
  const [g1, g2, g4] = [level(240), level(540), level(840)];
  const end = run.looks.at(-1)!.wing;
  console.log(`  turns at 150 m/s: tip ${g1.tip.toFixed(3)} m at ${g1.n.toFixed(2)} g, ${g2.tip.toFixed(3)} m at ${g2.n.toFixed(2)} g, ${g4.tip.toFixed(3)} m at ${g4.n.toFixed(2)} g; root strain at most ${run.maxRootRatio.toFixed(3)} of yield; ${run.maxSubsteps} substeps`);
  run.world.free();
  assert.ok(Math.abs(g1.n - 1) < 0.3 && Math.abs(g2.n - 2) < 0.3 && Math.abs(g4.n - 4) < 0.3, `the levels flown were ${g1.n}, ${g2.n}, ${g4.n} g`);
  // Stated values (ER 006, 6.11): about 0.16, 0.37 and 0.72 m; the wing is 5 m long.
  assert.ok(g1.tip > 0.1 && g1.tip < 0.25, `1 g tip ${g1.tip} m`);
  assert.ok(g2.tip > 0.25 && g2.tip < 0.5, `2 g tip ${g2.tip} m`);
  assert.ok(g4.tip > 0.55 && g4.tip < 0.9, `4 g tip ${g4.tip} m`);
  assert.ok(g1.tip < g2.tip && g2.tip < g4.tip, "the tip does not deflect more with load");
  // A 4 g turn yields nothing: no beam anywhere yielded or broke, and the root seam stays under half its yield strain.
  assert.deepEqual(end.damage, {}, `damage in the turns: ${JSON.stringify(end.damage)}`);
  assert.equal(end.vessels, 1);
  assert.ok(run.maxRootRatio < 0.5, `root strain reached ${run.maxRootRatio} of yield`);
  assert.ok(run.maxSubsteps <= 24);
});

test("a hard pull at 180 m/s breaks the root above 6 g and the wing flies off as its own vessel; the script replays to the same hash", async () => {
  // 1 g for 2 s, then 6 g/s towards 10 g: the root goes first.
  const run = await fly(180, pullSchedule(120, 6, 10), 600);
  const { flight, world, pilot } = run;
  const vessels = world.vessels();
  let mass = 0;
  for (let v = 0; v < vessels.ids; v++) mass += world.vesselProps(v).mass;
  const marks = wingMarks(flight);
  const nose = vessels.nodeVessel[flight.marks.nose]!;
  const tipR = vessels.nodeVessel[marks.tipR[0]!]!;
  const tipL = vessels.nodeVessel[marks.tipL[0]!]!;
  const hash = world.stateHash;
  const maxN = Math.max(...run.looks.map((l) => l.n));
  console.log(`  pull at 180 m/s: root breaks at step ${run.firstBreak?.step} (${run.firstBreak?.n.toFixed(2)} g), ${vessels.ids} vessels from step ${run.split}, peak ${maxN.toFixed(2)} g, ${pilot.script.length} keys, ${run.maxSubsteps} substeps, hash ${hash.toString(16)}`);
  world.free();
  assert.ok(run.firstBreak !== null, "the root did not break");
  assert.ok(run.firstBreak.n > 6, `the root broke at only ${run.firstBreak.n} g`);
  assert.ok(run.split > 0 && vessels.ids >= 2, "no vessel split off");
  assert.ok(tipR !== nose || tipL !== nose, "neither wing is its own vessel");
  // The masses of the pieces add to the plane's within 3 ulp.
  const ulp = 2 ** (Math.floor(Math.log2(flight.mass)) - 52);
  assert.ok(Math.abs(mass - flight.mass) <= 3 * ulp, `vessel masses ${mass} against ${flight.mass}`);
  assert.ok(run.maxSubsteps <= 24);

  // The same script, replayed with no pilot, gives the same hash.
  const replay = new World(await loadCore());
  replay.apply(flight.setup);
  for (let s = 1; s <= 600; s++) {
    const batch = new CommandBatch();
    planeCommands(batch, flight, pilot.script, s);
    replay.apply(batch);
    replay.step();
  }
  const again = replay.stateHash;
  replay.free();
  assert.equal(again, hash, "the replayed script gives a different hash");
});

test("the same pull at 70 m/s stalls (lift falls past 14° to 24°) and breaks nothing", async () => {
  // 1 g for 2 s, then 3 g/s towards 6 g, which the wing cannot give this slowly.
  const run = await fly(70, pullSchedule(120, 3, 6), 480);
  // Lift coefficient up to a constant (the air's density changes under 1% over the climb): the
  // air's acceleration of the plane across its velocity, over 0.1 s, divided by V². Thrust (a tenth
  // of the weight) is in it too; it does not hide a stall.
  const looks = run.looks.filter((l) => l.step > 120 && l.step % 6 === 0);
  const cl: number[] = [];
  for (let i = 1; i < looks.length; i++) {
    const [a, b] = [looks[i - 1]!.v, looks[i]!.v];
    const acc = [(b[0] - a[0]) / (6 * DT), (b[1] - a[1]) / (6 * DT) + GRAVITY, (b[2] - a[2]) / (6 * DT)];
    const V = Math.hypot(...b);
    const along = (acc[0]! * b[0] + acc[1]! * b[1] + acc[2]! * b[2]) / V;
    cl.push(Math.sqrt(Math.max(0, acc[0]! ** 2 + acc[1]! ** 2 + acc[2]! ** 2 - along * along)) / (V * V));
  }
  // Smoothed over three looks (0.3 s): the 10 Hz difference is noisy.
  const smooth = cl.map((_, i) => mean(cl.slice(Math.max(0, i - 1), i + 2)));
  const at = looks.slice(1).map((l, i) => ({ alpha: l.alpha, c: smooth[i]! }));
  // The attached peak (alpha under 24°) and the least lift just past the blend (24° to 30°). Past
  // that the flat plate's lift (sin 2α, the 6.4 formula) rises again towards 45°, as it should.
  const attached = at.filter((x) => x.alpha < 24);
  const top = attached.reduce((p, x) => (x.c > p.c ? x : p));
  const past = at.filter((x) => x.alpha >= 24 && x.alpha <= 30);
  const low = past.length > 0 ? Math.min(...past.map((x) => x.c)) : Infinity;
  const maxN = Math.max(...run.looks.map((l) => l.n));
  const maxAlpha = Math.max(...run.looks.map((l) => l.alpha));
  const end = run.looks.at(-1)!.wing;
  console.log(`  pull at 70 m/s: peak ${maxN.toFixed(2)} g, lift peaks at alpha ${top.alpha.toFixed(1)} deg and falls to ${(low / top.c).toFixed(2)} of it by 24 to 30 deg (alpha reaches ${maxAlpha.toFixed(1)} deg); root strain at most ${run.maxRootRatio.toFixed(3)} of yield`);
  run.world.free();
  assert.ok(maxN < 3, `the slow pull reached ${maxN} g`);
  assert.ok(top.alpha > 14 && top.alpha < 24, `lift peaked at alpha ${top.alpha}`);
  assert.ok(low < 0.85 * top.c, `lift did not fall past the stall (${low / top.c} of its peak)`);
  assert.deepEqual(end.damage, {}, `damage in the slow pull: ${JSON.stringify(end.damage)}`);
  assert.equal(end.vessels, 1);
  assert.ok(run.maxRootRatio < 0.5);
});
