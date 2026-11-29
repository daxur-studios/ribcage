/**
 * Purpose: plan 009, phase 9.2, meshes tear along open seams. A mesh pre-cut at a seam gives, while the
 * seam is closed, the uncut mesh's positions to 1e-12 (reference) and within the skin test's bound in the
 * shader's 32-bit copy; once the seam opens each side is skinned from its own nodes only; no vertex copy
 * is on both sides; and the plane's snapped wing opens its mesh at the step the tracker opens the seam.
 * Value: a mesh opens exactly where its seam opened, by the numbers, and the layer cannot change the core.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { readFrameInput } from "../src/effect-feed.ts";
import { EffectLayer } from "../src/effects/layer.ts";
import { buildSeamTable, SeamTracker, type SeamTable } from "../src/effects/seams.ts";
import { SIDE_CHILD, SIDE_PARENT, TearEffect, TearMesh, type TearSource } from "../src/effects/tear.ts";
import { bridgePanels, towerPanels } from "../src/panels3d.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { preparePlaneFlight } from "../src/plane-flight.ts";
import { LoadPilot, pullSchedule, trimAt } from "../src/plane-load.ts";
import { seamTableOf } from "../src/seam-dump.ts";
import { STANDARD_BRIDGE3, STANDARD_TOWER, towerStruct } from "../src/scenes3d.ts";
import { bindVertex, newBinding, NODE_TEXTURE_WIDTH, nodeTextureRows, packNodeTexture, shadeVertexF32, skinMesh, type SkinBinding, type Tet } from "../src/skin.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));

function skin(b: SkinBinding, nodes: ArrayLike<number>): { pos: Float64Array; nrm: Float64Array } {
  const pos = new Float64Array(b.vertexCount * 3);
  const nrm = new Float64Array(b.vertexCount * 3);
  skinMesh(b, nodes, pos, nrm);
  return { pos, nrm };
}

function maxDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  assert.equal(a.length, b.length);
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!));
  return m;
}

/** The uncut mesh's skin, expanded to the cut mesh's vertex copies. */
function uncutAsCopies(mesh: TearMesh, src: TearSource, nodes: ArrayLike<number>): { pos: Float64Array; nrm: Float64Array } {
  const u = skin(src.binding, nodes);
  const pos = new Float64Array(mesh.vertexCount * 3);
  const nrm = new Float64Array(mesh.vertexCount * 3);
  for (let c = 0; c < mesh.vertexCount; c++) {
    for (let k = 0; k < 3; k++) {
      pos[c * 3 + k] = u.pos[mesh.source[c]! * 3 + k]!;
      nrm[c * 3 + k] = u.nrm[mesh.source[c]! * 3 + k]!;
    }
  }
  return { pos, nrm };
}

/** The properties every cut has, closed or open. */
function checkCut(mesh: TearMesh, src: TearSource, table: SeamTable): void {
  const tris = src.indices.length / 3;
  assert.equal(mesh.indices.length, src.indices.length, "same triangle count");
  for (let k = 0; k < table.seams.length; k++) {
    const sideCopies = [new Set<number>(), new Set<number>()];
    for (let t = 0; t < tris; t++) {
      const side = mesh.triangleSides[t * mesh.seamCount + k]!;
      for (let j = 0; j < 3; j++) {
        const c = mesh.indices[t * 3 + j]!;
        if (side === SIDE_PARENT || side === SIDE_CHILD) sideCopies[side]!.add(c);
        // A triangle's vertices are copies of the vertices it had, each on the triangle's side.
        assert.equal(mesh.source[c], src.indices[t * 3 + j], "a copy stands for the vertex it was cut from");
        assert.equal(mesh.side(c, k), side, "a triangle's copies are all on its side");
      }
    }
    for (const c of sideCopies[0]!) assert.ok(!sideCopies[1]!.has(c), `copy ${c} is on both sides of seam ${k}`);
  }
}

// ---- panels on a hand-made segment split ----------------------------------------------------

/**
 * The tower, split into two segments through its cells (a hand-made split, so the seam runs across
 * panels): the two far corner columns above the ground ring and everything from level `top` up are
 * segment 1, the rest segment 0. Both sides have nodes that are not in one plane.
 */
