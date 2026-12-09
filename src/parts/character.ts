// Plan 028, phase 28.0: the character capsule. Eight nodes at the corners of a box, one rigid
// body, a character on it. The default is a 70 kg human, 1.8 m tall, hip 0.9 m.

import { CommandBatch, SEG_NEVER_LIVE } from '../commands.ts';
import { NO_SEGMENT } from '../commands.ts';

export interface CapsuleSpec {
  /** Feet position (the box's bottom centre), metres. */
  x: number;
  y: number;
  z: number;
  mass: number;
  height: number;
  width: number;
  /** Height the centre holds above the lowest foot. */
  hip: number;
  capTwist: number;
  capHover: number;
  capPush: number;
  tiltLimit: number;
  /** Node radius, metres; the feet's lowest point sits this far above `y`. */
  radius: number;
}

export const HUMAN: CapsuleSpec = {
  x: 0, y: 0, z: 0,
  mass: 70, height: 1.8, width: 0.4, hip: 0.9,
  capTwist: 620, capHover: 1400, capPush: 350, tiltLimit: Math.PI / 3,
  radius: 0.1,
};

export interface Capsule {
  /** Node indices: 0 to 3 the feet, 4 to 7 the head. */
  nodes: number[];
  segment: number;
  character: number;
}

/**
 * Appends the capsule's commands to `batch`, whose first new node will be `firstNode`, first new
 * segment `firstSegment` and first new character `firstCharacter`. Returns the indices.
 */
export function addCapsule(batch: CommandBatch, firstNode: number, firstSegment: number, firstCharacter: number, spec: Partial<CapsuleSpec> = {}): Capsule {
  const s = { ...HUMAN, ...spec };
  const seg = batch.addSegment(NO_SEGMENT, SEG_NEVER_LIVE, 0.01, 1e-5);
  void seg;
  const nodes: number[] = [];
  const half = s.width / 2;
  for (let k = 0; k < 8; k++) {
    const px = k & 1 ? half : -half;
    const pz = k & 2 ? half : -half;
    const py = k & 4 ? s.height + s.radius : s.radius;
    batch.addNode(s.x + px, s.y + py, s.z + pz, 8 / s.mass, s.radius);
    nodes.push(firstNode + k);
    batch.setNodeSegment(firstNode + k, firstSegment);
  }
  batch.makeRigid(firstSegment);
  batch.addCharacter(nodes[0]!, nodes[0]!, 4, s.hip, s.capTwist, s.capHover, s.capPush, s.tiltLimit);
  return { nodes, segment: firstSegment, character: firstCharacter };
}
