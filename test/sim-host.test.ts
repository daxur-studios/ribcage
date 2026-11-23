/**
 * Purpose: the copy protocol and the pooled step of plan 008, phase 8.11, in Node: islands packed to
 * bytes, solved on other cores (separate WebAssembly instances standing in for pool workers),
 * read back and merged in island order end on the native hashes for 0, 1, 2 and 4 pool lanes.
 * Value: the browser test (test/threads-browser.test.ts) runs the same scenes through real workers;
 * this one pins the protocol where it is fast to debug, and the failure path: a lane that fails
 * stops the simulation for good.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { assignIslands, measureCopyShare, PoolFailure, SimHost, type Lane } from "../src/sim-host.ts";
import { b3ThreadScene, hopperThreadScene, joinThreadScene, recordingThreadScene, type ThreadScene } from "../src/thread-scenes.ts";
import { World } from "../src/world.ts";

const WASM = new Uint8Array(readFileSync(new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url)));
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/** A pool lane on its own core, answering on a later turn as a worker would. */
class CoreLane implements Lane {
  islands = 0;
  failAfter: number;
  readonly #core: Core;
  readonly #h: number;
  constructor(core: Core, failAfter = Infinity) {
    this.#core = core;
    this.#h = core.hostNew();
    this.failAfter = failAfter;
  }
  async solve(tasks: Uint8Array[]): Promise<Uint8Array[]> {
    await new Promise((r) => setTimeout(r, 0));
    if (--this.failAfter < 0) throw new PoolFailure("lane failed (test)");
    this.islands += tasks.length;
    return tasks.map((t) => this.#core.taskRun(this.#h, t)!);
  }
  close(): void {}
}

async function runScene(scene: ThreadScene, pool: number): Promise<{ hash: bigint; pooled: number }> {
  const lanes = await Promise.all(Array.from({ length: pool }, async () => new CoreLane(await Core.load(WASM))));
  const host = new SimHost(await Core.load(WASM), lanes);
  for (let s = 0; s < scene.steps; s++) await host.call("steps", [[concat(scene.before(s))]]);
  const hash = (await host.call("read", ["stateHash"])) as bigint;
  return { hash, pooled: lanes.reduce((n, l) => n + l.islands, 0) };
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

test("islands go to lanes longest first, and weightless ones stay home", () => {
  // Pool lanes first: 9 to lane 1, 5 to lane 2; lane 0 (lightest only when strictly so) takes 3
  // and 3, and the weightless island 1 stays home.
  assert.deepEqual(assignIslands([5, 0, 9, 3, 3], 3), [[1, 3, 4], [2], [0]]);
  assert.deepEqual(assignIslands([4, 4], 2), [[1], [0]]);
  assert.deepEqual(assignIslands([1, 1, 1, 1], 1), [[0, 1, 2, 3]]);
});

const SCENES: [string, () => ThreadScene][] = [
  ["16 hoppers", () => hopperThreadScene(fixture("hard-landing-rigid.rcrd"))],
  ["join and separate", () => joinThreadScene()],
  ["collide-hopper.rcrd", () => recordingThreadScene("collide-hopper", fixture("collide-hopper.rcrd"))],
  ["collide-head-on.rcrd", () => recordingThreadScene("collide-head-on", fixture("collide-head-on.rcrd"))],
];

for (const [name, make] of SCENES) {
  test(`${name} ends on its native hash with 0, 1, 2 and 4 pool lanes`, { timeout: 600_000 }, async () => {
    const scene = make();
    for (const pool of [0, 1, 2, 4]) {
      const { hash, pooled } = await runScene(scene, pool);
      assert.equal(hash, scene.hash, `${pool} pool lanes`);
      if (pool > 0) assert.ok(pooled > 0, `${pool} pool lanes solved no island`);
    }
  });
}

test("a lane that fails stops the simulation, and every later call fails too", async () => {
  const scene = hopperThreadScene(fixture("hard-landing-rigid.rcrd"));
  const host = new SimHost(await Core.load(WASM), [new CoreLane(await Core.load(WASM), 3)]);
  await host.call("apply", [scene.before(0)[0]!]);
  for (let s = 0; s < 3; s++) await host.call("step", []);
  await assert.rejects(host.call("step", []), PoolFailure);
  await assert.rejects(host.call("read", ["stateHash"]), /the simulation stopped/);
});

test("the copy share of a B3 step leaves the step's hash unchanged", async () => {
  const core = await Core.load(WASM);
  const scene = b3ThreadScene(fixture("hard-landing-rigid.rcrd"), 90);
  const plain = new World(core);
  const timed = new World(core);
  for (let s = 0; s < 60; s++) {
    for (const b of scene.before(s)) {
      plain.apply(CommandBatch.fromBytes(b));
      timed.apply(CommandBatch.fromBytes(b));
    }
    plain.step();
    timed.step();
  }
  for (let s = 60; s < 90; s++) plain.step();
  const share = measureCopyShare(timed, 30);
  assert.equal(timed.stateHash, plain.stateHash);
  assert.ok(share.islands > 30, `B3 has many islands (${share.islands} over 30 steps)`);
  console.log(`B3 copy share in Node: ${(100 * share.share).toFixed(1)}% · pack ${share.packMs.toFixed(1)} ms, run ${share.runMs.toFixed(1)}, solve ${share.solveMs.toFixed(1)}, unpack ${share.unpackMs.toFixed(1)} over 30 steps, ${share.islands} islands, ${(share.taskBytes / 30 / 1024).toFixed(0)} KiB out and ${(share.replyBytes / 30 / 1024).toFixed(0)} KiB back per step`);
});

test("a frame call steps like single steps, and hands back the checkpoint hashes and the reads around it", async () => {
  const scene = hopperThreadScene(fixture("hard-landing-rigid.rcrd"));
  const steps = 40;
  const lists = (s: number) => concat(scene.before(s));
  const one = new SimHost(await Core.load(WASM), []);
  const frames = new SimHost(await Core.load(WASM), []);
  await one.call("apply", [scene.before(0)[0]!]);
  await frames.call("apply", [scene.before(0)[0]!]);
  const every = 8;
  const expected: bigint[] = [];
  for (let s = 0; s < steps; s++) {
    await one.call("steps", [[lists(s)]]);
    if ((s + 1) % every === 0) expected.push((await one.call("read", ["stateHash"])) as bigint);
  }
  // The same steps in uneven frames of 1 to 7 lists.
  const got: bigint[] = [];
  let s = 0;
  let size = 1;
  let last = 0n;
  while (s < steps) {
    const k = Math.min(size, steps - s);
    const res = (await frames.call("frame", [{ lists: Array.from({ length: k }, (_, i) => lists(s + i)), start: s, every, before: [["nodeCount"]], after: [["stateHash"], ["nodeCount"]], events: true }])) as { hashes: bigint[]; hash: bigint; before: unknown[]; after: unknown[] };
    got.push(...res.hashes);
    assert.equal(res.after[0], res.hash, "the read after the last step is the frame's hash");
    assert.ok((res.before[0] as number) <= (res.after[1] as number), "the read before the last list is taken before it adds nodes");
    last = res.hash;
    s += k;
    size = size === 7 ? 1 : size + 1;
  }
  assert.deepEqual(got, expected);
  assert.equal(last, (await one.call("read", ["stateHash"])) as bigint);
  const all = (await frames.call("reads", [[["vesselPropsAll"], ["nodeCount"]]])) as unknown[];
  assert.ok(Array.isArray(all[0]) && typeof all[1] === "number");
});
