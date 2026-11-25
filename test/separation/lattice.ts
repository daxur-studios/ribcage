/**
 * Purpose: plan 010, phase 10.0. A regular lattice of nodes (axis beams plus face diagonals) with one closed
 * outer surface made of skin quads, built through the page's own `PanelBuilder` and bound with `bindMesh`, the
 * path the craft page takes (`craft-panels.ts`): one thin slab on every boundary quad of the lattice, each
 * bound to the four tetrahedra of its cell (a corner, its two ring neighbours and the node straight in).
 * Value: a bar or slab whose geometry is known in closed form, so the tests can say where every drawn corner
 * must be without trusting the binding under test.
 *
 * Nodes are laid out at `spacing` metres from `origin` (index `i + nx * (j + ny * k)`), so a cut that breaks
 * the beams across a plane lying between two node planes leaves quads that straddle it, as a real break does.
 */

import { PanelBuilder, type PanelSet } from '../../src/panels3d.ts';
import { SKIN_STANDOFF, SKIN_THICKNESS } from '../../src/craft-panels.ts';
import type { SkinCell, Tet } from '../../src/skin.ts';

type V = [number, number, number];

export interface LatticeSpec {
  /** Nodes along x, y and z (each at least 2). */
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  /** Metres between neighbouring nodes. */
  readonly spacing: number;
  /** Position of node (0, 0, 0). */
  readonly origin: readonly [number, number, number];
}

export type BeamKind = 'axis' | 'diagonal';

export interface LatticeBeam {
  readonly a: number;
  readonly b: number;
  readonly rest: number;
  readonly kind: BeamKind;
}

export interface Lattice {
  readonly spec: LatticeSpec;
  readonly nodeCount: number;
  /** Rest positions, three per node. */
  readonly rest: Float64Array;
  /** Beams in the order they are added to the world (so a beam's index here is its index there). */
  readonly beams: readonly LatticeBeam[];
  /** The closed outer surface, bound to the lattice. */
  readonly panels: PanelSet;
  /** Node index of lattice cell (i, j, k). */
  id(i: number, j: number, k: number): number;
  /** Lattice cell coordinates of a node. */
  coords(node: number): readonly [number, number, number];
}

const SKIN_RGB: readonly [number, number, number] = [0.8, 0.82, 0.86];

export function buildLattice(spec: LatticeSpec): Lattice {
  const { nx, ny, nz, spacing, origin } = spec;
  const nodeCount = nx * ny * nz;
  const id = (i: number, j: number, k: number): number => i + nx * (j + ny * k);
  const coords = (n: number): readonly [number, number, number] => [n % nx, Math.floor(n / nx) % ny, Math.floor(n / (nx * ny))];
  const rest = new Float64Array(nodeCount * 3);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const n = id(i, j, k);
        rest[n * 3] = origin[0] + i * spacing;
        rest[n * 3 + 1] = origin[1] + j * spacing;
        rest[n * 3 + 2] = origin[2] + k * spacing;
      }

  const beams: LatticeBeam[] = [];
  const add = (a: number, b: number, kind: BeamKind): void => {
    beams.push({ a, b, rest: Math.hypot(rest[a * 3]! - rest[b * 3]!, rest[a * 3 + 1]! - rest[b * 3 + 1]!, rest[a * 3 + 2]! - rest[b * 3 + 2]!), kind });
  };
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (i + 1 < nx) add(id(i, j, k), id(i + 1, j, k), 'axis');
        if (j + 1 < ny) add(id(i, j, k), id(i, j + 1, k), 'axis');
        if (k + 1 < nz) add(id(i, j, k), id(i, j, k + 1), 'axis');
        if (i + 1 < nx && j + 1 < ny) {
          add(id(i, j, k), id(i + 1, j + 1, k), 'diagonal');
          add(id(i + 1, j, k), id(i, j + 1, k), 'diagonal');
        }
        if (i + 1 < nx && k + 1 < nz) {
          add(id(i, j, k), id(i + 1, j, k + 1), 'diagonal');
          add(id(i + 1, j, k), id(i, j, k + 1), 'diagonal');
        }
        if (j + 1 < ny && k + 1 < nz) {
          add(id(i, j, k), id(i, j + 1, k + 1), 'diagonal');
          add(id(i, j + 1, k), id(i, j, k + 1), 'diagonal');
        }
      }

  const at = (n: number): V => [rest[n * 3]!, rest[n * 3 + 1]!, rest[n * 3 + 2]!];
  const builder = new PanelBuilder();
  const cells: SkinCell[] = [];
  const dims = [nx, ny, nz];
  // One slab per boundary quad: axis `a` is the face normal, `u` and `v` the other two, `hi` which side.
  for (let a = 0; a < 3; a++) {
    const u = (a + 1) % 3;
    const v = (a + 2) % 3;
    for (const hi of [false, true]) {
      const layer = hi ? dims[a]! - 1 : 0;
      const inward = hi ? -1 : 1;
      const out: V = [0, 0, 0];
      out[a] = hi ? 1 : -1;
      for (let cv = 0; cv + 1 < dims[v]!; cv++)
        for (let cu = 0; cu + 1 < dims[u]!; cu++) {
          const node = (du: number, dv: number, dl = 0): number => {
            const c = [0, 0, 0];
            c[a] = layer + dl;
            c[u] = cu + du;
            c[v] = cv + dv;
            return id(c[0]!, c[1]!, c[2]!);
          };
          const ring = [node(0, 0), node(1, 0), node(1, 1), node(0, 1)];
          // Four tetrahedra, one anchored at each corner: the corner, its two ring neighbours, the node straight in.
          const tets: Tet[] = ring.map((q, s) => {
            const cu0 = q === ring[0] || q === ring[3] ? 0 : 1;
            const cv0 = q === ring[0] || q === ring[1] ? 0 : 1;
            return [q, ring[(s + 1) % 4]!, ring[(s + 3) % 4]!, node(cu0, cv0, inward)] as Tet;
          });
          const cell = cells.length;
          cells.push({ tets });
          builder.prism(cell, ring.map(at), out, SKIN_STANDOFF, SKIN_STANDOFF + SKIN_THICKNESS, SKIN_RGB);
        }
    }
  }
  return { spec, nodeCount, rest, beams, panels: builder.finish(rest, cells), id, coords };
}
