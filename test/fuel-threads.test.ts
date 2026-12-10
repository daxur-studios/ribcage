/**
 * Purpose: Plan 021, phase 21.6. Every new fuel and staging scene, run in WebAssembly, is taped as
 * a recording (the command lists each step was given) and replays to the same hash. With
 * `RC_TAPE_DIR` set the tapes are saved there, and `core/tests/planet_threads.rs`'s ignored replay
 * test then runs each natively on 1, 2 and 8 threads against the WebAssembly hash; `fuel_cost`
 * (core/examples) times the tall rocket's tape with and without its fuel. scripts/run-21-6-checks.sh
 * runs all three.
 * The scenes: the 21.1 burn to empty, the 21.2 tall rocket burn, the 21.3 two-stage rocket staged
 * on the pad (fuelled, as the craft file of 21.4 builds it), the 21.5 two-stage flight, and the
 * craft page's "Burn to empty" (21.7).
 * Value: the scenes are written by the host's own run functions, unchanged; the tape listens on
 * `World.apply` and `World.step`, so what is taped is exactly what ran.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { DEFAULT_CHECKPOINT_EVERY, encodeRecording, replayRecording, type Recording } from "../src/recording.ts";
import { BURN_EMPTY_STEPS, rocketScenario } from "../src/rocket-page.ts";
import { prepareTwoStage, TWO_STAGE_IMPULSE, TWO_STAGE_LIST } from "../src/staging.ts";
import { runRocketBurn } from "../src/tall-rocket.ts";
import { runTwoStageFlight } from "../src/two-stage-flight.ts";
import { World } from "../src/world.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const ROCKET = readFileSync(new URL("./fixtures/tall-rocket.craft.json", import.meta.url), "utf8");
const DIR = process.env.RC_TAPE_DIR;

/** What a taped world was given: `open[k]` is every byte applied after step k and before step k + 1. */
interface Tape {
  open: Uint8Array[][];
  checkpoints: bigint[];
  steps: number;
}

const tapes = new WeakMap<World, Tape>();
let finished: Recording[] = [];

/**
 * Runs `scene` with every world it makes taped, and returns the recordings of the worlds it freed
 * (or, for a scene that keeps its world, of `keep`).
 */
function taped(scene: () => World | void): Recording[] {
  const proto = World.prototype;
  const { apply, step, free } = proto;
  finished = [];
  proto.apply = function (this: World, batch: CommandBatch) {
    let t = tapes.get(this);
    if (t === undefined) tapes.set(this, (t = { open: [[]], checkpoints: [], steps: 0 }));
    t.open[t.open.length - 1]!.push(batch.bytes.slice());
    return apply.call(this, batch);
  };
  proto.step = function (this: World) {
    let t = tapes.get(this);
    if (t === undefined) tapes.set(this, (t = { open: [[]], checkpoints: [], steps: 0 }));
    const n = step.call(this);
    t.steps++;
    t.open.push([]);
    if (t.steps % DEFAULT_CHECKPOINT_EVERY === 0) t.checkpoints.push(this.stateHash);
    if (t.steps % 600 === 0) heartbeat(t.steps / 60);
    return n;
  };
  proto.free = function (this: World) {
    finish(this);
    free.call(this);
  };
  try {
    const kept = scene();
    if (kept) {
      finish(kept);
      free.call(kept);
    }
  } finally {
    Object.assign(proto, { apply, step, free });
  }
  return finished;
}

function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

/** The recording of a taped world: list 0 is all it was given before step 1, list 1 is empty, list k + 1 what came after step k. */
function finish(w: World) {
  const t = tapes.get(w);
  if (t === undefined) return;
  tapes.delete(w);
  assert.equal(t.open[t.steps]!.length, 0, "a command was sent after the last step");
  const lists = t.steps === 0 ? [cat(t.open[0]!)] : [cat(t.open[0]!), new Uint8Array(0), ...t.open.slice(1, t.steps).map(cat)];
  finished.push({ steps: t.steps, interval: DEFAULT_CHECKPOINT_EVERY, lists, checkpoints: t.checkpoints, finalHash: w.stateHash });
}

const SCENES: [string, (core: Core) => World | void][] = [
  // 21.1: the hand-built fed rocket of test/fuel.test.ts, burned to empty (flameout at step 601).
  ["fuel-burn-to-empty", (core) => {
    const w = new World(core);
    const b = new CommandBatch();
    const spec = { rest: 2, compliance: 1e-7, damping: 5, yieldStrain: 0.2, breakStrain: 0.5 };
    b.addNode(0, 100, 0, 1 / 20, 0.1);
    b.addNode(2, 100, 0, 1 / 95, 0.1);
    b.addBeam(0, 1, spec);
    b.addThruster(0, 1, 3000);
    b.addTank(75, 75);
    b.addTankNodes(0, [[1, 1]]);
    b.addFeed(0, 7.5, [0]);
    b.setThrottle(0, 1);
    w.apply(b);
    for (let s = 0; s < 650; s++) w.step();
    return w;
  }],
  // 21.2: the fuelled tall rocket, 2 s on its clamp, then free to its flameout.
  ["fuel-tall-rocket-burn", (core) => void runRocketBurn(core, ROCKET)],
  // 21.3 and 21.4: the fuelled two-stage rocket on the pad, staged after 2 s, then 2 s on.
  ["fuel-two-stage-pad", (core) => {
    const r = prepareTwoStage(TWO_STAGE_IMPULSE, TWO_STAGE_LIST, true);
    const w = new World(core);
    w.apply(r.setup);
    for (let s = 0; s < 240; s++) {
      if (s === 120) {
        const b = new CommandBatch();
        r.staging.stage(b, w.positions());
        w.apply(b);
      }
      w.step();
    }
    return w;
  }],
  // 21.5: the two-stage flight, lift-off to the upper stage's burnout.
  ["fuel-two-stage-flight", (core) => void runTwoStageFlight(core)],
  // 21.7: the craft page's "Burn to empty", the clamped pad rocket burning its lower tank dry.
  ["fuel-burn-to-empty-pad", (core) => {
    const s = rocketScenario("burnempty", "");
    const w = new World(core);
    w.apply(s.flight.setup);
    for (let k = 0; k < BURN_EMPTY_STEPS; k++) w.step();
    return w;
  }],
];

test("every fuel and staging scene tapes and replays to its own hash in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  if (DIR) mkdirSync(DIR, { recursive: true });
  const cp = new Checkpoints(SCENES.length, "scenes");
  for (const [name, scene] of SCENES) {
    const recs = taped(() => scene(core));
    assert.equal(recs.length, 1, `${name}: one world`);
    const rec = recs[0]!;
    const r = replayRecording(() => new World(core), rec);
    const hex = rec.finalHash.toString(16).padStart(16, "0");
    console.log(`21.6 tape ${name}: ${rec.steps} steps, hash ${hex}, replay ${r.ok && r.hash === rec.finalHash ? "ok" : "DIFFERS"}`);
    assert.ok(r.ok, `${name}: the replay left the recording at ${JSON.stringify(r.mismatch, (_, v) => (typeof v === "bigint" ? v.toString(16) : v))}`);
    assert.equal(r.hash, rec.finalHash, `${name}: the replay's hash`);
    if (DIR) writeFileSync(join(DIR, `${name}.rcrd`), encodeRecording(rec));
    cp.next(name);
  }
});
