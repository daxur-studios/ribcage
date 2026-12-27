/** Purpose: a tall hollow chimney fixed at its foot, and a charge on the ground beside it. */
import { CommandBatch, assemble, compileCraft, tank } from '@daxur-studios/ribcage';
import { makeGround, sendGround } from '../../sim/ground';
import type { Drive, Scene, Vec3 } from '../../sim/scene';
import { craftSkin } from '../../sim/skin';

const RADIUS = 1.4;
const HEIGHT = 18;
const RING = 12;
/** How far the blast is worked out, metres for each cube root of a kilogram. */
const REACH = 15;
/** Beams this close are cut outright, as the library's own `Charge` does, metres for each cube root of a kilogram. */
const CUT = 0.5;

export const chargeAt = (distance: number): Vec3 => [RADIUS + distance, 0.5, 0];

export interface BlastScene extends Scene {
  /** Each beam's middle, where it stands before the blast. */
  middles: readonly Vec3[];
}

export function blastScene(): BlastScene {
  const part = tank({ radius: RADIUS, length: HEIGHT, ringNodes: RING, rings: 19, material: 'steel', wallArea: 1.5e-4, mass: 9000, nodeRadius: 0.06 });
  const craft = assemble({ root: 'chimney', parts: [{ id: 'chimney', part }], joins: [], place: { x: 0, y: 0.06, z: 0, yaw: 0 } });
  const ground = makeGround(160, 2);
  const setup = new CommandBatch();
  sendGround(setup, ground);
  compileCraft(setup, craft, { collide: true });
  for (const [i, n] of craft.nodes.entries()) if (n.y < 0.07) setup.setInvMass(i, 0);
  // The upright beams catch the blast for the strip of wall around them.
  const strip = (2 * Math.PI * RADIUS) / RING;
  for (const [i, { a, b }] of craft.beams.entries()) {
    const [p, q] = [craft.nodes[a]!, craft.nodes[b]!];
    if (Math.hypot(p.x - q.x, p.z - q.z) < 0.01) setup.setBeamBlastWidth(i, strip);
  }
  const middles = craft.beams.map(({ a, b }): Vec3 => {
    const [p, q] = [craft.nodes[a]!, craft.nodes[b]!];
    return [(p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2];
  });
  return { middles, setup, ground, skin: craftSkin(craft), beamRadius: 0.04, camera: { eye: [24, 9, 31], target: [1, 8.5, 0] } };
}

/** Sets the charge off on the first step after a restart. */
export function blastDrive({ middles }: BlastScene, charge: () => { kg: number; distance: number }): Drive {
  return (batch, step) => {
    if (step !== 0) return;
    const { kg, distance } = charge();
    const at = chargeAt(distance);
    const size = Math.cbrt(kg);
    for (const [beam, m] of middles.entries()) if (Math.hypot(m[0] - at[0], m[1] - at[1], m[2] - at[2]) < CUT * size) batch.breakBeam(beam);
    batch.blast(...at, kg, REACH * size);
  };
}
