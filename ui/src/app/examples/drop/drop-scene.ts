/** Purpose: a metal tank held over the ground, ready to drop. */
import { CommandBatch, assemble, compileCraft, tank, type MaterialId } from '@daxur-studios/ribcage';
import { makeGround, sendGround } from '../../sim/ground';
import type { Scene } from '../../sim/scene';
import { craftSkin } from '../../sim/skin';

export interface DropOptions {
  material: MaterialId;
  /** Height of the tank's lowest point over the ground, metres. */
  height: number;
  pose: 'upright' | 'side';
  ground: 'flat' | 'ridge';
}

const RADIUS = 1.2;
const LENGTH = 6;
const NODE_RADIUS = 0.05;
const RIDGE_HEIGHT = 1.5;

/** A steep-sided wall across the middle, for breaking a back over. */
const ridge = (_x: number, z: number): number => (Math.abs(z) < 0.5 ? RIDGE_HEIGHT : 0);

export function dropScene({ material, height, pose, ground: kind }: DropOptions): Scene {
  const part = tank({ radius: RADIUS, length: LENGTH, ringNodes: 12, rings: 9, material, wallArea: 2.5e-4, mass: 2500, nodeRadius: NODE_RADIUS });
  const bottom = (kind === 'ridge' ? RIDGE_HEIGHT : 0) + height + NODE_RADIUS;
  const lying = pose === 'side';
  const craft = assemble({
    root: 'tank',
    parts: [{ id: 'tank', part }],
    joins: [],
    place: lying ? { x: 0, y: bottom + RADIUS, z: -LENGTH / 2, yaw: 0, pitch: 1 } : { x: 0, y: bottom, z: 0, yaw: 0 },
  });
  const ground = makeGround(120, 0.75, kind === 'ridge' ? ridge : undefined);
  const setup = new CommandBatch();
  sendGround(setup, ground);
  compileCraft(setup, craft, { collide: true });

  const middle = bottom + (lying ? RADIUS : LENGTH / 2);
  return {
    setup,
    ground,
    skin: craftSkin(craft),
    beamRadius: 0.035,
    camera: { eye: [12, middle + 5, 9.5], target: [0, middle - 0.5, 0], follow: true },
  };
}