function towerCut(top: number) {
  const set = towerPanels(STANDARD_TOWER);
  const { struct } = towerStruct(STANDARD_TOWER);
  const nodes = struct.nodes.length;
  const nodeSegment = Uint32Array.from({ length: nodes }, (_, n) => (((n & 3) >= 2 && n >> 2 >= 1) || n >> 2 >= top ? 1 : 0));
  const ends = Uint32Array.from(struct.beams.flatMap((b) => [b.a, b.b]));
  const table = buildSeamTable({ nodeSegment, parent: Uint32Array.from([0xffffffff, 0]), seamA: Uint32Array.from([0]), seamB: Uint32Array.from([1]) }, ends);
  const src: TearSource = { rest: set.rest, positions: set.positions, normals: set.normals, indices: set.indices, binding: set.binding };
  return { set, table, src, mesh: new TearMesh(src, table), nodes };
}

test("panels: the cut is real (some vertices are two copies), and no copy is on both sides", () => {
  const { table, src, mesh } = towerCut(4);
  assert.equal(table.seams.length, 1);
  assert.ok(table.seams[0]!.beams.length > 0);
  checkCut(mesh, src, table);
  assert.ok(mesh.vertexCount > src.binding.vertexCount, `${mesh.vertexCount} copies of ${src.binding.vertexCount} vertices: nothing was cut`);
  const bySource = new Map<number, Set<number>>();
  for (let c = 0; c < mesh.vertexCount; c++) {
    const s = bySource.get(mesh.source[c]!) ?? new Set<number>();
    s.add(mesh.side(c, 0));
    bySource.set(mesh.source[c]!, s);
  }
  assert.ok([...bySource.values()].some((s) => s.has(SIDE_PARENT) && s.has(SIDE_CHILD)), "a vertex on the seam row has a copy on each side");
  assert.equal(mesh.version, 0);
});

test("panels: closed, the cut mesh equals the uncut mesh to 1e-12 and the shader's 32-bit copy agrees within the skin bound", () => {
  const { set, src, mesh, nodes } = towerCut(4);
  const moved = Float64Array.from(set.rest, (x, i) => x + 0.3 * Math.sin(i * 1.7) + (i % 3 === 1 ? 2 : 0));
  for (const p of [set.rest, moved]) {
    const cut = skin(mesh.binding, p);
    const ref = uncutAsCopies(mesh, src, p);
    assert.ok(maxDiff(cut.pos, ref.pos) < 1e-12, `positions off by ${maxDiff(cut.pos, ref.pos)}`);
    assert.ok(maxDiff(cut.nrm, ref.nrm) < 1e-12, `normals off by ${maxDiff(cut.nrm, ref.nrm)}`);
    const tex = new Float32Array(NODE_TEXTURE_WIDTH * nodeTextureRows(nodes) * 4);
    packNodeTexture(p, tex);
    const attrs = mesh.attributes();
    const out = new Float64Array(6);
    let dp = 0;
    let dn = 0;
    for (let v = 0; v < mesh.vertexCount; v++) {
      shadeVertexF32(tex, attrs, v, out);
      for (let k = 0; k < 3; k++) {
        dp = Math.max(dp, Math.abs(out[k]! - cut.pos[v * 3 + k]!));
        dn = Math.max(dn, Math.abs(out[3 + k]! - cut.nrm[v * 3 + k]!));
      }
    }
    assert.ok(dp < 1e-4 && dn < 1e-4, `shader copy off by ${dp} m and ${dn}`);
  }
});

