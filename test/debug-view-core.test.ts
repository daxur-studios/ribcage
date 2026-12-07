import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { Core, DEBUG, DEBUG_RECORD_F32 } from "../src/core.ts";
import { decodeRecording, Player, type Recording } from "../src/recording.ts";
import { World } from "../src/world.ts";
import { Checkpoints } from "./progress.ts";

// Plan 026, phase 26.1 in WebAssembly: replaying a recording while writing the debug view (every
// core category, or one category a step) after each step ends on the recorded hash, and the
// records read back as the layout says. Native: core/tests/debug_view.rs.
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (name: string): Recording => {
  const raw = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  return decodeRecording(new Uint8Array(name.endsWith(".gz") ? gunzipSync(raw) : raw));
};

/** Replays `rec`, calling `writeDebug(mask(step))` after setup and after every step. */
function replayDrawing(core: Core, rec: Recording, mask: (k: number) => number): { hash: bigint; ok: boolean; seen: Set<number> } {
  const world = new World(core);
  const seen = new Set<number>();
  try {
    const p = new Player(world, rec);
    p.start();
    const origin: [number, number, number] = [0.5, -1, 2];
    const draw = (): void => {
      const buf = core.writeDebug(world.host, mask(p.step), origin);
      assert.equal(buf.length % DEBUG_RECORD_F32, 0);
      for (let k = 0; k < buf.length; k += DEBUG_RECORD_F32) {
        const kind = buf[k]!, cat = buf[k + 1]!;
        assert.ok(kind >= 0 && kind <= 3 && Number.isInteger(kind), `kind ${kind}`);
        assert.ok(mask(p.step) & (1 << cat), `category ${cat} not asked for`);
        seen.add(cat);
      }
    };
    draw();
    while (!p.done) {
      p.advance();
      draw();
    }
    return { hash: world.stateHash, ok: p.mismatch === null && p.rejected === 0, seen };
  } finally {
    world.free();
  }
}

const SCENES = ["planet-raft.rcrd.gz", "mech-unit.rcrd", "collide-hopper.rcrd"];

test("writing the debug view every step keeps each recording's hash in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const cp = new Checkpoints(SCENES.length * 2, "replays");
  for (const name of SCENES) {
    const rec = fixture(name);
    const all = replayDrawing(core, rec, () => DEBUG.core);
    assert.ok(all.ok, `${name}: replay with every category differs`);
    assert.equal(all.hash, rec.finalHash, `${name}: hash with every category`);
    cp.next(`${name} all`);
    const cycle = replayDrawing(core, rec, (k) => 1 << (k % 9));
    assert.ok(cycle.ok && cycle.hash === rec.finalHash, `${name}: one category a step changes the hash`);
    cp.next(`${name} cycle`);
    console.log(`${name}: ${rec.steps} steps, categories seen ${[...all.seen].sort().join(",")}`);
  }
});

test("mask 0 writes nothing", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  try {
    assert.equal(core.writeDebug(world.host, 0).length, 0);
    assert.equal(core.writeDebug(world.host, DEBUG.effects).length, 0, "effects are the host's");
  } finally {
    world.free();
  }
});
