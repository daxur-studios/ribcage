/**
 * Purpose: plan 010, phase 10.2. Hand-built drawn meshes made without the engine (no core, no `TearMesh`), used as
 * negative controls for the invariant library: a good cut mesh that must pass everything and, from it, meshes
 * with one defect each (a plate across the cut, a corner thrown to weight sum 20, a face spanning a thread, a
 * mesh that hides everything).
 * Value: each invariant is shown to fail on a case that is known bad by construction, so a pass on the real tree
 * means something.
 *
 * The good cut mesh takes the uncut panels, gives every triangle its own three vertex copies (as the page's mesh
 * does), binds each one-piece triangle's corners to the nodes of its own piece (the tetrahedron with the least
 * weight sum), and hides every triangle that straddles a cut (all three corners on one node, weights 1, 0, 0, 0).
 */

import { bindVertex, type SkinBinding, type Tet } from '../../src/skin.ts';
import { skinAttributes } from '../../src/skin.ts';
import { nodePieces, pieceAtX, uncutMesh, type DrawnMesh, type Scenario } from './scenarios.ts';
import type { Frame } from './invariants.ts';

/** The frame of a scenario at `step` from the core's trace (index 0 is the setup), drawn as `mesh`. */
export function frameFromTrace(s: Scenario, trace: readonly Float64Array[], step: number, mesh: DrawnMesh, oneVessel = false): Frame {
  const nodeVessel = oneVessel ? new Uint32Array(s.lattice.nodeCount) : Uint32Array.from(nodePieces(s, step));
  return { step, positions: trace[step]!, prev: trace[step - 1]!, nodeVessel, mesh };
}

function scratchBinding(): SkinBinding {
  return { vertexCount: 1, nodes: new Uint32Array(4), weights: new Float64Array(4), restNormal: new Float64Array(3) };
}

/** The tetrahedron among `own` (nodes of one piece) that holds the rest point `p` with the least weight sum. */
function bestTet(rest: Float64Array, own: Int32Array, p: readonly [number, number, number], normal: readonly [number, number, number], out: SkinBinding): boolean {
  const near = Array.from(own)
    .map((n) => ({ n, d: Math.hypot(rest[n * 3]! - p[0], rest[n * 3 + 1]! - p[1], rest[n * 3 + 2]! - p[2]) }))
    .sort((a, b) => a.d - b.d || a.n - b.n)
    .slice(0, 10)
    .map((x) => x.n);
  const probe = scratchBinding();
  let best = Infinity;
  for (let a = 0; a < near.length; a++)
    for (let b = a + 1; b < near.length; b++)
      for (let c = b + 1; c < near.length; c++)
        for (let d = c + 1; d < near.length; d++) {
          const tet: Tet = [near[a]!, near[b]!, near[c]!, near[d]!];
          try {
            bindVertex(rest, tet, p[0], p[1], p[2], normal[0], normal[1], normal[2], probe, 0);
          } catch {
            continue;
          }
          let sum = 0;
          for (let j = 0; j < 4; j++) sum += Math.abs(probe.weights[j]!);
          if (sum < best - 1e-12) {
            best = sum;
            bindVertex(rest, tet, p[0], p[1], p[2], normal[0], normal[1], normal[2], out, 0);
          }
        }
  return best < Infinity;
}

export interface GoodCut {
  readonly mesh: DrawnMesh;
  /** Triangles hidden because they straddle a cut. */
  readonly straddling: readonly number[];
}

