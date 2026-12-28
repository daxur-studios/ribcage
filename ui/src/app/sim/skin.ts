/** Purpose: the sheet-metal triangles over a frame. Value: a triangle goes when a beam on its edge breaks, so holes open where the frame tears. */
import type { Craft } from '@daxur-studios/ribcage';
import { holds } from './damage';

export interface Skin {
  /** Three nodes per triangle. */
  triangles: Uint32Array;
  /** The beam under each edge of each triangle, or -1 where none runs. */
  edges: Int32Array;
}

const key = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);

export function makeSkin(triangles: readonly (readonly [number, number, number])[], beams: readonly { a: number; b: number }[]): Skin {
  const beamAt = new Map(beams.map((beam, i) => [key(beam.a, beam.b), i]));
  return {
    triangles: Uint32Array.from(triangles.flat()),
    edges: Int32Array.from(triangles.flatMap(([a, b, c]) => [key(a, b), key(b, c), key(c, a)].map((k) => beamAt.get(k) ?? -1))),
  };
}

/** The outside of a craft: its closed tanks, and the walls of its wings and frames. */
export const craftSkin = ({ hull, quads, beams }: Craft): Skin =>
  makeSkin([...hull.map((h) => h.nodes), ...quads.flatMap(([a, b, c, d]) => [[a, b, c] as const, [a, c, d] as const])], beams);

/** Writes the triangles still whole into `out` and returns how many indices that is. */
export function wholeTriangles(skin: Skin, flags: ArrayLike<number>, out: Uint32Array): number {
  let n = 0;
  for (let t = 0; t < skin.triangles.length; t += 3) {
    let whole = true;
    for (let k = 0; k < 3; k++) {
      const beam = skin.edges[t + k]!;
      if (beam >= 0 && !holds(flags[beam]!)) whole = false;
    }
    if (!whole) continue;
    for (let k = 0; k < 3; k++) out[n++] = skin.triangles[t + k]!;
  }
  return n;
}
