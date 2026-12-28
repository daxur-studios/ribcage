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
  camera: {
    eye: Vec3;
    target: Vec3;
    /** Keeps the camera level with the structure as it falls. */
    follow?: boolean;
    /** Keeps the camera beside a craft that travels and turns, by the nodes at its nose and tail. */
    chase?: {
      nose: number;
      tail: number;
      /** Keeps looking the same way however the craft turns, for one that tumbles. */
      steady?: boolean;
    };
  };
  /** A marked strip on flat ground, metres. */
  runway?: { x0: number; x1: number; z0: number; z1: number };
  /** How far the visitor sees before the haze closes, metres. */
  sight?: number;
}

/** Node positions after the last two steps, three numbers per node. */
export interface Seen {
  from: ArrayLike<number>;
  to: ArrayLike<number>;
}

/** Adds the commands for the step about to run. `step` counts from zero after a restart. `seen` is the newest picture, for a pilot to look at. */
export type Drive = (batch: CommandBatch, step: number, seen: Seen) => void;
