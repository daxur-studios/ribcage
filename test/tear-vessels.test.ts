/**
 * Purpose: plan 009, phase 9.11, pieces that separate take their faces with them. On the plane's hard
 * pull (the page's own panels and rig) no triangle stays bound to nodes of two vessels once they have
 * separated, at every step after the first split; before any split the cut mesh is the uncut mesh to
 * 1e-12; the rule is deterministic (two runs, one binding); the core's hash does not change with it.
 * Value: the wreck shows pieces, not stretched faces across the gap.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { craftPanels } from "../src/craft-panels.ts";
import { TearMesh } from "../src/effects/tear.ts";
import { FxRig, type PageReads } from "../src/fx-rig.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { preparePlaneFlight } from "../src/plane-flight.ts";
import { LoadPilot, pullSchedule, trimAt } from "../src/plane-load.ts";
import { skinMesh, type SkinBinding } from "../src/skin.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

const STEPS = 600;

/** Triangles with copies bound to nodes of more than one vessel. */
function spanning(mesh: TearMesh, nodeVessel: ArrayLike<number>): number {
  let n = 0;
  const b = mesh.binding;
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    const seen = new Set<number>();
    for (let j = 0; j < 3; j++) {
      const c = mesh.indices[t * 3 + j]!;
      for (let i = 0; i < 4; i++) seen.add(nodeVessel[b.nodes[c * 4 + i]!]!);
    }
    if (seen.size > 1) n++;
  }
  return n;
}

function skin(b: SkinBinding, nodes: ArrayLike<number>): Float64Array {
  const pos = new Float64Array(b.vertexCount * 3);
  skinMesh(b, nodes, pos, new Float64Array(b.vertexCount * 3));
  return pos;
}

interface Run {
  hash: string;
  maxSpanning: number;
  firstSplit: number;
  spanningAfter: number[];
  versionAt: Map<number, number>;
  closedDiff: number;
  vesselCount: number;
  unresolved: number;
  rebinds: number;
  plainSpanning: number;
  binding: SkinBinding;
  maxFrameMs: number;
  meanMs: number;
}

async function pull(withRig: boolean): Promise<Run> {
  const loaded = loadCraft(PLANE);
  const flight = preparePlaneFlight(PLANE, { speed: 180, trim: trimAt(loaded.craft, 180) });
  const world = new World(await loadCore());
  try {
    world.apply(flight.setup);
    const panels = craftPanels(loaded.craft);
    const rig = withRig
      ? new FxRig({ panels, beamEnds: Uint32Array.from(world.snapshot().beams.ends), segments: world.segments(), engines: loaded.craft.thrusters.map((t) => ({ nodes: [t.tail, t.head] })), groups: [] })
      : null;
    // A twin mesh given only the seams (the 9.2 rule), to show what the vessel rule adds.
    const plain = rig ? new TearMesh({ rest: panels.rest, positions: panels.positions, normals: panels.normals, indices: panels.indices, binding: panels.binding }, rig.tracker.table, { unshared: true }) : null;
    const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
    const run: Run = { hash: "", maxSpanning: 0, firstSplit: -1, spanningAfter: [], versionAt: new Map(), closedDiff: 0, vesselCount: 1, unresolved: 0, rebinds: 0, plainSpanning: 0, binding: null as unknown as SkinBinding, maxFrameMs: 0, meanMs: 0 };
    let worst = 0;
    for (let s = 1; s <= STEPS; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      world.apply(batch);
      world.step();
      if (!rig) continue;
      const vessels = world.vessels();
      const reads: PageReads = { step: s, positions: world.positions(), events: world.events(), vessels, pairs: world.craftPairs(), props: Array.from({ length: vessels.ids }, (_, v) => world.vesselProps(v)), grid: null };
      const before = rig.ms;
      rig.feed(reads);
      worst = Math.max(worst, rig.ms - before);
      const live = new Set(Array.from(vessels.nodeVessel).filter((v) => v !== 0xffffffff));
      if (live.size > 1 && run.firstSplit < 0) run.firstSplit = s;
      run.vesselCount = Math.max(run.vesselCount, live.size);
      const sp = spanning(rig.tear, vessels.nodeVessel);
      run.maxSpanning = Math.max(run.maxSpanning, sp);
      if (run.firstSplit >= 0) run.spanningAfter.push(sp);
      run.versionAt.set(s, rig.tear.version);
      if (live.size === 1) {
        // No split yet: the cut mesh is the uncut mesh (seams closed or open alike is checked in 9.2; here only the closed case).
        if (rig.tear.version === 0) {
          const cut = skin(rig.tear.binding, reads.positions);
          const ref = skin(rig.tear.closedBinding, reads.positions);
          for (let i = 0; i < cut.length; i++) run.closedDiff = Math.max(run.closedDiff, Math.abs(cut[i]! - ref[i]!));
        }
      }
      plain!.sync((k) => rig.tracker.isOpen(k));
      if (s === STEPS) run.plainSpanning = spanning(plain!, vessels.nodeVessel);
    }
    run.hash = String(world.stateHash);
    if (rig) {
      run.unresolved = rig.tear.unresolved;
      run.rebinds = rig.tear.vesselRebinds;
      run.binding = rig.tear.binding;
      run.maxFrameMs = worst;
      run.meanMs = rig.ms / rig.frames;
    }
    return run;
  } finally {
    world.free();
  }
}

test("hard pull: once pieces separate, no triangle is bound across two vessels; before the split nothing changes; deterministic; hash unchanged", async () => {
  const off = await pull(false);
  const a = await pull(true);
  const b = await pull(true);
  assert.equal(a.hash, off.hash, "the layer changed the core's state");
  assert.ok(a.vesselCount >= 3, `the pull should split the craft in at least three (got ${a.vesselCount})`);
  assert.ok(a.firstSplit > 0);
  assert.equal(a.closedDiff < 1e-12, true, `before any split the cut mesh differs from the uncut mesh by ${a.closedDiff}`);
  assert.ok(a.plainSpanning > 100, `without the vessel rule ${a.plainSpanning} triangles still span vessels (the test would not bite otherwise)`);
  assert.equal(a.maxSpanning, 0, `a triangle stayed bound across two vessels`);
  assert.equal(a.unresolved, 0, "every triangle found a vessel with usable nodes");
  assert.ok(a.rebinds > 0);
  assert.ok(a.spanningAfter.length > 100 && a.spanningAfter.every((n) => n === 0));
  // Deterministic: the same run gives the same binding, bit for bit.
  assert.deepEqual(Array.from(b.binding.nodes), Array.from(a.binding.nodes));
  assert.deepEqual(Array.from(b.binding.weights), Array.from(a.binding.weights));
  console.log(`  vessel rule: ${a.vesselCount} vessels, first split at step ${a.firstSplit}, ${a.rebinds} copies rebound (${a.plainSpanning} triangles would span without it), layer ${a.meanMs.toFixed(3)} ms mean, ${a.maxFrameMs.toFixed(2)} ms worst frame over ${STEPS} steps`);
});
