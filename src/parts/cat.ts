// Plan 028, phase 28.3: the cat. A torso (eight nodes, one rigid body), four thighs and four shins
// (each its own rigid body, the shin ending in a two-node paw) on hip and knee hinges, and a
// character that trots them, stays level with the ground and turns feet-down out of the air.
//
// The numbers were found with the Rust scene in core/tests/character_cat.rs; keep them in step.
// The sums are written in the same order as there, so both give one hash.

import { CommandBatch, NO_SEGMENT, SEG_BLAST_OWN_RADIUS } from '../commands.ts';

const FOOT_R = 0.025;
const KNEE_Y = 0.145;
const HIP_Y = 0.265;
const TOP_Y = 0.385;
/** A leg's offset from the middle: sideways and along. */
const LEG_X = 0.08;
const LEG_Z = 0.17;
const HALF_W = 0.065;
const HALF_L = 0.2;
const HOVER_SHARE = 1.02;
const TORSO_KG = 3.0;
const THIGH_KG = 0.35;
const SHIN_KG = 0.25;
/** Assist caps: upright twist (N·m), hover and push (N), and the twist in mid-air (N·m). */
const CAP_TWIST = 40;
const CAP_HOVER = 150;
const CAP_PUSH = 80;
const AIR_CAP = 20;
const TILT_LIMIT = Math.PI / 3;
const HIP_AMP = 0.5;
const KNEE_AMP = 1.2;
const STRIDE = 0.5;
const SERVO_CAP = 15;
const SERVO_RATE = 14;
/** Trot: diagonal pairs together. Legs: front left, front right, hind left, hind right. */
const OFFSETS = [0, 0.5, 0.5, 0];

export interface Cat {
  /** Torso nodes (eight corners), paw nodes (two per paw, in leg order) and each leg's joints. */
  torso: number[];
  feet: number[];
  hips: number[];
  knees: number[];
  /** Each leg's hip and knee hinge nodes (the first node of each axis), for drawing. */
  hinges: { hip: number; knee: number }[];
  character: number;
  /** Nodes, segments, joints and characters this cat used, to keep counting. */
  nodeCount: number;
  segmentCount: number;
  jointCount: number;
}

/** Options of {@link addCat}. */
export interface CatOptions {
  /**
   * Blast area to body size (plan 028, phase 28.9): flags every segment `SEG_BLAST_OWN_RADIUS`, so a
   * blast takes the cat's 64 nodes by their own radii, about 0.047 m² in all, a cat's side. Without
   * it each node's footprint is floored at 5 cm and the cat catches 0.50 m², about a human's.
   * Off by default only so the recorded cat hashes of 28.3 to 28.10 stay; turn it on wherever a
   * blast can reach the cat.
   */
  blastBodySize?: boolean;
}

/** The cat's blast area with {@link CatOptions.blastBodySize}, m²: the sum of π r² over its nodes. */
export const CAT_BLAST_AREA = Math.PI * (8 * 0.02 ** 2 + 8 * FOOT_R ** 2 + 48 * 0.012 ** 2);

/**
 * Appends a cat's commands to `batch`, the middle of its paws on the ground at `at`, facing +z.
 * The batch's next new node, segment, joint and character numbers are `first.*`.
 */
export function addCat(
  batch: CommandBatch,
  first: { node: number; segment: number; joint: number; character: number },
  at: { x: number; y: number; z: number },
  options: CatOptions = {},
): Cat {
  const flags = options.blastBodySize ? SEG_BLAST_OWN_RADIUS : 0;
  let node = first.node;
  let segments = 0;
  const seg = (): number => {
    const k = first.segment + segments++;
    batch.addSegment(NO_SEGMENT, flags, 0.01, 1e-5);
    return k;
  };
  const torsoSeg = seg();
  const thighSeg = [seg(), seg(), seg(), seg()];
  const shinSeg = [seg(), seg(), seg(), seg()];
  const add = (x: number, y: number, z: number, kg: number, r: number, segment: number): number => {
    batch.addNode(at.x + x, at.y + y, at.z + z, 1 / kg, r);
    batch.setNodeSegment(node, segment);
    return node++;
  };

  const torso: number[] = [];
  for (let k = 0; k < 8; k++) {
    torso.push(add(k & 1 ? HALF_W : -HALF_W, k & 2 ? TOP_Y : HIP_Y, k & 4 ? HALF_L : -HALF_L, TORSO_KG / 8, 0.02, torsoSeg));
  }
  const legs: [number, number][] = [[LEG_X, LEG_Z], [-LEG_X, LEG_Z], [LEG_X, -LEG_Z], [-LEG_X, -LEG_Z]];
  const feet: number[] = [];
  legs.forEach(([x, z], leg) => {
    for (const side of [-0.02, 0.02]) feet.push(add(x + side, FOOT_R, z, SHIN_KG / 4, FOOT_R, shinSeg[leg]!));
  });
  // A hinge's three nodes on one body: two on the axis (along x), one reference off it.
  const triple = (x: number, y: number, z: number, flip: boolean, segment: number, kg: number): [number, number, number] => {
    const [a, b] = flip ? [x + 0.025, x - 0.025] : [x - 0.025, x + 0.025];
    return [add(a, y, z, kg, 0.012, segment), add(b, y, z, kg, 0.012, segment), add(x, y, z + 0.04, kg, 0.012, segment)];
  };
  const triples = legs.map(([x, z], leg) => {
    // A front leg's elbow points back, a hind leg's knee forward.
    const front = leg < 2;
    return [
      triple(x, HIP_Y, z, true, torsoSeg, 0.02),
      triple(x, HIP_Y, z, true, thighSeg[leg]!, THIGH_KG / 6),
      triple(x, KNEE_Y, z, front, thighSeg[leg]!, THIGH_KG / 6),
      triple(x, KNEE_Y, z, front, shinSeg[leg]!, SHIN_KG / 6),
    ] as const;
  });
  for (const s of [torsoSeg, ...thighSeg, ...shinSeg]) batch.makeRigid(s);

  const hover = ((TOP_Y + HIP_Y) / 2 - FOOT_R) * HOVER_SHARE;
  batch.addCharacter(torso[0]!, feet[0]!, 8, hover, CAP_TWIST, CAP_HOVER, CAP_PUSH, TILT_LIMIT);
  batch.setCharacterBalance(first.character, true, AIR_CAP);
  batch.setCharacterGait(first.character, HIP_AMP, KNEE_AMP, STRIDE, SERVO_CAP, SERVO_RATE);

  const hips: number[] = [];
  const knees: number[] = [];
  let joint = first.joint;
  triples.forEach(([ta, hb, ka, kb], leg) => {
    batch.addJoint(ta[0], ta[1], ta[2], hb[0], hb[1], hb[2], -1.2, 1.2);
    hips.push(joint++);
    batch.addJoint(ka[0], ka[1], ka[2], kb[0], kb[1], kb[2], -0.05, 2.2);
    knees.push(joint++);
    batch.addCharacterLeg(first.character, leg + 1, hips[leg]!, knees[leg]!, OFFSETS[leg]!);
  });

  return {
    torso,
    feet,
    hips,
    knees,
    hinges: triples.map(([ta, , ka]) => ({ hip: ta[0], knee: ka[0] })),
    character: first.character,
    nodeCount: node - first.node,
    segmentCount: segments,
    jointCount: joint - first.joint,
  };
}
