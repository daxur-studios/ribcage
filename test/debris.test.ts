/**
 * Purpose: plan 009, phase 9.5, small wreckage becomes GPU debris. A chosen piece (9.4) hands off one way:
 * its nodes stop being drawn as simulation, debris starts within a node radius of its centre at its
 * velocity, flies ballistically and rests on the ground; the pool is bounded and recycles oldest first;
 * the CPU twin and the shader's 32-bit copy agree; the same frames give the same pool twice; the layer
 * leaves the recorded hashes alone; and the cost per frame is stated against the 2 ms budget.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { readFrameInput } from "../src/effect-feed.ts";
import { DebrisEffect, GRAVITY_HALF, NODE_RADIUS, POOL, debrisAt, debrisAtF32, drawnNodeCount } from "../src/effects/debris.ts";
import { DebrisSelect } from "../src/effects/debris-select.ts";
import { frameInput, type FrameInput } from "../src/effects/frame-input.ts";
import { EffectLayer } from "../src/effects/layer.ts";
import { decodeRecording, Player } from "../src/recording.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));
const noPairs = { kind: new Uint32Array(0), a: new Uint32Array(0), b: new Uint32Array(0), gap: new Float64Array(0), pa: new Float64Array(0), pb: new Float64Array(0) };

type V = [nodes: number, mass: number, vx: number, y: number];

/** Vessels as [nodes, mass, vx, centre y]; flat ground at `ground` (a deform grid), or none. */
function frame(step: number, vs: V[], ground: number | null = 0): FrameInput {
  const nodeVessel: number[] = [];
  const pos: number[] = [];
  vs.forEach(([n, , , y], v) => {
    for (let i = 0; i < n; i++) {
      nodeVessel.push(v);
      pos.push(v * 3 + (i % 2) * 0.1, y, 0);
    }
  });
  const props = vs.map(([, mass, vx]) => ({ mass, momentum: [mass * vx, 0, 0] as [number, number, number], spin: [0, 0, 0] as [number, number, number] }));
  const vessels = { ids: vs.length, nodeVessel: Uint32Array.from(nodeVessel), segmentVessel: new Uint32Array(0), checks: [] };
  const g = ground === null ? undefined : { deform: { x0: -1000, z0: -1000, cell: 100, heights: new Float64Array(21 * 21).fill(ground) } };
  return frameInput(step, Float64Array.from(pos), [], vessels, noPairs, props, g);
}

const make = (pool?: number) => {
  const sel = new DebrisSelect(new Uint32Array(0));
  return { sel, fx: new DebrisEffect(sel, pool === undefined ? {} : { pool }) };
};

/** A large vessel and a settled 6-node piece (0.1 m/s); and one far below the scene moving at 2 m/s. */
const SETTLED: V[] = [[100, 5000, 0, 5], [6, 10, 0.1, 5]];
const LOST: V[] = [[100, 5000, 0, 5], [6, 10, 2, -200]];

test("a chosen piece hands off one way: its nodes leave the drawn count, never return", () => {
  const { sel, fx } = make();
  let handedAt = -1;
  for (let s = 1; s <= 80; s++) {
    const f = frame(s, SETTLED);
    fx.update(f);
    if (handedAt < 0 && sel.chosen.includes(1)) handedAt = s;
    assert.equal(drawnNodeCount(f, fx), handedAt < 0 ? 106 : 100, `step ${s}`);
  }
  assert.equal(handedAt, 30, "the piece qualifies at its 30th resting step");
  assert.equal(fx.spawned, 4, "four chunks per piece at most");
  // Later the piece moves fast; it stays handed over and nothing more spawns.
  fx.update(frame(81, [[100, 5000, 0, 5], [6, 10, 30, 5]]));
  assert.equal(drawnNodeCount(frame(81, SETTLED), fx), 100);
  assert.equal(fx.spawned, 4);
});

test("debris starts within a node radius of the piece's centre, at its velocity", () => {
  const { fx } = make();
  fx.update(frame(1, LOST));
  assert.equal(fx.spawned, 4);
  const centre = [3 + 0.05, -200, 0];
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.hypot(fx.p0[i * 3]! - centre[0]!, fx.p0[i * 3 + 1]! - centre[1]!, fx.p0[i * 3 + 2]! - centre[2]!) <= NODE_RADIUS + 1e-12);
    assert.deepEqual([fx.v0[i * 3], fx.v0[i * 3 + 1], fx.v0[i * 3 + 2]], [2, 0, 0], "the piece's momentum over its mass");
    assert.equal(fx.born[i], 1);
    assert.equal(fx.vessel[i], 1);
  }
  const out = new Float64Array(3);
  debrisAt(fx.p0.subarray(0, 3), fx.v0.subarray(0, 3), 0, fx.landAge[0]!, out);
  assert.deepEqual([...out], [...fx.p0.subarray(0, 3)], "at age 0 it is where it started");
});

test("debris flies ballistically and rests on the ground", () => {
  const { fx } = make();
  for (let s = 1; s <= 30; s++) fx.update(frame(s, SETTLED, 1));
  const born = fx.born[0]!;
  const land = fx.landAge[0]!;
  assert.ok(land > 0 && land < 5, `lands after ${land} s`);
  const at = (step: number) => {
    const o = new Float64Array(3);
    debrisAt(fx.p0.subarray(0, 3), fx.v0.subarray(0, 3), (step - born) / 60, land, o);
    return o;
  };
  const mid = at(born + 10);
  assert.ok(mid[1]! < fx.p0[1]! && mid[1]! > 1, "falling in the air");
  const a = at(born + 600);
  const b = at(born + 6000);
  assert.deepEqual([...a], [...b], "at rest it stays put");
  assert.ok(Math.abs(a[1]! - 1.1) < 1e-9, "resting a radius above the ground");
});

