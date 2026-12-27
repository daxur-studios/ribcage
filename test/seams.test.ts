/**
 * Purpose: plan 009, phase 9.1, seam tables and the tear tracker. On the hopper's hard landing the
 * dump lists the same seams as the core's own broken beams say; a seam is open exactly when all its
 * beams are broken; an interior break leaves its seam closed; the dump is equal run twice (and the
 * native test `core/tests/seam_dump.rs` pins the same dump on 1 and 8 threads).
 * Value: the page knows, from events alone, which seams are open and when.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BEAM_BROKEN, Core, EVENT_BREAK } from "../src/core.ts";
import { frameInput } from "../src/effects/frame-input.ts";
import { BREAK_EVENT, buildSeamTable, SeamTracker, seamColour, seamDebugLines, seamDebugRows } from "../src/effects/seams.ts";
import { decodeRecording } from "../src/recording.ts";
import { dumpSeams } from "../src/seam-dump.ts";
import { World } from "../src/world.ts";
import { Checkpoints } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const FIXTURES = new URL("./fixtures/", import.meta.url);
const load = (name: string) => decodeRecording(new Uint8Array(readFileSync(new URL(name, FIXTURES))));

test("the effect's break event constant is the core's", () => {
  assert.equal(BREAK_EVENT, EVENT_BREAK);
});

// A hand-made craft: segments 0 (root), 1 (child of 0), 2 (child of 1); nodes 0,1 in 0, 2,3 in 1, 4 in 2.
function hand() {
  const nodeSegment = Uint32Array.from([0, 0, 1, 1, 2]);
  const parent = Uint32Array.from([0xffffffff, 0, 1]);
  const seamA = Uint32Array.from([0, 1]);
  const seamB = Uint32Array.from([1, 2]);
  // beams: 0 interior of seg 0 (0-1), 1 interior of seg 1 (2-3), 2 and 3 in seam 0 (1-2, 0-3), 4 in seam 1 (3-4).
  const ends = Uint32Array.from([0, 1, 2, 3, 1, 2, 0, 3, 3, 4]);
  return { seg: { nodeSegment, parent, seamA, seamB }, ends };
}

function breakFrame(step: number, ...beams: number[]) {
  const events = beams.map((index) => ({ kind: EVENT_BREAK, index, step: BigInt(step), value: 0.5 }));
  return frameInput(step, new Float64Array(15), events, {} as never, {} as never);
}

test("the table holds each seam's beams and the two sides' vertices", () => {
  const { seg, ends } = hand();
  const t = buildSeamTable(seg, ends);
  assert.deepEqual(t.seams.map((s) => s.beams), [[2, 3], [4]]);
  assert.deepEqual([...t.seamOfBeam], [-1, -1, 0, 0, 1]);
  assert.deepEqual([...t.seams[0]!.parentVertices], [0, 1]);
  assert.deepEqual([...t.seams[0]!.childVertices], [2, 3, 4]);
  assert.deepEqual([...t.seams[1]!.parentVertices], [0, 1, 2, 3]);
  assert.deepEqual([...t.seams[1]!.childVertices], [4]);
});

test("a seam is open exactly when all its beams are broken; an interior break leaves it closed", () => {
  const { seg, ends } = hand();
  const tr = new SeamTracker(buildSeamTable(seg, ends));
  tr.update(breakFrame(5, 0, 1)); // interior beams only
  assert.deepEqual(tr.dump(), []);
  assert.equal(tr.fraction(0), 0);
  tr.update(breakFrame(6, 2)); // half of seam 0
  assert.deepEqual(tr.dump(), []);
  assert.equal(tr.fraction(0), 0.5);
  tr.update(breakFrame(6, 2)); // a repeated report counts once
  assert.equal(tr.fraction(0), 0.5);
  tr.update(breakFrame(9, 3, 99)); // the rest of seam 0, and a beam the table does not know
  assert.deepEqual(tr.dump(), [{ seam: 0, open_step: 9 }]);
  tr.update(breakFrame(12, 4));
  assert.deepEqual(tr.dump(), [{ seam: 0, open_step: 9 }, { seam: 1, open_step: 12 }]);
});

test("the debug view colours by broken fraction and marks open seams", () => {
  const { seg, ends } = hand();
  const tr = new SeamTracker(buildSeamTable(seg, ends));
  tr.update(breakFrame(3, 2));
  const rows = seamDebugRows(tr);
  assert.deepEqual(rows.map((r) => [r.fraction, r.open]), [[0.5, false], [0, false]]);
  assert.deepEqual(seamColour(0, false), [0, 1, 0]);
  assert.deepEqual(seamColour(0.5, false), [1, 1, 0]);
  assert.deepEqual(seamColour(0.99, true), [1, 1, 1]);
  const lines = seamDebugLines(tr, ends, new Float64Array(15).map((_, i) => i));
  assert.equal(lines.positions.length, 3 * 6);
  assert.equal(lines.colours.length, lines.positions.length);
});

test("hard landings and hopper collision: the dump lists the seams the core's own broken beams say, twice the same", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const recordings = ["hard-landing-rigid.rcrd", "hard-landing.rcrd", "collide-hopper.rcrd"];
  const progress = new Checkpoints(recordings.length * 2, "seam replays");
  for (const name of recordings) {
    const rec = load(name);
    const runs = [1, 2].map((run) => {
      const world = new World(core);
      try {
        const d = dumpSeams(world, rec);
        const snap = world.snapshot().beams;
        // The core's own verdict: a seam is open when every one of its beams carries the broken flag.
        const coreOpen = d.table.seams.filter((s) => s.beams.length > 0 && s.beams.every((b) => (snap.flags[b]! & BEAM_BROKEN) !== 0)).map((s) => s.index);
        const brokenInSeams = d.table.seams.map((s) => s.beams.filter((b) => (snap.flags[b]! & BEAM_BROKEN) !== 0).length);
        progress.next(`${name} run ${run}`);
        return { d, coreOpen, brokenInSeams, hash: world.stateHash };
      } finally {
        world.free();
      }
    });
    const [a, b] = runs as [(typeof runs)[0], (typeof runs)[0]];
    assert.equal(a.hash, rec.finalHash, `${name} ends on its hash`);
    assert.deepEqual(a.d.open.map((o) => o.seam), a.coreOpen, `${name}: open seams equal the core's`);
    assert.deepEqual(a.d.tracker.broken, Uint32Array.from(a.brokenInSeams), `${name}: broken counts equal the core's flags`);
    assert.deepEqual(a.d.open, b.d.open, `${name}: the dump is equal run twice`);
    if (name === "hard-landing-rigid.rcrd") {
      // The same numbers core/tests/seam_dump.rs pins for 1 and 8 threads: legs and frame lose beams, no whole seam opens.
      assert.deepEqual(a.d.table.seams.map((s) => s.beams.length), [24, 24, 24, 24, 40, 12, 12, 12, 12]);
      assert.deepEqual(a.brokenInSeams, [0, 0, 2, 0, 0, 2, 0, 0, 0]);
      assert.deepEqual(a.d.open, []);
    } else if (name === "collide-hopper.rcrd") {
      assert.deepEqual(a.brokenInSeams, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
      assert.deepEqual(a.d.open, []);
    }
  }
});

test("the plane's hard pull: the wing's root seam opens when its last beam breaks, and only then", async () => {
  const { preparePlaneFlight } = await import("../src/plane-flight.ts");
  const { LoadPilot, pullSchedule, trimAt } = await import("../src/plane-load.ts");
  const { loadCraft } = await import("../src/parts/craft-file.ts");
  const { CommandBatch } = await import("../src/commands.ts");
  const { seamTableOf } = await import("../src/seam-dump.ts");
  const { readFrameInput } = await import("../src/effect-feed.ts");
  const plane = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const flight = preparePlaneFlight(plane, { speed: 180, trim: trimAt(loadCraft(plane).craft, 180) });
  const world = new World(core);
  try {
    world.apply(flight.setup);
    const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
    const tracker = new SeamTracker(seamTableOf(world));
    const openAt: Record<number, number> = {};
    for (let s = 1; s <= 340; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      world.apply(batch);
      world.step();
      tracker.update(readFrameInput(world));
      const flags = world.snapshot().beams.flags;
      for (const seam of tracker.table.seams) {
        const allBroken = seam.beams.length > 0 && seam.beams.every((b) => (flags[b]! & BEAM_BROKEN) !== 0);
        assert.equal(tracker.isOpen(seam.index), allBroken, `step ${s}, seam ${seam.index}: the tracker and the core's flags disagree`);
        if (allBroken && openAt[seam.index] === undefined) openAt[seam.index] = s;
      }
    }
    assert.deepEqual(tracker.dump(), [{ seam: 7, open_step: 252 }], "the snapped wing's root seam, at the step it came off");
    // Since the break groups (13.5b) a seam that loses half its beams lets go whole, and in this pull no
    // other seam loses any, so no seam is left partly broken (before, seam 3 opened with others partly cut).
    assert.ok([...tracker.broken].every((n, k) => n === 0 || tracker.isOpen(k)), "only the open seam lost beams");
    for (const o of tracker.dump()) assert.equal(o.open_step, openAt[o.seam], "open_step is the step the core's flags first showed the seam open");
  } finally {
    world.free();
  }
});
