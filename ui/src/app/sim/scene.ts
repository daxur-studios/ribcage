/** Purpose: what an example hands to the stage. Value: a scene is plain data, so it runs the same in a test as on screen. */
import type { CommandBatch } from '@daxur-studios/ribcage';
import type { Ground } from './ground';
import type { Skin } from './skin';

export type Vec3 = readonly [number, number, number];

export interface Scene {
  /** Builds the whole world. */
  setup: CommandBatch;
  ground: Ground;
  skin: Skin;
  /** Drawn thickness of a beam, metres. */
  beamRadius: number;
  /** `follow` keeps the camera level with the structure as it falls. */
  camera: { eye: Vec3; target: Vec3; follow?: boolean };
}

/** Adds the commands for the step about to run. `step` counts from zero after a restart. */
export type Drive = (batch: CommandBatch, step: number) => void;
