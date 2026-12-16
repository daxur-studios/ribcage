/**
 * Purpose: Plan 022, phase 22.4. Every blast scene, run in WebAssembly, is taped as a recording
 * and replays to the same hash. With `RC_TAPE_DIR` set the tapes are saved there, and
 * `core/tests/planet_threads.rs`'s ignored replay test then runs each natively on 1, 2 and 8
 * threads against the WebAssembly hash. scripts/run-22-4-checks.sh runs both.
 * The scenes: the 22.2 blast near the clad towers and near the bare towers (22.2c), the same towers
 * under a 1 kt nuclear burst (500 t of TNT, 22.2b's travelling front), the 22.3 rocket crash, tank chain and plane crash,
 * and the 22.3b crater on sand.
 * Value: the scenes are built by the same functions their own tests and pages use; the tape
 * listens on `World.apply` and `World.step`, so what is taped is exactly what ran.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { blastAction, buildBareBlastTowers, buildBlastTowers, BLAST_HEIGHT, type BlastLayout } from "../src/blast-scenes.ts";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { CRATER_PRESETS, setCraterRow } from "../src/surface.ts";
import { encodeRecording, replayRecording } from "../src/recording.ts";
import { ACTION_START_STEP } from "../src/scenes3d.ts";
import { buildPlaneCrash, buildRocketCrash, buildTankChain, chainAction, type TankLayout } from "../src/tank-scenes.ts";
import { World } from "../src/world.ts";
import { Checkpoints } from "./progress.ts";
import { taped } from "./tape-world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
const DIR = process.env.RC_TAPE_DIR;
/** The blast scenes' length in test/blast-scenes.test.ts. */
const BLAST_STEPS = 8 * 60;
/** A 1 kt nuclear burst, as the blasts count it: half its yield as TNT (22.2b), in kg. */
const KILOTON_KG = 5e5;
/** Far enough that the front of 22.2b is still travelling, and pushing over many steps, when it passes the far tower. */
const KILOTON_RADIUS = 1000;

/** Builds a scene, then steps it with `action` writing each step's commands, as the scenes' own tests do. */
function run(core: Core, batches: CommandBatch[], steps: number, action: (b: CommandBatch, step: number) => void = () => {}): World {
  const w = new World(core);
  for (const b of batches) assert.equal(w.apply(b).rejected, 0, "the scene builds");
  for (let s = 0; s < steps; s++) {
    const c = new CommandBatch();
    action(c, s);
    assert.equal(w.apply(c).rejected, 0, `step ${s}'s commands`);
    w.step();
  }
  return w;
}

function one(build: (b: CommandBatch) => BlastLayout | TankLayout): CommandBatch[] {
  const b = new CommandBatch();
  build(b);
  return [b];
}

/** test/crater.test.ts's flat sand with the sand crater row, 65 × 65 heights at 0.5 m. */
function sand(): CommandBatch {
  const b = new CommandBatch();
  b.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  b.setSurface(1, 5.0e6, 2.0e4, 0.55, 150e3, 0.5);
  b.allSurfaceCells(new Array<number>(64 * 64).fill(1));
  b.setDeformGrid(-16, -16);
  setCraterRow(b, 1, CRATER_PRESETS.sand);
  return b;
}

const SCENES: [string, (core: Core) => World][] = [
  // 22.2: 400 kg at 1 m beside the clad towers.
  ["blast-clad-towers", (core) => run(core, one((b) => buildBlastTowers(b)), BLAST_STEPS, (c, s) => blastAction(c, s))],
  // 22.2c: the same blast beside the bare frames, whose beams catch it.
  ["blast-bare-towers", (core) => run(core, one((b) => buildBareBlastTowers(b)), BLAST_STEPS, (c, s) => blastAction(c, s))],
  // 22.2b: a 1 kt nuclear burst at the same spot, its front travelling out over both towers.
  ["blast-1kt-towers", (core) => run(core, one((b) => buildBlastTowers(b)), BLAST_STEPS, (c, s) => {
    if (s === ACTION_START_STEP) c.blast(0, BLAST_HEIGHT, 0, KILOTON_KG, KILOTON_RADIUS);
  })],
  // 22.3: tanks dropped at 40, 20 and 5 m/s: blast, burst and hold.
  ["tank-rocket-crash", (core) => run(core, one((b) => buildRocketCrash(b)), 120)],
  // 22.3: one tank set off, the other two following from later steps.
  ["tank-chain", (core) => run(core, one((b) => buildTankChain(b)), ACTION_START_STEP + 60, chainAction)],
  // 22.3: the plane dived into the ground, blasting at its engine.
  ["tank-plane-crash", (core) => run(core, buildPlaneCrash(PLANE).batches, 120)],
  // 22.3b: 100 kg on sand digs its bowl, then a ball dropped into it settles.
  ["crater-sand", (core) => {
    const w = run(core, [sand()], 61, (c, s) => {
      if (s === 0) c.blast(0, 0, 0, 100, 30);
      if (s === 30) c.addNode(1, 1, 0, 1, 0.2);
    });
    return w;
  }],
];

test("every blast scene tapes and replays to its own hash in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  if (DIR) mkdirSync(DIR, { recursive: true });
  const cp = new Checkpoints(SCENES.length, "scenes");
  for (const [name, scene] of SCENES) {
    const recs = taped(() => scene(core));
    assert.equal(recs.length, 1, `${name}: one world`);
    const rec = recs[0]!;
    const r = replayRecording(() => new World(core), rec);
    const hex = rec.finalHash.toString(16).padStart(16, "0");
    console.log(`22.4 tape ${name}: ${rec.steps} steps, hash ${hex}, replay ${r.ok && r.hash === rec.finalHash ? "ok" : "DIFFERS"}`);
    assert.ok(r.ok, `${name}: the replay left the recording at ${JSON.stringify(r.mismatch, (_, v) => (typeof v === "bigint" ? v.toString(16) : v))}`);
    assert.equal(r.hash, rec.finalHash, `${name}: the replay's hash`);
    if (DIR) writeFileSync(join(DIR, `${name}.rcrd`), encodeRecording(rec));
    cp.next(name);
  }
});
