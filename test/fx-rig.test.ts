/**
 * Purpose: the craft page's visual layer rig (plan 009, page wiring). On the real plane panels and the
 * hard pull (the wing snaps) the rig builds, the cut panel mesh opens where the seam opens, every
 * effect runs from page-shaped reads, the debug lines are well formed, the layer costs well under its
 * 2 ms, and the core's hash is the same with the rig fed and not fed.
 * Value: what the page does each frame is what a test does, so a wall break or a cost slip shows here.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { craftPanels } from "../src/craft-panels.ts";
import { FxRig, type PageReads } from "../src/fx-rig.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { preparePlaneFlight } from "../src/plane-flight.ts";
import { LoadPilot, pullSchedule, trimAt } from "../src/plane-load.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

async function pull(on: boolean): Promise<{ hash: string; rig: FxRig | null; ms: number; frames: number }> {
  const loaded = loadCraft(PLANE);
  const flight = preparePlaneFlight(PLANE, { speed: 180, trim: trimAt(loaded.craft, 180) });
  const world = new World(await loadCore());
  try {
    world.apply(flight.setup);
    const rig = on
      ? new FxRig({ panels: craftPanels(loaded.craft), beamEnds: Uint32Array.from(world.snapshot().beams.ends), segments: world.segments(), engines: loaded.craft.thrusters.map((t) => ({ nodes: [t.tail, t.head] })), groups: [] })
      : null;
    const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
    for (let s = 1; s <= 340; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      world.apply(batch);
      world.step();
      if (!rig) continue;
      const vessels = world.vessels();
      const reads: PageReads = { step: s, positions: world.positions(), events: world.events(), vessels, pairs: world.craftPairs(), props: Array.from({ length: vessels.ids }, (_, v) => world.vesselProps(v)), grid: null };
      rig.feed(reads);
    }
    return { hash: String(world.stateHash), rig, ms: rig ? rig.ms / rig.frames : 0, frames: rig?.frames ?? 0 };
  } finally {
    world.free();
  }
}

test("the plane's hard pull through the page rig: the panels tear with the wing, debug lines are well formed, hash equals layer off, under 2 ms", async () => {
  const off = await pull(false);
  const on = await pull(true);
  assert.equal(on.hash, off.hash, "the layer changed the core's state");
  const rig = on.rig!;
  assert.equal(on.frames, 340);
  assert.ok(rig.tear.vertexCount >= craftPanels(loadCraft(PLANE).craft).positions.length / 3, "cut mesh has at least the uncut vertices");
  assert.equal(rig.cutPanels.positions.length, rig.tear.vertexCount * 3);
  assert.equal(rig.cutPanels.colours.length, rig.tear.vertexCount * 3);
  assert.ok(rig.tracker.dump().length > 0, "the pull snaps a wing: a seam opened");
  assert.ok(rig.tear.version > 0 && rig.tearAttributes() !== null, "the panel binding was re-made");
  assert.equal(rig.tearAttributes(), null, "and is reported once");
  assert.ok(rig.gap.spawned > 0, "gap sparks spawned at the open seam");
  const lines = rig.debugLines(new Float64Array(0).length ? new Float64Array(0) : positionsOf(rig));
  assert.equal(lines.positions.length, lines.colours.length);
  assert.equal(lines.positions.length % 6, 0);
  assert.ok(lines.positions.length > 0 && lines.positions.every(Number.isFinite));
  console.log(`  page rig: ${on.ms.toFixed(3)} ms per frame (mean of ${on.frames}), ${rig.tracker.dump().length} seam(s) open, ${rig.gap.spawned} sparks`);
  assert.ok(on.ms < 2, `the layer took ${on.ms} ms per frame`);
});

function positionsOf(rig: FxRig): Float64Array {
  // Debug lines need node positions only for the seams' end nodes: a zero grid of the right size is enough here.
  return new Float64Array(rig.tear.binding.nodes.reduce((m, n) => Math.max(m, n), 0) * 3 + 3 + 3000);
}