test("panels: open, each side is skinned from its own nodes only, and the shader copy agrees", () => {
  const { set, src, table, mesh, nodes } = towerCut(4);
  assert.equal(mesh.sync(() => false), false, "closed seams change nothing");
  assert.equal(mesh.sync((k) => k === 0), true);
  assert.equal(mesh.version, 1);
  assert.equal(mesh.sync((k) => k === 0), false, "the same open set changes nothing");
  checkCut(mesh, src, table);
  const parentNodes = new Set(table.seams[0]!.parentVertices);
  const childNodes = new Set(table.seams[0]!.childVertices);
  for (let c = 0; c < mesh.vertexCount; c++) {
    const own = mesh.side(c, 0) === SIDE_CHILD ? childNodes : parentNodes;
    let wsum = 0;
    for (let j = 0; j < 4; j++) {
      assert.ok(own.has(mesh.binding.nodes[c * 4 + j]!), `copy ${c} still follows a node of the other side`);
      wsum += mesh.binding.weights[c * 4 + j]!;
    }
    assert.ok(Math.abs(wsum - 1) < 1e-12);
  }
  // At rest nothing has moved; then the upper part is lifted by a rigid motion and the lower part stays.
  // Opening moves nothing, except that a triangle its own side's nodes cannot hold without a lever arm is hidden
  // (phase 9.12: all its copies on one node, so it has no area).
  const hidden = (c: number): boolean => [1, 2, 3].every((j) => mesh.binding.nodes[c * 4 + j] === mesh.binding.nodes[c * 4]);
  {
    const a = skin(mesh.binding, set.rest).pos;
    const r = uncutAsCopies(mesh, src, set.rest).pos;
    for (let c = 0; c < mesh.vertexCount; c++) {
      if (hidden(c)) continue;
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(a[c * 3 + k]! - r[c * 3 + k]!) < 1e-9, `opening alone moved copy ${c}`);
    }
    assert.ok(mesh.hidden < mesh.indices.length / 3 / 4, `${mesh.hidden} triangles hidden`);
  }
  const t = [0.4, 2.5, -1.1];
  const lifted = Float64Array.from(set.rest);
  for (const n of childNodes) for (let k = 0; k < 3; k++) lifted[n * 3 + k]! += t[k]!;
  const { pos, nrm } = skin(mesh.binding, lifted);
  let gap = 0;
  for (let c = 0; c < mesh.vertexCount; c++) {
    const lift = mesh.side(c, 0) === SIDE_CHILD ? t : [0, 0, 0];
    if (hidden(c)) continue;
    for (let k = 0; k < 3; k++) {
      const want = src.positions[mesh.source[c]! * 3 + k]! + lift[k]!;
      gap = Math.max(gap, Math.abs(pos[c * 3 + k]! - want));
    }
  }
  assert.ok(gap < 1e-9, `a side did not follow its own nodes: off by ${gap}`);
  // Normals stay the rest normals under a pure translation of a side.
  const restNrm = uncutAsCopies(mesh, src, set.rest).nrm;
  for (let c = 0; c < mesh.vertexCount; c++) if (!hidden(c)) for (let k = 0; k < 3; k++) assert.ok(Math.abs(nrm[c * 3 + k]! - restNrm[c * 3 + k]!) < 1e-9);
  const tex = new Float32Array(NODE_TEXTURE_WIDTH * nodeTextureRows(nodes) * 4);
  packNodeTexture(lifted, tex);
  const attrs = mesh.attributes();
  const out = new Float64Array(6);
  let dp = 0;
  for (let v = 0; v < mesh.vertexCount; v++) {
    shadeVertexF32(tex, attrs, v, out);
    for (let k = 0; k < 3; k++) dp = Math.max(dp, Math.abs(out[k]! - pos[v * 3 + k]!));
  }
  assert.ok(dp < 1e-4, `shader copy off by ${dp} m`);
});

test("panels: a seam that is not in the table cuts nothing, and the bridge deck (no seams) is one copy per vertex", () => {
  const set = bridgePanels(STANDARD_BRIDGE3);
  const empty = buildSeamTable({ nodeSegment: new Uint32Array(set.rest.length / 3), parent: Uint32Array.from([0xffffffff]), seamA: new Uint32Array(0), seamB: new Uint32Array(0) }, new Uint32Array(0));
  const src: TearSource = { rest: set.rest, positions: set.positions, normals: set.normals, indices: set.indices, binding: set.binding };
  const mesh = new TearMesh(src, empty);
  assert.equal(mesh.vertexCount, set.binding.vertexCount);
  assert.deepEqual(Array.from(mesh.indices), Array.from(set.indices));
});

// ---- the plane's snapped wing ---------------------------------------------------------------

