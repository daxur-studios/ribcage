// Plan 028, phase 28.2: a two-legged walker, tier T1. A torso (eight nodes and a head node, one
// rigid body), two thighs, two shins and two feet of four nodes (each its own rigid body) on hip,
// knee and ankle hinges, two arms of two pieces hanging free on shoulder and elbow hinges, and a
// character whose gait swings the leg servos from its heading and speed. The human and the robot
// (`human.ts`, `robot.ts`) are two sets of numbers for this one builder.
//
// The numbers were found by walking the Rust scene in core/tests/character_gait.rs; keep them in
// step with it.

import { CommandBatch, JOINT_SERVO, NO_SEGMENT } from '../commands.ts';

/** The numbers that make one walker different from another. */
export interface WalkerStyle {
  /** Masses in kilograms: upper body (trunk, head and arms), one thigh, one shin (with its foot: 1.25 times `shinKg` in all). */
  torsoKg: number;
  thighKg: number;
  shinKg: number;
  /** Half the torso's width, and a leg's sideways offset from the middle, metres. */
  halfWidth: number;
  legX: number;
  /** Servo torque cap of the legs, N·m, and rate, rad/s. */
  cap: number;
  rate: number;
  /** Gait: hip swing and knee bend in radians, and metres moved per cycle. */
  hipAmp: number;
  kneeAmp: number;
  stride: number;
}

export interface Walker {
  /** Torso nodes (eight corners), foot nodes (four per foot, left first) and each leg's joints. */
  torso: number[];
  feet: number[];
  hips: number[];
  knees: number[];
  ankles: number[];
  /** The head node, each arm's joints and hand node, left first. */
  head: number;
  shoulders: number[];
  elbows: number[];
  hands: number[];
  /** Each arm's shoulder and elbow hinge nodes (the first node of each axis), for drawing. */
  armHinges: { shoulder: number; elbow: number }[];
  character: number;
  /** Nodes, segments, joints and characters this walker used, to keep counting. */
  nodeCount: number;
  segmentCount: number;
  jointCount: number;
}

/** Where the walker stands, feet's middle on the ground, facing +z. */
export interface WalkerAt {
  x: number;
  y: number;
  z: number;
}

const FOOT_R = 0.04;
/** How far the toe reaches ahead of the shin, and how much higher than the heel it sits. */
const TOE_Z = 0.14;
const TOE_UP = 0.02;
const KNEE_Y = 0.49;
const ANKLE_Y = 0.1;
const HIP_Y = 0.94;
const TOP_Y = 1.54;
/** Head and arms: their share of `torsoKg`, which stays the whole upper body's mass. */
const HEAD_SHARE = 0.11;
const UPPER_ARM_SHARE = 0.045;
const FOREARM_SHARE = 0.035;
const HEAD_Y = 1.69;
const HEAD_R = 0.11;
const SHOULDER_Y = 1.46;
const ELBOW_Y = 1.16;
const HAND_Y = 0.86;
const HAND_R = 0.045;
/** How far an arm hangs outside the torso's side. */
const ARM_OUT = 0.08;
const SHOULDER_LIMIT = 2.0;
const ELBOW_MIN = -0.05;
const ELBOW_MAX = 2.2;
/** The hover height as a share of the straight-leg reach: a little over it, so the swinging leg has room. */
const HOVER_SHARE = 1.03;
const TILT_LIMIT = Math.PI / 3;
/** Hip and knee joint limits, radians. */
const HIP_LIMIT = 1.0;
const KNEE_MIN = -0.05;
const KNEE_MAX = 2.2;
const ANKLE_LIMIT = 1.2;

/** The arm hold of {@link restArms}: the turn rate in rad/s and the torque cap in N·m. */
const ARM_HOLD_RATE = 1;
const ARM_HOLD_CAP = 4;

/**
 * Holds the arms lightly at the sides (plan 028, phase 28.7). Free arms swing like pendulums for
 * more than ten seconds, and a walker whose hands move cannot park. A crowd wants this.
 */
export function restArms(batch: CommandBatch, walker: Walker): void {
  for (const j of [...walker.shoulders, ...walker.elbows]) batch.setJointTarget(j, JOINT_SERVO, 0, ARM_HOLD_RATE, ARM_HOLD_CAP);
}

/**
 * Appends a walker's commands to `batch`. The batch's next new node, segment, joint and character
 * numbers are `first.*`. Returns the indices and how many of each it used.
 */