test("no ground read: debris keeps falling and never rests", () => {
  const { fx } = make();
  fx.update(frame(1, LOST, null));
  assert.ok(fx.landAge[0]! >= 1e8);
});

test("the pool is bounded under 10000 spawn attempts and recycles oldest first", () => {
  const { fx } = make();
  assert.equal(POOL, 4096);
  assert.equal(fx.pool, 4096);
  // Every frame adds 2000 new two-node pieces below the scene (each qualifies at once); 6000 pieces make 12000 attempts.
  const many = (n: number): V[] => [[100, 5000, 0, 5], ...Array.from({ length: n }, (): V => [2, 1, 0, -300])];
  const step = 3;
  for (let s = 1; s <= step; s++) fx.update(frame(s, many(2000 * s)));
  assert.ok(fx.attempts >= 10000);
  assert.equal(fx.liveCount(), 4096);
  const steps = [...fx.born].filter((b) => b >= 0);
  assert.equal(Math.max(...steps), step);
  assert.ok(![...fx.born].includes(1), "the first pieces were recycled");
  let drops = 0;
  for (let i = 1; i < fx.born.length; i++) if (fx.born[i]! < fx.born[i - 1]!) drops++;
  assert.ok(drops <= 1, "born steps increase round the ring (one seam at the head)");
  const small = make(64);
  for (let s = 1; s <= 50; s++) small.fx.update(frame(s, many(2 * s)));
  assert.equal(small.fx.liveCount(), 64);
});

test("the CPU twin and the shader's 32-bit copy agree", () => {
  const { fx } = make();
  for (let s = 1; s <= 35; s++) fx.update(frame(s, [[100, 5000, 0, 5], [12, 30, 0, 3000]], 7));
  const a = new Float64Array(3);
  const b = new Float64Array(3);
  let worst = 0;
  let n = 0;
  for (let i = 0; i < fx.pool; i++) {
    if (fx.vessel[i]! < 0) continue;
    for (const age of [0, 0.5, 2, 10, 100]) {
      debrisAt(fx.p0.subarray(i * 3, i * 3 + 3), fx.v0.subarray(i * 3, i * 3 + 3), age, fx.landAge[i]!, a);
      debrisAtF32(fx.p0.subarray(i * 3, i * 3 + 3), fx.v0.subarray(i * 3, i * 3 + 3), age, fx.landAge[i]!, b);
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(a[k]! - b[k]!));
      n++;
    }
  }
  assert.ok(n > 0);
  assert.ok(worst < 0.05, `32-bit copy is ${worst} m off`);
  assert.equal(GRAVITY_HALF, -4.905);
  console.log(`  twin vs 32-bit copy over ${n} samples: worst ${worst.toExponential(1)} m`);
});

test("the same frames give the same pool twice, paused frames change nothing", () => {
  const go = (rep: number) => {
    const { fx } = make();
    for (let s = 1; s <= 60; s++) for (let r = 0; r < rep; r++) fx.update(frame(s, [...SETTLED, [3, 4, 0, -200]]));
    return fx.snapshot();
  };
  assert.deepEqual(go(1), go(1));
  assert.deepEqual(go(3), go(1));
});

test("debug view: rows per piece, rest markers, counts", () => {
  const { fx } = make();
  for (let s = 1; s <= 40; s++) fx.update(frame(s, SETTLED, 0));
  const d = fx.debug(40);
  assert.equal(d.total, 4);
  assert.equal(d.pieces.length, 1);
  assert.equal(d.pieces[0]!.vessel, 1);
  assert.equal(d.pieces[0]!.chunks, 4);
  assert.equal(d.lines.positions.length, 4 * 6);
  assert.equal(d.handedNodes, 6);
});

// ---- recordings: the hash is the layer's to leave alone -----------------------------------------

for (const name of ["collide-hopper.rcrd", "hard-landing-rigid.rcrd"]) {
  test(`${name}: layer on gives the recorded hash and the pool is the same twice`, async () => {
    const rec = decodeRecording(new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))));
    const once = async (on: boolean) => {
      const world = new World(await loadCore());
      try {
        const player = new Player(world, rec);
        player.start();
        const sel = new DebrisSelect(world.snapshot().beams.ends, { maxMass: 1e9 });
        const fx = new DebrisEffect(sel);
        const layer = new EffectLayer([fx]);
        layer.enabled = on;
        while (!player.done) {
          player.advance();
          layer.frame(readFrameInput(world));
        }
        assert.equal(player.mismatch, null);
        assert.equal(world.stateHash, rec.finalHash);
        return fx.snapshot();
      } finally {
        world.free();
      }
    };
    const a = await once(true);
    assert.deepEqual(a, await once(true));
    await once(false);
  });
}

// ---- cost ---------------------------------------------------------------------------------------

test("cost per frame stays far inside the 2 ms budget, with pieces handing off", () => {
  const frames: FrameInput[] = [];
  for (let s = 1; s <= 400; s++) {
    const vs: V[] = [[3000, 5e5, 0, 5]];
    for (let k = 0; k < 30; k++) vs.push([4, 5, 0, k % 3 === 0 ? -300 : 5]);
    frames.push(frame(s, vs));
  }
  const { fx } = make();
  const t0 = performance.now();
  for (const f of frames) fx.update(f);
  const mean = (performance.now() - t0) / frames.length;
  console.log(`  debris effect: ${mean.toFixed(3)} ms per frame (mean of ${frames.length}, a 3000-node vessel and 30 pieces), budget 2 ms for the whole layer`);
  assert.ok(mean < 2);
});
