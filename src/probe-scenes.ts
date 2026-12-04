/**
 * Purpose: the parts of plan 008, phase 8.9 (tunnelling and the probe): the plane's wing alone, compiled
 * as the game sends a craft (segments, hull and collide flags, no air), as command bytes; and the aim
 * points the probe is fired at on the tank, the pod and that wing.
 * Value: `core/tests/probe.rs` fires the probe at the generators' own parts without a TypeScript host,
 * and `test/probe.test.ts` runs the same scenes in WebAssembly from the same bytes and checks that each
 * aimed face is still its part's widest opening. `scripts/probe-fixture.mjs` writes the wing to
 * `test/fixtures/wing.cmds`; the tank and the pod are 8.7's (`test/fixtures/tank.cmds`, `pod.cmds`).
 *
 * The wing is the plane's right wing (`test/fixtures/plane.craft.json`: span 5 m, chord 1.5 m, taper
 * 0.7, 0.5 m thick, five bays, carbon, 300 kg), its root at the origin, the span along +x.
 */

import { CommandBatch } from './commands.ts';
import { compileCraft } from './parts/assemble.ts';
import { loadCraft } from './parts/craft-file.ts';
import { onePartCraft } from './dock-scenes.ts';

/** The plane's wing, without its control surface (the probe hits the skin, not the aileron). */
export const PROBE_WING = { span: 5, chord: 1.5, taper: 0.7, thickness: 0.5, bays: 5, material: 'carbon', sparArea: 0.00024, skinArea: 0.00035, mass: 300 };

/**
 * Each part's aims, part-local node indices: the face whose opening the gap rule measures widest (the
 * probe goes for its centroid along its inward normal), an edge of that face (its midpoint) and a node
 * of it. The tank's and the pod's widest faces are cap fan triangles, whose fan edges are not beams, so
 * the edge aimed at is a fan edge; the wing's is the top skin of its root bay.
 */
export const PROBE_AIMS = {
  tank: { face: [8, 13, 12], edge: [8, 12], node: 12 },
  pod: { face: [0, 4, 5], edge: [0, 4], node: 0 },
  wing: { face: [0, 1, 5, 4], edge: [4, 5], node: 4 },
} as const;

/** The lone wing's commands. */
export function wingFixture(): Uint8Array {
  const { craft } = loadCraft(onePartCraft('wing', PROBE_WING));
  const b = new CommandBatch();
  compileCraft(b, craft, { rigid: true, hull: true, collide: true, selfCollide: true });
  return b.bytes;
}
