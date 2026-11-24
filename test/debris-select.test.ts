/**
 * Purpose: plan 009, phase 9.4, debris selection. The rule (at most 12 nodes, under 40 kg, island with no
 * larger vessel, settled or left the scene) is checked on synthetic frames (a large vessel never qualifies,
 * a touching piece waits until it separates, a hand-off is one-way) and on the collision recordings against
 * a by-hand re-computation of the rule, twice the same, with the hash unchanged by the layer.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { readFrameInput } from "../src/effect-feed.ts";
import { DebrisSelect, MAX_MASS, MAX_NODES, SETTLE_SPEED, SETTLE_STEPS, TOUCH_GAP } from "../src/effects/debris-select.ts";
import { frameInput, type FrameInput } from "../src/effects/frame-input.ts";
import { decodeRecording, Player } from "../src/recording.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const FIXTURES = new URL("./fixtures/", import.meta.url);
let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

const noPairs = { kind: new Uint32Array(0), a: new Uint32Array(0), b: new Uint32Array(0), gap: new Float64Array(0), pa: new Float64Array(0), pb: new Float64Array(0) };

/** A synthetic frame: vessels given as [nodes, mass, speed]; nodes are numbered in vessel order. */
function frame(step: number, vs: [number, number, number][], pairs: { a: number; b: number; gap: number }[] = []): FrameInput {
  const nodeVessel: number[] = [];
  vs.forEach(([n], v) => {
    for (let i = 0; i < n; i++) nodeVessel.push(v);
  });
  const positions = new Float64Array(3 * nodeVessel.length).fill(1);
  const props = vs.map(([, mass, speed]) => ({ mass, momentum: [mass * speed, 0, 0] as [number, number, number], spin: [0, 0, 0] as [number, number, number] }));
  const first = vs.map((_, v) => nodeVessel.indexOf(v));
  const p = {
    kind: new Uint32Array(pairs.map(() => 0)),
    a: new Uint32Array(pairs.map((x) => first[x.a]!)),
    b: new Uint32Array(pairs.map((x) => first[x.b]!)),
    gap: new Float64Array(pairs.map((x) => x.gap)),
    pa: new Float64Array(3 * pairs.length),
    pb: new Float64Array(3 * pairs.length),
  };
  const vessels = { ids: vs.length, nodeVessel: Uint32Array.from(nodeVessel), segmentVessel: new Uint32Array(0), checks: [] };
  return frameInput(step, positions, [], vessels, pairs.length ? p : noPairs, props);
}

function run(vs: [number, number, number][], steps: number, pairsAt: (s: number) => { a: number; b: number; gap: number }[]): { fx: DebrisSelect; chosenAt: number[][] } {
  const fx = new DebrisSelect(new Uint32Array(0));
  const chosenAt: number[][] = [];
  for (let s = 1; s <= steps; s++) {
    fx.update(frame(s, vs, pairsAt(s)));
    chosenAt.push(fx.chosen);
  }
  return { fx, chosenAt };
}

test("the numbers are the plan's assumptions", () => {
  assert.equal(MAX_NODES, 12);
  assert.equal(MAX_MASS, 40);
});

test("a large vessel never qualifies, by nodes or by mass, however long it rests", () => {
  const { fx } = run([[13, 10, 0], [8, 400, 0], [8, 10, 0]], SETTLE_STEPS + 20, () => []);
  assert.deepEqual(fx.chosen, [2]);
  assert.equal(run([[12, 39.9, 0]], SETTLE_STEPS, () => []).fx.chosen.length, 1);
  assert.equal(run([[12, 40, 0]], SETTLE_STEPS + 5, () => []).fx.chosen.length, 0);
});

test("a piece qualifies only once settled; a moving piece waits", () => {
  const { chosenAt } = run([[4, 5, 0]], SETTLE_STEPS + 2, () => []);
  assert.deepEqual(chosenAt[SETTLE_STEPS - 2], []);
  assert.deepEqual(chosenAt[SETTLE_STEPS - 1], [0]);
  assert.equal(run([[4, 5, SETTLE_SPEED + 0.1]], 200, () => []).fx.chosen.length, 0);
});

