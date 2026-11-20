/**
 * Plan 006, phase 6.10: the plane flies and is steered. The reference plane starts in the air at
 * its live trim (`LIVE_TRIM_DEGREES`, found by `scripts/plane-trim.mjs`) and flies headless, live,
 * its wings never asleep. Trimmed, it holds height and heading for 60 s; an elevator step climbs
 * and recovers; an aileron pulse rolls it and it turns; a rudder pulse yaws it and the Dutch roll
 * decays; nothing freezes, yields or breaks. A circuit of four right turns flown by the simple
 * pilot closes on its start, and re-flown here it gives the recording `cargo test --test
 * plane_flight` replays natively, byte for byte (so the same hash in WebAssembly and natively).
 * Substeps and ms/step are printed as diagnostics and logged in ER 006.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { BEAM_BROKEN, BEAM_YIELDED, Core, NODE_FROZEN } from "../src/core.ts";
import { CRUISE_SPEED, planeCommands, planeState, preparePlaneFlight, recordCircuit, START_HEIGHT, type ControlKey, type PlaneFlight, type PlaneState } from "../src/plane-flight.ts";
import { encodeRecording } from "../src/recording.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
const CIRCUIT_FIXTURE = new Uint8Array(readFileSync(new URL("./fixtures/plane-circuit.rcrd", import.meta.url)));
const DEG = Math.PI / 180;

let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

interface Flown {
  states: PlaneState[];
  maxSubsteps: number;
  msPerStep: number;
  /** Fastest node speed over the flight, m/s, from positions one step apart. */
  fastestNode: number;
  frozen: number;
  yielded: number;
}

/** Flies `script` for `steps` steps from the trimmed air start; the state after every step. */
async function fly(script: ControlKey[], steps: number): Promise<Flown> {
  const flight: PlaneFlight = preparePlaneFlight(PLANE);
  const world = new World(await loadCore());
  world.apply(flight.setup);
  const states: PlaneState[] = [];
  let maxSubsteps = 0;
  let fastestNode = 0;
  let frozen = 0;
  let yielded = 0;
  let ms = 0;
  let last = world.positions();
  for (let s = 1; s <= steps; s++) {
    const batch = new CommandBatch();
    planeCommands(batch, flight, script, s);
    const t = performance.now();
    world.apply(batch);
    maxSubsteps = Math.max(maxSubsteps, world.step());
    ms += performance.now() - t;
    states.push(planeState(world, flight));
    const p = world.positions();
    for (let i = 0; i < p.length; i += 3) fastestNode = Math.max(fastestNode, Math.hypot(p[i]! - last[i]!, p[i + 1]! - last[i + 1]!, p[i + 2]! - last[i + 2]!) * 60);
    last = p;
    if (s % 60 === 0) {
      const snap = world.snapshot();
      frozen += snap.nodeFlags.filter((f) => (f & NODE_FROZEN) !== 0).length;
      yielded += snap.beams.flags.filter((f) => (f & (BEAM_YIELDED | BEAM_BROKEN)) !== 0).length;
    }
  }
  world.free();
  return { states, maxSubsteps, msPerStep: ms / steps, fastestNode, frozen, yielded };
}

const range = (xs: number[]): [number, number] => [Math.min(...xs), Math.max(...xs)];

test("trimmed, the plane holds height and heading for 60 s, live, with nothing frozen, clamped or yielded", async () => {
  const run = await fly([], 3600);
  const [hLo, hHi] = range(run.states.map((s) => s.height));
  const [gLo, gHi] = range(run.states.map((s) => s.heading));
  const [vLo, vHi] = range(run.states.map((s) => s.speed));
  console.log(`  trimmed 60 s: height ${hLo.toFixed(2)}..${hHi.toFixed(2)} m, heading ${gLo.toFixed(3)}..${gHi.toFixed(3)} deg, speed ${vLo.toFixed(2)}..${vHi.toFixed(2)} m/s`);
  console.log(`  substeps ${run.maxSubsteps} (budget 24), ${run.msPerStep.toFixed(3)} ms/step (WebAssembly in Node), fastest node ${run.fastestNode.toFixed(1)} m/s`);
  // Band: the start height, +-5 m (the air start settles about 3.5 m up in its first seconds).
  assert.ok(hLo > START_HEIGHT - 5 && hHi < START_HEIGHT + 5, `height ${hLo}..${hHi} leaves 300 +- 5 m`);
  assert.ok(Math.abs(gLo) < 2 && Math.abs(gHi) < 2, `heading ${gLo}..${gHi} leaves +-2 deg`);
  assert.ok(vLo > CRUISE_SPEED - 3 && vHi < CRUISE_SPEED + 3, `speed ${vLo}..${vHi}`);
  assert.ok(run.maxSubsteps <= 24, `substeps ${run.maxSubsteps}`);
  assert.equal(run.frozen, 0, "frozen nodes");
  assert.equal(run.yielded, 0, "yielded or broken beams");
  // No node near the speed clamp: the fastest moves at about the plane's speed (the exact clamp count is checked natively).
  assert.ok(run.fastestNode < 1.5 * CRUISE_SPEED, `fastest node ${run.fastestNode} m/s`);
});