/** A hand-made mesh across the wing root seam: node vertices, beam midpoints, and triangles that straddle it. */
function wingMesh(world: World, table: SeamTable): TearSource {
  const rest = world.positions();
  const ends = world.snapshot().beams.ends;
  const seam = table.seams[12]!;
  const parentSet = new Set(seam.parentVertices);
  const pairs = seam.beams.map((b) => {
    const a = ends[b * 2]!;
    const c = ends[b * 2 + 1]!;
    return parentSet.has(a) ? ([a, c] as const) : ([c, a] as const);
  });
  const nodeList = [...new Set(pairs.flat())].sort((x, y) => x - y);
  const at = (n: number): [number, number, number] => [rest[n * 3]!, rest[n * 3 + 1]!, rest[n * 3 + 2]!];
  const d2 = (p: readonly number[], q: readonly number[]) => (p[0]! - q[0]!) ** 2 + (p[1]! - q[1]!) ** 2 + (p[2]! - q[2]!) ** 2;
  const verts: [number, number, number][] = [];
  const vertexOfNode = new Map<number, number>();
  for (const n of nodeList) {
    vertexOfNode.set(n, verts.length);
    verts.push(at(n));
  }
  const mids: number[] = [];
  for (const [a, b] of pairs) {
    const p = at(a);
    const q = at(b);
    mids.push(verts.length);
    verts.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
  }
  const tris: number[] = [];
  const area = (i: number, j: number, k: number): number => {
    const a = verts[i]!;
    const b = verts[j]!;
    const c = verts[k]!;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!);
  };
  const add = (i: number, j: number, k: number): void => {
    if (i !== j && j !== k && i !== k && area(i, j, k) > 1e-9) tris.push(i, j, k);
  };
  for (let i = 0; i + 1 < pairs.length; i++) {
    const [a0, b0] = pairs[i]!;
    const [a1, b1] = pairs[i + 1]!;
    const A0 = vertexOfNode.get(a0)!;
    const B0 = vertexOfNode.get(b0)!;
    const A1 = vertexOfNode.get(a1)!;
    const B1 = vertexOfNode.get(b1)!;
    add(A0, B0, B1);
    add(A0, B1, A1);
    add(A0, mids[i]!, mids[i + 1]!);
    add(mids[i]!, B0, mids[i + 1]!);
  }
  // A cell of tetrahedra anchored at each seam node (its three nearest non-flat neighbours among the seam's nodes).
  const tets: Tet[] = [];
  for (const n of nodeList) {
    const others = nodeList.filter((m) => m !== n).sort((x, y) => d2(at(x), at(n)) - d2(at(y), at(n)) || x - y);
    let found: Tet | null = null;
    const scratch = newBinding(1);
    for (let a = 0; a < others.length && !found; a++)
      for (let b = a + 1; b < others.length && !found; b++)
        for (let c = b + 1; c < others.length && !found; c++) {
          const t: Tet = [n, others[a]!, others[b]!, others[c]!];
          try {
            bindVertex(rest, t, 0, 0, 0, 0, 1, 0, scratch, 0);
            found = t;
          } catch {
            /* flat: try the next */
          }
        }
    assert.ok(found, `no tetrahedron anchored at node ${n}`);
    tets.push(found);
  }
  const positions = Float64Array.from(verts.flat());
  const normals = new Float64Array(positions.length);
  for (let v = 0; v < verts.length; v++) normals[v * 3 + 1] = 1;
  const binding = newBinding(verts.length);
  for (let v = 0; v < verts.length; v++) {
    let best = tets[0]!;
    let bd = Infinity;
    for (const t of tets) {
      const d = d2(at(t[0]), verts[v]!);
      if (d < bd) {
        bd = d;
        best = t;
      }
    }
    bindVertex(rest, best, positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!, 0, 1, 0, binding, v);
  }
  return { rest, positions, normals, indices: Uint32Array.from(tris), binding };
}