test("a piece touching a large craft does not qualify until it separates", () => {
  const touchUntil = SETTLE_STEPS + 10;
  const { chosenAt } = run([[40, 900, 0], [4, 5, 0]], touchUntil + 3, (s) => [{ a: 0, b: 1, gap: s <= touchUntil ? TOUCH_GAP : TOUCH_GAP + 0.01 }]);
  assert.deepEqual(chosenAt[touchUntil - 1], []);
  assert.deepEqual(chosenAt[touchUntil], [1]);
  // A chain through another piece counts as the same island.
  const chain = run([[40, 900, 0], [4, 5, 0], [3, 2, 0]], 100, () => [{ a: 0, b: 1, gap: 0 }, { a: 1, b: 2, gap: 0 }]);
  assert.deepEqual(chain.fx.chosen, []);
  // Two pieces touching each other and no large craft do qualify.
  assert.deepEqual(run([[4, 5, 0], [3, 2, 0]], 40, () => [{ a: 0, b: 1, gap: 0 }]).fx.chosen, [0, 1]);
});

test("a hand-off is one-way: a chosen piece never returns, even when it touches a large craft or moves", () => {
  const fx = new DebrisSelect(new Uint32Array(0));
  for (let s = 1; s <= SETTLE_STEPS; s++) fx.update(frame(s, [[40, 900, 0], [4, 5, 0]]));
  assert.deepEqual(fx.chosen, [1]);
  for (let s = SETTLE_STEPS + 1; s < SETTLE_STEPS + 20; s++) {
    fx.update(frame(s, [[40, 900, 0], [4, 5, 30]], [{ a: 0, b: 1, gap: 0 }]));
    assert.deepEqual(fx.chosen, [1]);
  }
  assert.equal(fx.debug.rows.find((r) => r.vessel === 1)!.state, 2);
  assert.equal(fx.counts.at(-1)!.chosen, 1);
  assert.equal(fx.counts.reduce((s, c) => s + c.added, 0), 1);
});

test("a piece below the scene counts as left without resting", () => {
  const fx = new DebrisSelect(new Uint32Array(0));
  const f = frame(1, [[4, 5, 40]]);
  const low = frameInput(1, new Float64Array(12).map((_, i) => (i % 3 === 1 ? -500 : 0)), [], f.vessels, noPairs, f.props);
  fx.update(low);
  assert.deepEqual(fx.chosen, [0]);
});

/** The rule by hand from the raw frames, independent of the module's own helpers. */
function byHand(frames: FrameInput[], ends: Uint32Array, maxMass = 40): number[][] {
  const rest = new Map<number, number>();
  const chosen = new Set<number>();
  const out: number[][] = [];
  for (const f of frames) {
    const ids = f.vessels.ids;
    const nv = f.vessels.nodeVessel;
    const cnt: number[] = new Array(ids).fill(0);
    const cx: number[] = new Array(ids).fill(0);
    const cy: number[] = new Array(ids).fill(0);
    const cz: number[] = new Array(ids).fill(0);
    nv.forEach((v, i) => {
      if (v < ids) {
        cnt[v]++;
        cx[v] += f.positions[3 * i]!;
        cy[v] += f.positions[3 * i + 1]!;
        cz[v] += f.positions[3 * i + 2]!;
      }
    });
    const big = new Set<number>();
    const small = new Set<number>();
    const settled = new Set<number>();
    for (let v = 0; v < ids; v++) {
      const p = f.props![v]!;
      if (cnt[v] === 0 || !(p.mass > 0)) continue;
      if (cnt[v]! <= 12 && p.mass < maxMass) small.add(v);
      else big.add(v);
      const sp = Math.hypot(...p.momentum) / p.mass;
      rest.set(v, sp < 0.5 ? (rest.get(v) ?? 0) + 1 : 0);
      if (rest.get(v)! >= 30 || cy[v]! / cnt[v]! < -100 || Math.hypot(cx[v]!, cy[v]!, cz[v]!) / cnt[v]! > 5000) settled.add(v);
    }
    const adj = new Map<number, Set<number>>();
    const link = (a: number, b: number) => {
      if (!adj.has(a)) adj.set(a, new Set());
      if (!adj.has(b)) adj.set(b, new Set());
      adj.get(a)!.add(b);
      adj.get(b)!.add(a);
    };
    const pr = f.pairs;
    for (let i = 0; i < pr.kind.length; i++) {
      if (pr.gap[i]! > 0.05) continue;
      const nodeOf = (k: number, side: number, x: number) => (k === 2 || (k === 1 && side === 1) ? ends[2 * x]! : x);
      const a = nv[nodeOf(pr.kind[i]!, 0, pr.a[i]!)]!;
      const b = nv[nodeOf(pr.kind[i]!, 1, pr.b[i]!)]!;
      if (a < ids && b < ids && a !== b) link(a, b);
    }
    for (const v of small) {
      if (!settled.has(v)) continue;
      const seen = new Set([v]);
      const stack = [v];
      let ok = true;
      while (stack.length) {
        const x = stack.pop()!;
        if (big.has(x)) ok = false;
        for (const y of adj.get(x) ?? []) if (!seen.has(y)) { seen.add(y); stack.push(y); }
      }
      if (ok) chosen.add(v);
    }
    out.push([...chosen].sort((a, b) => a - b));
  }
  return out;
}