test("an elevator step climbs, and the plane recovers to level flight", async () => {
  const run = await fly([{ step: 300, elevator: 1 * DEG }, { step: 480, elevator: 0 }], 2700);
  const h = run.states.map((s) => s.height);
  const peak = Math.max(...h);
  const [vLo, vHi] = range(run.states.map((s) => s.speed));
  const [pLo, pHi] = range(run.states.slice(1800).map((s) => s.pitch));
  console.log(`  elevator +1 deg for 3 s: peak ${peak.toFixed(1)} m at ${(h.indexOf(peak) / 60).toFixed(1)} s, then ${Math.min(...h.slice(h.indexOf(peak))).toFixed(1)} m; speed ${vLo.toFixed(1)}..${vHi.toFixed(1)}; pitch after 30 s ${pLo.toFixed(1)}..${pHi.toFixed(1)} deg`);
  assert.ok(peak > START_HEIGHT + 15, `climbed only to ${peak} m`);
  // Recovers: the climb ends and the plane comes back down through its old height (the phugoid), never stalling or diving away.
  assert.ok(Math.min(...h.slice(h.indexOf(peak))) < START_HEIGHT, "it did not come back down");
  assert.ok(vLo > 60 && vHi < 80, `speed ${vLo}..${vHi}`);
  assert.ok(pLo > -5 && pHi < 15, `pitch after 30 s ${pLo}..${pHi}`);
  assert.equal(run.frozen + run.yielded, 0);
});

test("an aileron pulse rolls the plane and it turns", async () => {
  const run = await fly([{ step: 300, aileron: 5 * DEG }, { step: 360, aileron: 0 }], 1500);
  const roll = Math.max(...run.states.map((s) => s.roll));
  const end = run.states.at(-1)!;
  console.log(`  aileron 5 deg for 1 s: roll ${roll.toFixed(1)} deg, heading after 25 s ${end.heading.toFixed(1)} deg, height ${end.height.toFixed(1)} m`);
  assert.ok(roll > 15, `rolled only ${roll} deg`);
  assert.ok(end.heading > 20, `turned only ${end.heading} deg`);
  assert.equal(run.frozen + run.yielded, 0);
});

test("a rudder pulse yaws the plane, and the Dutch roll decays", async () => {
  const run = await fly([{ step: 300, rudder: 10 * DEG }, { step: 360, rudder: 0 }], 2100);
  const yaw = Math.max(...run.states.map((s) => s.yaw));
  const beta = run.states.map((s) => s.beta);
  const mean = beta.slice(1500).reduce((a, b) => a + b, 0) / 600;
  // Peaks of the sideslip between its crossings of the settled mean, after the pulse.
  const peaks: number[] = [];
  let peak = 0;
  let sign = 0;
  for (let i = 360; i < beta.length; i++) {
    const d = beta[i]! - mean;
    if (Math.sign(d) !== sign && sign !== 0) {
      peaks.push(Math.abs(peak));
      peak = 0;
    }
    sign = Math.sign(d);
    if (Math.abs(d) > Math.abs(peak)) peak = d;
  }
  const ratio = peaks[2]! / peaks[0]!; // one full cycle
  const zeta = Math.log(1 / ratio) / (2 * Math.PI);
  console.log(`  rudder 10 deg for 1 s: yaw ${yaw.toFixed(1)} deg; sideslip peaks ${peaks.slice(0, 8).map((p) => p.toFixed(2)).join(" ")} deg; damping ratio about ${zeta.toFixed(2)}`);
  assert.ok(yaw > 3, `yawed only ${yaw} deg`);
  assert.ok(peaks.length >= 6, "no Dutch roll");
  assert.ok(peaks[5]! < 0.4 * peaks[0]!, `the Dutch roll did not decay: ${peaks.slice(0, 6)}`);
  assert.equal(run.frozen + run.yielded, 0);
});

test("the plane flies a scripted circuit headless, and gives the recorded bytes (the hash the native replay checks)", async () => {
  const flight = preparePlaneFlight(PLANE);
  const w0 = new World(await loadCore());
  w0.apply(flight.setup);
  const s0 = planeState(w0, flight);
  w0.free();
  const world = new World(await loadCore());
  const t = performance.now();
  const { recording, pilot, maxSubsteps } = recordCircuit(world, flight);
  const ms = (performance.now() - t) / recording.steps;
  const end = planeState(world, flight);
  world.free();
  const miss = Math.hypot(end.centre[0] - s0.centre[0], end.centre[2] - s0.centre[2]);
  console.log(`  circuit: ${recording.steps} steps, ${pilot.script.length} keys, heading ${pilot.heading.toFixed(1)} deg, ends ${miss.toFixed(1)} m from its start at ${end.height.toFixed(1)} m, ${maxSubsteps} substeps, ${ms.toFixed(3)} ms/step`);
  assert.equal(pilot.done, true, "the pilot did not finish the circuit");
  assert.ok(Math.abs(pilot.heading - 360) < 10, `heading flown ${pilot.heading}`);
  assert.ok(miss < 50, `ends ${miss} m from its start`);
  assert.ok(Math.abs(end.height - START_HEIGHT) < 10, `ends at ${end.height} m`);
  assert.ok(maxSubsteps <= 24);
  // The fixture keeps the ABI it was recorded at (14); every later ABI must give the same bytes
  // after the header's ABI field, so that field alone is compared as "not newer".
  const bytes = encodeRecording(recording);
  const abiOf = (b: Uint8Array): number => new DataView(b.buffer, b.byteOffset).getUint32(8, true);
  assert.ok(abiOf(CIRCUIT_FIXTURE) <= abiOf(bytes));
  const sameAbi = CIRCUIT_FIXTURE.slice();
  sameAbi.set(bytes.subarray(8, 12), 8);
  assert.deepEqual(bytes, sameAbi, "the circuit differs from test/fixtures/plane-circuit.rcrd (re-run scripts/plane-circuit.mjs if the change is meant)");
});