test("the plane's snapped wing: the mesh opens at the step its seam opens, and the sides move apart on their own nodes", async () => {
  const flight = preparePlaneFlight(PLANE, { speed: 180, trim: trimAt(loadCraft(PLANE).craft, 180) });
  const world = new World(await loadCore());
  try {
    world.apply(flight.setup);
    const table = seamTableOf(world);
    const tracker = new SeamTracker(table);
    const src = wingMesh(world, table);
    const mesh = new TearMesh(src, table);
    const effect = new TearEffect(tracker, [mesh]);
    checkCut(mesh, src, table);
    assert.ok(mesh.vertexCount > src.binding.vertexCount, "the wing mesh was cut");
    const split = new Map<number, number[]>();
    for (let c = 0; c < mesh.vertexCount; c++) split.set(mesh.source[c]!, [...(split.get(mesh.source[c]!) ?? []), c]);
    const pairs = [...split.values()].filter((l) => l.length > 1);
    assert.ok(pairs.length > 0);

    const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
    const gapAt: Record<number, number> = {};
    let openedAt = -1;
    for (let s = 1; s <= 340; s++) {
      const batch = new CommandBatch();
      pilot.commands(batch, world, s);
      world.apply(batch);
      world.step();
      effect.update(readFrameInput(world));
      if (openedAt < 0 && mesh.version > 0) openedAt = s;
      const p = world.positions();
      const cut = skin(mesh.binding, p);
      let gap = 0;
      for (const l of pairs) for (let i = 1; i < l.length; i++) for (let k = 0; k < 3; k++) gap = Math.max(gap, Math.abs(cut.pos[l[0]! * 3 + k]! - cut.pos[l[i]! * 3 + k]!));
      gapAt[s] = gap;
      if (mesh.version === 0) {
        const ref = uncutAsCopies(mesh, src, p);
        assert.ok(maxDiff(cut.pos, ref.pos) < 1e-12 && maxDiff(cut.nrm, ref.nrm) < 1e-12, `step ${s}: a closed seam's sides differ from the uncut mesh`);
      }
    }
    assert.deepEqual(tracker.dump(), [{ seam: 12, open_step: 254 }]);
    assert.equal(openedAt, 254, "the mesh opens at the step the seam opened");
    // The seam's opening is one change; the tail splitting off at step 325 (phase 9.11's vessel rule) may add more.
    assert.ok(mesh.version >= 1);
    assert.ok(mesh.isOpen(12) && !mesh.isOpen(0));
    assert.ok(gapAt[253]! < 1e-12, `the sides were apart (${gapAt[253]} m) before the seam opened`);
    assert.ok(gapAt[340]! > 0.05, `the sides are only ${gapAt[340]} m apart 22 steps after the wing came off`);
    console.log(`  wing seam: closed gap ${gapAt[253]!.toExponential(1)} m at step 253, ${gapAt[254]!.toFixed(4)} m at 254, ${gapAt[340]!.toFixed(3)} m at 340; ${mesh.vertexCount} copies of ${src.binding.vertexCount} vertices`);

    // Open, each copy is bound to nodes of its own side and equals that skinning term by term.
    const parentNodes = new Set(table.seams[12]!.parentVertices);
    const childNodes = new Set(table.seams[12]!.childVertices);
    const p = world.positions();
    const cut = skin(mesh.binding, p);
    for (let c = 0; c < mesh.vertexCount; c++) {
      const own = mesh.side(c, 12) === SIDE_CHILD ? childNodes : parentNodes;
      for (let k = 0; k < 3; k++) {
        let want = 0;
        for (let j = 0; j < 4; j++) {
          const n = mesh.binding.nodes[c * 4 + j]!;
          assert.ok(own.has(n), `copy ${c} follows node ${n} of the other side`);
          want += mesh.binding.weights[c * 4 + j]! * p[n * 3 + k]!;
        }
        assert.ok(Math.abs(cut.pos[c * 3 + k]! - want) < 1e-12);
      }
    }
    // The shader's 32-bit copy agrees on the opened mesh.
    const tex = new Float32Array(NODE_TEXTURE_WIDTH * nodeTextureRows(p.length / 3) * 4);
    packNodeTexture(p, tex);
    const attrs = mesh.attributes();
    const out = new Float64Array(6);
    let dp = 0;
    for (let v = 0; v < mesh.vertexCount; v++) {
      shadeVertexF32(tex, attrs, v, out);
      for (let k = 0; k < 3; k++) dp = Math.max(dp, Math.abs(out[k]! - cut.pos[v * 3 + k]!));
    }
    // 5 mm: copies the vessel rule (9.11) rebound after the tail split may extrapolate a little, which the 32-bit copy shows.
    assert.ok(dp < 5e-3, `shader copy off by ${dp} m (the plane flies at 180 m/s, far from the origin)`);
  } finally {
    world.free();
  }
});

test("layer off and layer on end the plane's hard pull on one hash", async () => {
  const hashes: string[] = [];
  for (const on of [false, true, true]) {
    const flight = preparePlaneFlight(PLANE, { speed: 180, trim: trimAt(loadCraft(PLANE).craft, 180) });
    const world = new World(await loadCore());
    try {
      world.apply(flight.setup);
      const table = seamTableOf(world);
      const src = wingMesh(world, table);
      const layer = new EffectLayer([new TearEffect(new SeamTracker(table), [new TearMesh(src, table)])]);
      layer.enabled = on;
      const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
      for (let s = 1; s <= 340; s++) {
        const batch = new CommandBatch();
        pilot.commands(batch, world, s);
        world.apply(batch);
        world.step();
        layer.frame(readFrameInput(world));
      }
      hashes.push(String(world.stateHash));
      assert.equal(layer.frames, on ? 340 : 0);
    } finally {
      world.free();
    }
  }
  assert.equal(hashes[0], hashes[1], "the layer changed the core's state");
  assert.equal(hashes[1], hashes[2]);
});
