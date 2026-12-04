/**
 * Purpose: the parts of plan 008, phase 8.7 (spawning and docking without explosions): one lone tank
 * and one lone pod, each standing upright at the origin, compiled as the game sends a craft (segments,
 * never-live segments rigid, hull and collide flags), as command bytes.
 * Value: `core/tests/dock.rs` copies them into its spawn and dock scenes without a TypeScript host,
 * and `test/dock.test.ts` builds the same scenes in WebAssembly from the same bytes, so the native and
 * WebAssembly hashes are of one scene. `scripts/dock-fixture.mjs` writes them to `test/fixtures/`.
 *
 * The tank is the raft's (radius 0.6 m, length 1.8 m, eight ring nodes, two rings, aluminium, 700 kg,
 * turned 3 units so a ring has a flat wall at 0°); the pod is the raft's (bottom radius 0.6 m, top
 * 0.4 m, height 0.8 m, 200 kg). Both are placed with their bottom ring at y = 0 and their axis on y.
 */

import { CommandBatch } from './commands.ts';
import { compileCraft } from './parts/assemble.ts';
import { loadCraft } from './parts/craft-file.ts';

/** The lone tank's parameters (8.9's probe fires at it too). */
export const TANK = { radius: 0.6, length: 1.8, ringNodes: 8, rings: 2, material: 'aluminium', wallArea: 0.0005, mass: 700, turn: 3 };
/** The lone pod's parameters. */
export const POD = { ringNodes: 8, bottomRadius: 0.6, topRadius: 0.4, height: 0.8, material: 'aluminium', memberArea: 0.0004, mass: 200, turn: 3 };

/** A one-part craft file of `type` with `params`, its root at the origin, upright. */
export function onePartCraft(type: string, params: object): string {
  return JSON.stringify({
    format: 'ribcage-craft',
    version: 1,
    root: type,
    place: { x: 0, y: 0, z: 0, yaw: 0 },
    parts: [{ id: type, type, params }],
    joins: [],
  });
}

function compiled(text: string): Uint8Array {
  const { craft } = loadCraft(text);
  const b = new CommandBatch();
  compileCraft(b, craft, { rigid: true, hull: true, collide: true, selfCollide: true });
  return b.bytes;
}

/** The lone tank's commands. */
export function tankFixture(): Uint8Array {
  return compiled(onePartCraft('tank', TANK));
}

/** The lone pod's commands. */
export function podFixture(): Uint8Array {
  return compiled(onePartCraft('pod', POD));
}
