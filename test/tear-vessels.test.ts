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
import { HOME_WEIGHT_SUM, MAX_WEIGHT_SUM, TearMesh } from "../src/effects/tear.ts";
import { FxRig, type PageReads } from "../src/fx-rig.ts";
import type { PanelSet } from "../src/panels3d.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { preparePlaneFlight } from "../src/plane-flight.ts";
import { LoadPilot, pullSchedule, trimAt } from "../src/plane-load.ts";
import { NODE_TEXTURE_WIDTH, nodeTextureRows, packNodeTexture, shadeVertexF32, skinAttributes, skinMesh, type SkinAttributes, type SkinBinding } from "../src/skin.ts";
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

/** Total area of the triangles `idx` over positions `p`. */
function area(p: ArrayLike<number>, idx: ArrayLike<number>): number {
  let sum = 0;
  for (let t = 0; t < idx.length / 3; t++) {
    const a = idx[t * 3]! * 3;
    const b = idx[t * 3 + 1]! * 3;
    const c = idx[t * 3 + 2]! * 3;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    sum += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return sum;
}

/** One plate at the last step, as the page draws it: rest area, area with the layer on and off, centre shift. */
interface Plate {
  panel: number;
  vessels: number;
  rest: number;
  on: number;
  off: number;
  shift: number;
}

/**
 * Every plate as the page draws it: the attributes the page holds (`makePanels` with the cut copy's
 * closed binding, then each `tearAttributes()` handed to `rebindPanels`) shaded with the shader's own
 * maths over the node texture, against the uncut mesh's attributes (effects off) shaded the same way.
 */
function plates(rig: FxRig, panels: PanelSet, cells: readonly { tets: readonly (readonly number[])[] }[], pageAttr: SkinAttributes, nodes: Float64Array, nodeVessel: ArrayLike<number>): Plate[] {
  const tex = new Float32Array(NODE_TEXTURE_WIDTH * nodeTextureRows(nodes.length / 3) * 4);
  packNodeTexture(nodes, tex);
  const shade = (attr: SkinAttributes, n: number) => {
    const out = new Float64Array(n * 3);
    const o = new Float64Array(6);
    for (let v = 0; v < n; v++) {
      shadeVertexF32(tex, attr, v, o);
      out.set(o.subarray(0, 3), v * 3);
    }
    return out;
  };
  const on = shade(pageAttr, rig.tear.vertexCount);
  const off = shade(skinAttributes(panels.binding), panels.positions.length / 3);
  const panelOf = (v: number) => {
    let k = 0;
    while (v >= panels.panelStart[k + 1]!) k++;
    return k;
  };
  const sum = (p: ArrayLike<number>, idx: ArrayLike<number>, src: (v: number) => number) => {
    const r = cells.map(() => ({ a: 0, c: [0, 0, 0] }));
    for (let t = 0; t < idx.length / 3; t++) {
      const tri = [idx[t * 3]!, idx[t * 3 + 1]!, idx[t * 3 + 2]!];
      const A = area(p, tri);
      const e = r[panelOf(src(tri[0]!))]!;
      e.a += A;
      for (let j = 0; j < 3; j++) e.c[j]! += (A * (p[tri[0]! * 3 + j]! + p[tri[1]! * 3 + j]! + p[tri[2]! * 3 + j]!)) / 3;
    }
    return r;
  };
  const onSum = sum(on, rig.tear.indices, (v) => rig.tear.source[v]!);
  const offSum = sum(off, panels.indices, (v) => v);
  const restSum = sum(rig.cutPanels.positions, rig.tear.indices, (v) => rig.tear.source[v]!);
  return cells.map((cell, k) => {
    const n = onSum[k]!, f = offSum[k]!;
    const shift = Math.hypot(...[0, 1, 2].map((j) => n.c[j]! / Math.max(n.a, 1e-12) - f.c[j]! / Math.max(f.a, 1e-12)));
    return { panel: k, vessels: new Set(cell.tets.flat().map((x) => nodeVessel[x]!)).size, rest: restSum[k]!.a, on: n.a, off: f.a, shift };
  });
}

/** One piece at the last step: the rest area of the faces lying wholly on it, how much of that is drawn, and drawn elsewhere. */
interface Piece {
  vessel: number;
  nodes: number;
  own: number;
  drawn: number;
  away: number;
}

/**
 * Plan 010, phase 10.3c: per piece, as the page draws it. A face lies on a piece when the node nearest each of its
 * three corners at rest belongs to that piece (faces across a break, the crack ring, are excluded). Such a face is
 * drawn when the shader gives it any area, and drawn at home when its drawn centre is within 3 m of a node of its piece.
 */
function pieces(rig: FxRig, panels: PanelSet, pageAttr: SkinAttributes, nodes: Float64Array, nodeVessel: ArrayLike<number>): Piece[] {
  const count = nodes.length / 3;
  const tex = new Float32Array(NODE_TEXTURE_WIDTH * nodeTextureRows(count) * 4);
  packNodeTexture(nodes, tex);
  const on = new Float64Array(rig.tear.vertexCount * 3);
  const o = new Float64Array(6);
  for (let v = 0; v < rig.tear.vertexCount; v++) {
    shadeVertexF32(tex, pageAttr, v, o);
    on.set(o.subarray(0, 3), v * 3);
  }
  const rest = panels.rest;
  const homeOf = new Map<number, number>();
  const home = (copy: number): number => {
    const v = rig.tear.source[copy]!;
    let h = homeOf.get(v);
    if (h === undefined) {
      let bd = Infinity;
      h = 0;
      for (let n = 0; n < count; n++) {
        const d = (rest[n * 3]! - panels.positions[v * 3]!) ** 2 + (rest[n * 3 + 1]! - panels.positions[v * 3 + 1]!) ** 2 + (rest[n * 3 + 2]! - panels.positions[v * 3 + 2]!) ** 2;
        if (d < bd) {
          bd = d;
          h = nodeVessel[n]!;
        }
      }
      homeOf.set(v, h);
    }
    return h;
  };
  const out = new Map<number, Piece>();
  for (let n = 0; n < count; n++) {
    const v = nodeVessel[n]!;
    if (v === 0xffffffff) continue;
    if (!out.has(v)) out.set(v, { vessel: v, nodes: 0, own: 0, drawn: 0, away: 0 });
    out.get(v)!.nodes++;
  }
  const idx = rig.tear.indices;
  for (let t = 0; t < idx.length / 3; t++) {
    const tri = [idx[t * 3]!, idx[t * 3 + 1]!, idx[t * 3 + 2]!];
    const h = home(tri[0]!);
    if (home(tri[1]!) !== h || home(tri[2]!) !== h || !out.has(h)) continue;
    const e = out.get(h)!;
    const r = area(rig.cutPanels.positions, tri);
    e.own += r;
    if (!(area(on, tri) > 1e-9)) continue;
    e.drawn += r;
    const g = [0, 1, 2].map((j) => (on[tri[0]! * 3 + j]! + on[tri[1]! * 3 + j]! + on[tri[2]! * 3 + j]!) / 3);
    let d = Infinity;
    for (let n = 0; n < count; n++) if (nodeVessel[n] === h) d = Math.min(d, Math.hypot(nodes[n * 3]! - g[0]!, nodes[n * 3 + 1]! - g[1]!, nodes[n * 3 + 2]! - g[2]!));
    if (d > 3) e.away += r;
  }
  return [...out.values()].sort((p, q) => p.vessel - q.vessel);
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
  maxWeightSum: number;
  maxEdge: number;
  maxBeamRatio: number;
  areaEnd: number;
  restArea: number;
  hidden: number;
  plates: Plate[];
  pieces: Piece[];
  maxFrameMs: number;
  meanMs: number;
}

/**
 * The host's wing cut (plan 013, 13.6b): at step CUT_STEP every beam across |x| = 0.65 m (the root seams of both
 * wings and of the two parts beside them, 48 beams) is broken with `breakBeam`, which sends no break event, so the
 * seam rule never sees those seams open and only the vessel rule can part their faces. Cuts inside a part were
 * tried (|x| 1.5 to 4.75 m): they bite too, but a small cut-off piece then draws a few faces off its nodes or
 * short (ER 013), a tear-layer limit outside this test.
 */
const CUT_STEP = 130;
const CUT_X = 0.65;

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
    const run: Run = { hash: "", maxSpanning: 0, firstSplit: -1, spanningAfter: [], versionAt: new Map(), closedDiff: 0, vesselCount: 1, unresolved: 0, rebinds: 0, plainSpanning: 0, binding: null as unknown as SkinBinding, maxWeightSum: 0, maxEdge: 0, maxBeamRatio: 0, areaEnd: 0, restArea: 0, hidden: 0, plates: [], pieces: [], maxFrameMs: 0, meanMs: 0 };
    let worst = 0;
    // What the page's panel mesh holds: makePanels uploads the cut copy's closed binding, rebindPanels overwrites it.
    let pageAttr = rig ? skinAttributes(rig.cutPanels.binding) : null;
    for (let s = 1; s <= STEPS; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      if (s === CUT_STEP) {
        const ends = world.snapshot().beams.ends;
        const x = world.positions();
        for (let i = 0; i < ends.length / 2; i++) {
          const xa = x[3 * ends[2 * i]!]!, xb = x[3 * ends[2 * i + 1]!]!;
          if ((xa - CUT_X) * (xb - CUT_X) < 0 || (xa + CUT_X) * (xb + CUT_X) < 0) batch.breakBeam(i);
        }
      }
      world.apply(batch);
      world.step();
      if (!rig) continue;
      const vessels = world.vessels();
      const reads: PageReads = { step: s, positions: world.positions(), events: world.events(), vessels, pairs: world.craftPairs(), props: Array.from({ length: vessels.ids }, (_, v) => world.vesselProps(v)), beamFlags: world.snapshot().beams.flags, grid: null };
      const before = rig.ms;
      rig.feed(reads);
      worst = Math.max(worst, rig.ms - before);
      pageAttr = rig.tearAttributes() ?? pageAttr;
      if (s === STEPS) {
        run.plates = plates(rig, panels, loaded.craft.panels, pageAttr!, Float64Array.from(reads.positions), vessels.nodeVessel);
        run.pieces = pieces(rig, panels, pageAttr!, Float64Array.from(reads.positions), vessels.nodeVessel);
      }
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
      if (run.firstSplit >= 0 && s % 10 === 0) {
        const b = rig.tear.binding;
        for (let c = 0; c < b.vertexCount; c++) {
          let w = 0;
          for (let j = 0; j < 4; j++) w += Math.abs(b.weights[c * 4 + j]!);
          run.maxWeightSum = Math.max(run.maxWeightSum, w);
        }
        const p = skin(b, reads.positions);
        const idx = rig.tear.indices;
        for (let i = 0; i < idx.length; i++) {
          const a = idx[i]!;
          const d = idx[i - (i % 3) + ((i + 1) % 3)]!;
          const r = rig.cutPanels.positions;
          const rest0 = Math.hypot(r[3 * a]! - r[3 * d]!, r[3 * a + 1]! - r[3 * d + 1]!, r[3 * a + 2]! - r[3 * d + 2]!);
          // How far an edge is stretched beyond three times its rest length (real crumpling inside a piece stays well under a metre).
          run.maxEdge = Math.max(run.maxEdge, Math.hypot(p[3 * a]! - p[3 * d]!, p[3 * a + 1]! - p[3 * d + 1]!, p[3 * a + 2]! - p[3 * d + 2]!) - 3 * rest0);
        }
        if (s === STEPS) {
          run.areaEnd = area(p, idx);
          run.restArea = area(rig.cutPanels.positions, idx);
          run.hidden = rig.tear.hidden;
        }
        const snap = world.snapshot().beams;
        const rest = panels.rest;
        for (let i = 0; i < snap.flags.length; i++) {
          if (snap.flags[i]! & 2) continue;
          const a = snap.ends[2 * i]!;
          const e = snap.ends[2 * i + 1]!;
          const cur = Math.hypot(reads.positions[3 * a]! - reads.positions[3 * e]!, reads.positions[3 * a + 1]! - reads.positions[3 * e + 1]!, reads.positions[3 * a + 2]! - reads.positions[3 * e + 2]!);
          const r0 = Math.hypot(rest[3 * a]! - rest[3 * e]!, rest[3 * a + 1]! - rest[3 * e + 1]!, rest[3 * a + 2]! - rest[3 * e + 2]!);
          run.maxBeamRatio = Math.max(run.maxBeamRatio, cur / r0);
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
  // Plan 013 (13.6b): with break groups and the damping the pull tears the craft only along seams,
  // so the seam cut alone already parts the faces (0 spanning at pulls from 160 to 240 m/s, and with
  // the groups off) and the vessel rule has nothing to do. Every run below therefore also has the
  // host's wing cut (CUT_X), a separation the seam rule cannot see.
  const off = await pull(false);
  const a = await pull(true);
  const b = await pull(true);
  assert.equal(a.hash, off.hash, "the layer changed the core's state");
  // Plan 013 (13.5b): the wing's root seam now lets go whole, so the pull gives 2 vessels (was 3 or more,
  // a shredded root); the spanning count below keeps the check biting.
  assert.ok(a.vesselCount >= 2, `the pull should split the craft (got ${a.vesselCount})`);
  assert.ok(a.firstSplit > 0);
  assert.equal(a.closedDiff < 1e-12, true, `before any split the cut mesh differs from the uncut mesh by ${a.closedDiff}`);
  assert.ok(a.plainSpanning > 100, `without the vessel rule ${a.plainSpanning} triangles still span vessels (the test would not bite otherwise)`);
  assert.equal(a.maxSpanning, 0, `a triangle stayed bound across two vessels`);
  assert.equal(a.unresolved, 0, "every triangle found a vessel with usable nodes");
  assert.ok(a.rebinds > 0);
  assert.ok(a.spanningAfter.length > 100 && a.spanningAfter.every((n) => n === 0));
  // Phase 9.12: no copy leans on its nodes with a lever arm, so no face stretches while no beam does.
  assert.ok(a.maxBeamRatio < 1.5, `an unbroken beam is stretched ${a.maxBeamRatio.toFixed(2)}x (the stretch check would not bite)`);
  // Faces rebound whole to their own small piece (plan 010, phase 10.3c) may lean on it up to HOME_WEIGHT_SUM; others keep MAX_WEIGHT_SUM.
  assert.ok(MAX_WEIGHT_SUM <= HOME_WEIGHT_SUM);
  assert.ok(a.maxWeightSum <= HOME_WEIGHT_SUM + 1e-9, `a copy's weights sum to ${a.maxWeightSum.toFixed(2)} in magnitude (lever arm)`);
  assert.ok(a.maxEdge < 1, `a rendered triangle edge is ${a.maxEdge.toFixed(2)} m longer than three times its rest length after the split`);
  // ...and only the faces over a break go: the pieces keep their faces. Plan 010, phase 10.3b hides the faces that hang on a
  // broken beam whose ends have parted (9.12 drew them as whole stubs on one side), so the wreck's area is the uncut
  // craft's less the rings of faces along the breaks; the plates below show nothing else is lost.
  const share = a.areaEnd / a.restArea;
  assert.ok(share > 0.65 && share < 1.1, `rendered area at the end is ${(100 * share).toFixed(1)}% of the uncut area`);
  // Plate by plate, as the page draws it (its attributes, the shader's maths): every plate whose nodes stay in
  // one piece is drawn exactly where and as large as the uncut mesh (effects off) draws it (a crumpled wing
  // root may differ from rest, alike in both); no plate across the break is stretched (under 2x its rest
  // area, as an unbroken beam stays under 1.5x). Effects off stretches those across the gap, 10x to 190x
  // their rest area, so its area is no reference for them: those were the long plates on screen in 9.11.
  const whole = a.plates.filter((p) => p.vessels === 1);
  const across = a.plates.filter((p) => p.vessels > 1);
  assert.ok(whole.length > 60 && across.length > 10, `${whole.length} whole plates, ${across.length} across the break`);
  // The one exception is a plate on a beam that broke and stretched with nothing to hold it shut (plan 010, phase 10.3b hides
  // such a face, a crack opening in a crumpled piece): it is only ever drawn smaller, and rarely.
  const cracked = whole.filter((p) => !(Math.abs(p.on / p.off - 1) < 0.01 && p.shift < 0.01));
  for (const p of cracked) assert.ok(p.on < p.off, `plate ${p.panel} (one piece) is drawn ${(100 * p.on / p.off).toFixed(1)}% of its effects-off area, ${p.shift.toFixed(2)} m from where effects off draws it`);
  assert.ok(cracked.length <= whole.length / 8, `${cracked.length} of ${whole.length} one-piece plates are cut short`);
  for (const p of across) assert.ok(p.on < 2 * p.rest, `plate ${p.panel} (across the break) is drawn at ${(100 * p.on / p.rest).toFixed(0)}% of its rest area`);
  const stretchedOff = across.filter((p) => p.off > 10 * p.rest).length;
  assert.ok(stretchedOff > 10, `effects off should stretch the plates across the break (${stretchedOff} over 10x rest; the check would not bite otherwise)`);
  const sumOf = (ps: Plate[], f: (p: Plate) => number) => ps.reduce((s, p) => s + f(p), 0);
  console.log(`  plates: ${whole.length} in one piece drawn whole (${sumOf(whole, (p) => p.on).toFixed(1)} of ${sumOf(whole, (p) => p.rest).toFixed(1)} m2); ${across.length} across the break drawn ${sumOf(across, (p) => p.on).toFixed(1)} of ${sumOf(across, (p) => p.rest).toFixed(1)} m2 (effects off stretches them to ${sumOf(across, (p) => p.off).toFixed(0)} m2)`);
  console.log(`  stretch: largest weight sum ${a.maxWeightSum.toFixed(2)}, worst edge ${a.maxEdge.toFixed(2)} m over 3x rest, area ${a.areaEnd.toFixed(1)} of ${a.restArea.toFixed(1)} m2, ${a.hidden} triangles hidden`);
  // Piece by piece (plan 010, phase 10.3c): every piece keeps its own faces, the small ones too. Before 10.3c the nose pod
  // (five nodes, no tetrahedron near its skin) drew a quarter of its faces; the rest hung on the body and were hidden.
  // A bent piece may lose a few faces to the stretch rule, so the bar is 80% drawn, and none drawn away from its piece.
  assert.ok(a.pieces.length >= 3, `${a.pieces.length} pieces`);
  for (const p of a.pieces) {
    if (p.own === 0) continue;
    assert.ok(p.drawn >= 0.8 * p.own, `piece ${p.vessel} (${p.nodes} nodes) draws ${p.drawn.toFixed(2)} of its ${p.own.toFixed(2)} m2 of faces`);
    assert.ok(p.away < 1e-9, `piece ${p.vessel} draws ${p.away.toFixed(2)} m2 of its faces more than 3 m from its nodes`);
  }
  console.log(`  pieces: ${a.pieces.map((p) => `vessel ${p.vessel} (${p.nodes} nodes) ${p.drawn.toFixed(2)} of ${p.own.toFixed(2)} m2`).join("; ")}`);
  // Deterministic: the same run gives the same binding, bit for bit.
  assert.deepEqual(Array.from(b.binding.nodes), Array.from(a.binding.nodes));
  assert.deepEqual(Array.from(b.binding.weights), Array.from(a.binding.weights));
  console.log(`  vessel rule: ${a.vesselCount} vessels, first split at step ${a.firstSplit}, ${a.rebinds} copies rebound (${a.plainSpanning} triangles would span without it), layer ${a.meanMs.toFixed(3)} ms mean, ${a.maxFrameMs.toFixed(2)} ms worst frame over ${STEPS} steps`);
});
