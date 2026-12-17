/**
 * Purpose: plan 022, phase 22.6. The clad towers' walls drawn as plates. A wall is one node in the middle
 * of its face, hung on four ties (`src/blast-scenes.ts`), so drawing beams alone shows a bare frame. Each
 * plate spans its face's four corners while any tie holds; once all four break it keeps its last shape
 * and flies with its node, in orange.
 * Value: the Explosions page shows which walls a blast tears off; it only reads the snapshot, so the hash
 * is the same with or without it.
 */

import { beamIsLive } from '../src/core.ts';
import type { BlastLayout } from '../src/blast-scenes.ts';
import { WALL_RGB } from '../src/panels3d.ts';
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, MeshStandardMaterial } from 'three/webgpu';

/** A torn-off wall's colour. */
const TORN_RGB = [0.95, 0.45, 0.2] as const;
/** A plate's share of its face, so the frame's corner members show between plates (a drawing **[assumption]**). */
const INSET = 0.94;

interface Plate {
  panel: number;
  corners: [number, number, number, number];
  tie0: number;
  /** The corners less their centre, last frame a tie held; kept once the wall is off. */
  offsets: Float32Array;
  off: boolean;
}

export class WallPlates {
  readonly mesh: Mesh;
  readonly #plates: Plate[] = [];
  readonly #position: BufferAttribute;
  readonly #colour: BufferAttribute;

  /** Null when the towers have no walls (the bare frames). */
  static of(layout: BlastLayout): WallPlates | null {
    const t = layout.near;
    return t.tie0 < t.beam0 + t.beamCount ? new WallPlates(layout) : null;
  }

  private constructor(layout: BlastLayout) {
    for (const t of [layout.near, layout.far]) {
      for (let s = 0; s < layout.spec.storeys; s++) {
        for (let c = 0; c < 4; c++) {
          this.#plates.push({
            panel: t.panel(s, c),
            // The ties' order (`buildBlastTowers`): lower c, lower c + 1, upper c + 1, upper c.
            corners: [t.node(s, c), t.node(s, c + 1), t.node(s + 1, c + 1), t.node(s + 1, c)],
            tie0: t.tie0 + 4 * (4 * s + c),
            offsets: new Float32Array(12),
            off: false,
          });
        }
      }
    }
    const n = this.#plates.length;
    const index = new Uint32Array(6 * n);
    for (let k = 0; k < n; k++) index.set([0, 1, 2, 0, 2, 3].map((i) => 4 * k + i), 6 * k);
    const colours = new Float32Array(12 * n);
    for (let v = 0; v < 4 * n; v++) colours.set(WALL_RGB, 3 * v);
    const g = new BufferGeometry();
    this.#position = new BufferAttribute(new Float32Array(12 * n), 3);
    this.#colour = new BufferAttribute(colours, 3);
    g.setAttribute('position', this.#position);
    g.setAttribute('color', this.#colour);
    g.setIndex(new BufferAttribute(index, 1));
    const material = new MeshStandardMaterial({ color: new Color(1, 1, 1), vertexColors: true, side: DoubleSide, roughness: 0.9, metalness: 0 });
    this.mesh = new Mesh(g, material);
    // A torn wall flies far from where the bounds were taken.
    this.mesh.frustumCulled = false;
  }

  /** Places every plate from this frame's node positions and beam flags. */
  draw(positions: Float32Array, beamFlags: Uint32Array): void {
    const out = this.#position.array as Float32Array;
    let recoloured = false;
    this.#plates.forEach((p, k) => {
      if (!p.off) {
        let held = 0;
        for (let i = 0; i < 4; i++) if (beamIsLive(beamFlags[p.tie0 + i]!)) held++;
        if (held > 0) {
          for (let a = 0; a < 3; a++) {
            let mid = 0;
            for (const n of p.corners) mid += positions[3 * n + a]!;
            mid /= 4;
            p.corners.forEach((n, i) => (p.offsets[3 * i + a] = INSET * (positions[3 * n + a]! - mid)));
          }
        } else {
          p.off = true;
          for (let i = 0; i < 4; i++) (this.#colour.array as Float32Array).set(TORN_RGB, 12 * k + 3 * i);
          recoloured = true;
        }
      }
      for (let i = 0; i < 4; i++) {
        for (let a = 0; a < 3; a++) out[12 * k + 3 * i + a] = positions[3 * p.panel + a]! + p.offsets[3 * i + a]!;
      }
    });
    this.#position.needsUpdate = true;
    if (recoloured) this.#colour.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
  }
}