export function addWalker(
  batch: CommandBatch,
  first: { node: number; segment: number; joint: number; character: number },
  at: WalkerAt,
  s: WalkerStyle,
): Walker {
  let node = first.node;
  const seg = (): number => {
    const k = first.segment + segments++;
    batch.addSegment(NO_SEGMENT, 0, 0.01, 1e-5);
    return k;
  };
  let segments = 0;
  const torsoSeg = seg();
  const thighSeg = [seg(), seg()];
  const shinSeg = [seg(), seg()];
  const footSeg = [seg(), seg()];
  const upperSeg = [seg(), seg()];
  const foreSeg = [seg(), seg()];
  const headKg = s.torsoKg * HEAD_SHARE;
  const upperKg = s.torsoKg * UPPER_ARM_SHARE;
  const foreKg = s.torsoKg * FOREARM_SHARE;
  const trunkKg = s.torsoKg - headKg - 2 * (upperKg + foreKg);
  const add = (x: number, y: number, z: number, kg: number, r: number, segment: number): number => {
    batch.addNode(at.x + x, at.y + y, at.z + z, 1 / kg, r);
    batch.setNodeSegment(node, segment);
    return node++;
  };

  const torso: number[] = [];
  for (let k = 0; k < 8; k++) {
    const x = k & 1 ? s.halfWidth : -s.halfWidth;
    const y = k & 2 ? TOP_Y : HIP_Y;
    const z = k & 4 ? 0.12 : -0.12;
    torso.push(add(x, y, z, trunkKg / 8, 0.03, torsoSeg));
  }
  const feet: number[] = [];
  const lx = [s.legX, -s.legX];
  for (let leg = 0; leg < 2; leg++) {
    for (let k = 0; k < 4; k++) {
      const x = lx[leg]! + (k & 1 ? 0.05 : -0.05);
      const z = k & 2 ? TOE_Z : -0.07;
      const y = FOOT_R + (k & 2 ? TOE_UP : 0);
      feet.push(add(x, y, z, s.shinKg / 16, FOOT_R, footSeg[leg]!));
    }
  }
  // A hinge's three nodes on one body: two on the axis (along x), one reference off it.
  const triple = (x: number, y: number, flip: boolean, segment: number, kg: number): [number, number, number] => {
    const [a, b] = flip ? [x + 0.06, x - 0.06] : [x - 0.06, x + 0.06];
    return [add(a, y, 0, kg, 0.02, segment), add(b, y, 0, kg, 0.02, segment), add(x, y, 0.1, kg, 0.02, segment)];
  };
  const hinges: [number[], number[], number[], number[], number[], number[]][] = [];
  for (let leg = 0; leg < 2; leg++) {
    const x = lx[leg]!;
    const ta = triple(x, HIP_Y, true, torsoSeg, 0.1);
    const hb = triple(x, HIP_Y, true, thighSeg[leg]!, s.thighKg / 6);
    const ka = triple(x, KNEE_Y, false, thighSeg[leg]!, s.thighKg / 6);
    const kb = triple(x, KNEE_Y, false, shinSeg[leg]!, s.shinKg / 6);
    const aa = triple(x, ANKLE_Y, false, shinSeg[leg]!, s.shinKg / 12);
    const ab = triple(x, ANKLE_Y, false, footSeg[leg]!, s.shinKg / 12);
    hinges.push([ta, hb, ka, kb, aa, ab]);
  }
  // The head is welded to the torso.
  const head = add(0, HEAD_Y, 0, headKg, HEAD_R, torsoSeg);
  // Arms hang free: a shoulder and an elbow hinge, no servo.
  const hands: number[] = [];
  const arms = [1, -1].map((side, arm) => {
    const x = side * (s.halfWidth + ARM_OUT);
    const ta = triple(x, SHOULDER_Y, true, torsoSeg, 0.1);
    const ub = triple(x, SHOULDER_Y, true, upperSeg[arm]!, upperKg / 6);
    const ea = triple(x, ELBOW_Y, true, upperSeg[arm]!, upperKg / 6);
    const fb = triple(x, ELBOW_Y, true, foreSeg[arm]!, foreKg / 6);
    hands.push(add(x, HAND_Y, 0, foreKg / 2, HAND_R, foreSeg[arm]!));
    return [ta, ub, ea, fb] as const;
  });
  for (const seg of [torsoSeg, ...thighSeg, ...shinSeg, ...footSeg, ...upperSeg, ...foreSeg]) batch.makeRigid(seg);

  const hips: number[] = [];
  const knees: number[] = [];
  const ankles: number[] = [];
  let joint = first.joint;
  for (const [ta, hb, ka, kb, aa, ab] of hinges) {
    batch.addJoint(ta[0]!, ta[1]!, ta[2]!, hb[0]!, hb[1]!, hb[2]!, -HIP_LIMIT, HIP_LIMIT);
    hips.push(joint++);
    batch.addJoint(ka[0]!, ka[1]!, ka[2]!, kb[0]!, kb[1]!, kb[2]!, KNEE_MIN, KNEE_MAX);
    knees.push(joint++);
    batch.addJoint(aa[0]!, aa[1]!, aa[2]!, ab[0]!, ab[1]!, ab[2]!, -ANKLE_LIMIT, ANKLE_LIMIT);
    ankles.push(joint++);
  }

  const shoulders: number[] = [];
  const elbows: number[] = [];
  for (const [ta, ub, ea, fb] of arms) {
    batch.addJoint(ta[0], ta[1], ta[2], ub[0], ub[1], ub[2], -SHOULDER_LIMIT, SHOULDER_LIMIT);
    shoulders.push(joint++);
    batch.addJoint(ea[0], ea[1], ea[2], fb[0], fb[1], fb[2], ELBOW_MIN, ELBOW_MAX);
    elbows.push(joint++);
  }

  const k = s.torsoKg / 46;
  const hip = (TOP_Y + HIP_Y) / 2 - FOOT_R;
  // The head raises the torso body's centre, which is what the hover holds.
  const lift = (headKg * (HEAD_Y - (TOP_Y + HIP_Y) / 2)) / (trunkKg + headKg);
  batch.addCharacter(torso[0]!, feet[0]!, 8, hip * HOVER_SHARE + lift, 3000 * k, 1400 * k, 1400 * k, TILT_LIMIT);
  batch.setCharacterGait(first.character, s.hipAmp, s.kneeAmp, s.stride, s.cap, s.rate);
  for (let leg = 0; leg < 2; leg++) batch.addCharacterLeg(first.character, leg + 1, hips[leg]!, knees[leg]!, 0.5 * leg, ankles[leg]!);

  return {
    torso,
    feet,
    hips,
    knees,
    ankles,
    head,
    shoulders,
    elbows,
    hands,
    armHinges: arms.map(([ta, , ea]) => ({ shoulder: ta[0], elbow: ea[0] })),
    character: first.character,
    nodeCount: node - first.node,
    segmentCount: segments,
    jointCount: joint - first.joint,
  };
}