/** An unshared mesh of the scenario's panels at `step`, one-piece triangles on their own piece, straddlers hidden. */
export function goodCut(s: Scenario, step: number): GoodCut {
  const p = s.lattice.panels;
  const rest = s.lattice.rest;
  const pieceOfNode = nodePieces(s, step);
  const pieces = Math.max(...pieceOfNode) + 1;
  const own: Int32Array[] = [];
  for (let k = 0; k < pieces; k++) own.push(Int32Array.from(Array.from(pieceOfNode.keys()).filter((n) => pieceOfNode[n] === k)));
  const tris = p.indices.length / 3;
  const verts = tris * 3;
  const nodes = new Uint32Array(verts * 4);
  const weights = new Float64Array(verts * 4);
  const restNormal = new Float64Array(verts * 3);
  const restPositions = new Float64Array(verts * 3);
  const source = new Uint32Array(verts);
  const indices = new Uint32Array(verts);
  const straddling: number[] = [];
  const probe = scratchBinding();
  const cache = new Map<string, { nodes: number[]; weights: number[]; normal: number[] }>();
  for (let t = 0; t < tris; t++) {
    const vs = [p.indices[t * 3]!, p.indices[t * 3 + 1]!, p.indices[t * 3 + 2]!];
    const pieceOf = vs.map((v) => pieceAtX(s, p.positions[v * 3]!, step));
    const one = pieceOf[0] === pieceOf[1] && pieceOf[0] === pieceOf[2];
    for (let j = 0; j < 3; j++) {
      const v = vs[j]!;
      const c = t * 3 + j;
      indices[c] = c;
      source[c] = v;
      for (let k = 0; k < 3; k++) restPositions[c * 3 + k] = p.positions[v * 3 + k]!;
    }
    if (!one) {
      straddling.push(t);
      const n0 = p.binding.nodes[vs[0]! * 4]!;
      for (let j = 0; j < 3; j++) {
        const c = t * 3 + j;
        for (let i = 0; i < 4; i++) nodes[c * 4 + i] = n0;
        weights[c * 4] = 1;
      }
      continue;
    }
    for (let j = 0; j < 3; j++) {
      const v = vs[j]!;
      const c = t * 3 + j;
      const key = `${v}|${pieceOf[j]}`;
      let hit = cache.get(key);
      if (!hit) {
        const pos: [number, number, number] = [p.positions[v * 3]!, p.positions[v * 3 + 1]!, p.positions[v * 3 + 2]!];
        const nrm: [number, number, number] = [p.normals[v * 3]!, p.normals[v * 3 + 1]!, p.normals[v * 3 + 2]!];
        if (!bestTet(rest, own[pieceOf[j]!]!, pos, nrm, probe)) throw new Error(`vertex ${v} has no tetrahedron in piece ${pieceOf[j]}`);
        hit = { nodes: Array.from(probe.nodes), weights: Array.from(probe.weights), normal: Array.from(probe.restNormal) };
        cache.set(key, hit);
      }
      for (let i = 0; i < 4; i++) {
        nodes[c * 4 + i] = hit.nodes[i]!;
        weights[c * 4 + i] = hit.weights[i]!;
      }
      for (let k = 0; k < 3; k++) restNormal[c * 3 + k] = hit.normal[k]!;
    }
  }
  const binding: SkinBinding = { vertexCount: verts, nodes, weights, restNormal };
  return { mesh: { attr: skinAttributes(binding), indices, restPositions, source }, straddling };
}

/** A copy of `mesh` whose triangles `tris` take the uncut panels' binding again (the long faces of the bug). */
export function withUncut(s: Scenario, base: GoodCut, tris: readonly number[]): DrawnMesh {
  const uncut = uncutMesh(s);
  const attr = { nodes: Float32Array.from(base.mesh.attr.nodes), weights: Float32Array.from(base.mesh.attr.weights), restNormal: Float32Array.from(base.mesh.attr.restNormal) };
  for (const t of tris)
    for (let j = 0; j < 3; j++) {
      const c = t * 3 + j;
      const v = base.mesh.source[c]!;
      for (let i = 0; i < 4; i++) {
        attr.nodes[c * 4 + i] = uncut.attr.nodes[v * 4 + i]!;
        attr.weights[c * 4 + i] = uncut.attr.weights[v * 4 + i]!;
      }
      for (let k = 0; k < 3; k++) attr.restNormal[c * 3 + k] = uncut.attr.restNormal[v * 3 + k]!;
    }
  return { ...base.mesh, attr };
}

/** The straddling triangles nearest (by rest centroid) to the point `at`, at most `count`. */
export function nearestStraddlers(base: GoodCut, at: readonly [number, number, number], count: number): number[] {
  const m = base.mesh;
  const dist = (t: number): number => {
    let d = 0;
    for (let k = 0; k < 3; k++) {
      let c = 0;
      for (let j = 0; j < 3; j++) c += m.restPositions[(t * 3 + j) * 3 + k]! / 3;
      d += (c - at[k]!) ** 2;
    }
    return d;
  };
  return [...base.straddling].sort((a, b) => dist(a) - dist(b) || a - b).slice(0, count);
}

/** A copy of `mesh` whose triangle `t`, corner `j`, is bound as given (nodes padded to four, weights as listed). */
export function withCorner(mesh: DrawnMesh, t: number, j: number, nodes: readonly number[], weights: readonly number[]): DrawnMesh {
  const attr = { nodes: Float32Array.from(mesh.attr.nodes), weights: Float32Array.from(mesh.attr.weights), restNormal: Float32Array.from(mesh.attr.restNormal) };
  const c = t * 3 + j;
  for (let i = 0; i < 4; i++) {
    attr.nodes[c * 4 + i] = nodes[i] ?? nodes[0]!;
    attr.weights[c * 4 + i] = weights[i] ?? 0;
  }
  return { ...mesh, attr };
}

/** A copy of `mesh` with every triangle hidden (each corner wholly on the first node of its triangle's first corner). */
export function allHidden(mesh: DrawnMesh): DrawnMesh {
  const attr = { nodes: Float32Array.from(mesh.attr.nodes), weights: Float32Array.from(mesh.attr.weights), restNormal: Float32Array.from(mesh.attr.restNormal) };
  const tris = mesh.indices.length / 3;
  for (let t = 0; t < tris; t++) {
    const n0 = attr.nodes[mesh.indices[t * 3]! * 4]!;
    for (let j = 0; j < 3; j++) {
      const v = mesh.indices[t * 3 + j]!;
      for (let i = 0; i < 4; i++) {
        attr.nodes[v * 4 + i] = n0;
        attr.weights[v * 4 + i] = i === 0 ? 1 : 0;
      }
    }
  }
  return { ...mesh, attr };
}
