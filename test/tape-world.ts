/**
 * Tapes worlds as recordings (the command lists each step was given) by listening on `World.apply`
 * and `World.step`, so what is taped is exactly what ran. Shared by the thread-determinism tests
 * (Plan 021 phase 21.6, Plan 022 phase 22.4): they tape scenes in WebAssembly, replay each tape to its
 * own hash, and with `RC_TAPE_DIR` set save it for `core/tests/planet_threads.rs`'s ignored replay
 * test, which runs each natively on 1, 2 and 8 threads against the WebAssembly hash.
 */
import assert from "node:assert/strict";
import type { CommandBatch } from "../src/commands.ts";
import { DEFAULT_CHECKPOINT_EVERY, type Recording } from "../src/recording.ts";
import { World } from "../src/world.ts";
import { heartbeat } from "./progress.ts";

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
export function taped(scene: () => World | void): Recording[] {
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
