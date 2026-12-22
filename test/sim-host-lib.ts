/**
 * Shared support for `sim-host.test.ts`, `sim-host-hoppers.test.ts` and `sim-host-hoppers-2.test.ts`
 * (Plan 027: split so the 16-hopper pool-lane checks run side by side with the other scenes).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { PoolFailure, SimHost, type Lane } from "../src/sim-host.ts";
import { hopperThreadScene, type ThreadScene } from "../src/thread-scenes.ts";

export const WASM = new Uint8Array(readFileSync(new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url)));
export const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/** A pool lane on its own core, answering on a later turn as a worker would. */
export class CoreLane implements Lane {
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

export async function runScene(scene: ThreadScene, pool: number): Promise<{ hash: bigint; pooled: number }> {
  const lanes = await Promise.all(Array.from({ length: pool }, async () => new CoreLane(await Core.load(WASM))));
  const host = new SimHost(await Core.load(WASM), lanes);
  for (let s = 0; s < scene.steps; s++) await host.call("steps", [[concat(scene.before(s))]]);
  const hash = (await host.call("read", ["stateHash"])) as bigint;
  return { hash, pooled: lanes.reduce((n, l) => n + l.islands, 0) };
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

/** Registers one test per pool lane count for the 16-hopper thread scene. */
export function registerHopperPoolTests(pools: readonly number[]): void {
  for (const pool of pools) {
    test(`16 hoppers ends on its native hash with ${pool} pool lanes`, { timeout: 600_000 }, async () => {
      const scene = hopperThreadScene(fixture("hard-landing-rigid.rcrd"));
      const { hash, pooled } = await runScene(scene, pool);
      assert.equal(hash, scene.hash, `${pool} pool lanes`);
      if (pool > 0) assert.ok(pooled > 0, `${pool} pool lanes solved no island`);
    });
  }
}