async function replay(name: string, on: boolean, maxMass = 40): Promise<{ hash: unknown; frames: FrameInput[]; ends: Uint32Array<ArrayBufferLike>; fx: DebrisSelect | null; perStep: number[][] }> {
  const world = new World(await loadCore());
  try {
    const rec = decodeRecording(new Uint8Array(readFileSync(new URL(name, FIXTURES))));
    const player = new Player(world, rec);
    player.start();
    const frames: FrameInput[] = [];
    let fx: DebrisSelect | null = null;
    let ends: Uint32Array = new Uint32Array(0);
    const perStep: number[][] = [];
    while (!player.done) {
      player.advance();
      if (!on) continue;
      if (!fx) {
        ends = world.snapshot().beams.ends;
        fx = new DebrisSelect(ends, { maxMass });
      }
      const f = readFrameInput(world);
      frames.push(f);
      fx.update(f);
      perStep.push(fx.chosen);
    }
    return { hash: world.stateHash, frames, ends, fx, perStep };
  } finally {
    world.free();
  }
}

for (const name of ["collide-hopper.rcrd", "collide-head-on.rcrd", "hard-landing-rigid.rcrd"]) {
  test(`${name}: the chosen set is what the rule says by hand, the same twice, hash unchanged`, async () => {
    const off = await replay(name, false);
    const a = await replay(name, true);
    const b = await replay(name, true);
    assert.equal(a.hash, off.hash, "layer on changes the hash");
    assert.deepEqual(a.perStep, byHand(a.frames, a.ends));
    assert.deepEqual(a.perStep, b.perStep);
    assert.deepEqual(a.fx!.counts, b.fx!.counts);
    for (let i = 1; i < a.perStep.length; i++) for (const v of a.perStep[i - 1]!) assert.ok(a.perStep[i]!.includes(v), "one-way");
    a.fx!.counts.forEach((c, i) => assert.equal(c.chosen, a.perStep[i]!.length));
    // On these scenes the largest fragment (12 nodes, 89 kg) is over the cap, so nothing is chosen at 40 kg; with the cap raised to 100 kg
    // the by-hand set must still equal the rule's (the fragment may still be moving or touching, so it may stay empty).
    const loose = await replay(name, true, 100);
    assert.deepEqual(loose.perStep, byHand(loose.frames, loose.ends, 100));
    assert.deepEqual(a.fx!.chosen, [], "no piece on the committed scenes is under 40 kg");
    const last = a.frames.at(-1)!;
    for (const v of a.fx!.chosen) assert.ok(last.props![v]!.mass < 40);
  });
}
