/**
 * Purpose: named actions (plan 014, phase 14.0). A craft declares actions such as `throttle`,
 * `deploy` or `steer`, each a list of joint targets; the host sends one by name and value, and the
 * result is plain joint commands (`CMD_SET_JOINT_TARGET`), so a recording replays without knowing
 * about actions at all.
 * Value: no consumer wires joint numbers or drive signs by hand; the craft file says them once.
 */

import { JOINT_FREE, JOINT_ROTOR, JOINT_SERVO, type CommandBatch } from '../commands.ts';
import type { Craft } from './assemble.ts';

/** How a target drives its joint: let it swing, hold an angle, or spin at a speed. */
export type JointMode = 'free' | 'servo' | 'rotor';
export const JOINT_MODES: readonly JointMode[] = ['free', 'servo', 'rotor'];

/** One joint an action drives. The joint is named by the part hinged (or slid) on it (the join's child). */
export interface ActionTarget {
  joint: string;
  mode: JointMode;
  /**
   * The action's value times `scale` is the target: an angle in radians for a servo, a speed in
   * rad/s for a rotor (ignored for `free`). On a slider (14.2) a servo's target is metres and its
   * rate m/s, its cap newtons, and a rotor is refused. A negative scale turns the other way, as the far side's
   * wheels do.
   */
  scale: number;
  /** A servo's rate toward its target in rad/s, or m/s on a slider (0 for the other modes). */
  rate: number;
  /** Drive torque cap in newton-metres. */
  cap: number;
}

export interface CraftAction {
  name: string;
  targets: ActionTarget[];
}

const MODE_CODE: Readonly<Record<JointMode, number>> = { free: JOINT_FREE, servo: JOINT_SERVO, rotor: JOINT_ROTOR };

/**
 * Appends the joint commands of action `name` at `value`, in the action's target order. `jointBase`
 * is the core's number of the craft's first joint (0 when the craft's joints were the world's
 * first). Throws for an action the craft does not have.
 */
export function sendAction(batch: CommandBatch, craft: Craft, name: string, value: number, jointBase = 0): void {
  const action = craft.actions.find((a) => a.name === name);
  if (action === undefined) throw new Error(`the craft has no action ${JSON.stringify(name)}; it has ${craft.actions.map((a) => a.name).join(', ') || 'none'}`);
  for (const t of action.targets) {
    const k = craft.joints.findIndex((j) => craft.tree[j.child]!.id === t.joint);
    // A wheel unit's rotor is its spin drive, apart from its steering servo (14.9).
    if (craft.joints[k]?.kind === 'unit' && t.mode === 'rotor') {
      batch.setUnitSpin(jointBase + k, value * t.scale, t.cap);
      continue;
    }
    batch.setJointTarget(jointBase + k, MODE_CODE[t.mode], t.mode === 'free' ? 0 : value * t.scale, t.rate, t.cap);
  }
}

/**
 * Locks (or frees) the joint of the part `id` hinged or slid on its parent (plan 014, phase 14.5):
 * the joint holds the angle or slide it has now and gives way past `breakLoad` (newton-metres on a
 * hinge, newtons on a slider). The craft file names no lock: a lock is a host decision taken once a
 * leg has swung home, so it is a plain `CMD_SET_JOINT_LOCK` and a recording replays it as one.
 */
export function lockJoint(batch: CommandBatch, craft: Craft, id: string, locked: boolean, breakLoad: number, jointBase = 0): void {
  const k = craft.joints.findIndex((j) => craft.tree[j.child]!.id === id);
  if (k < 0) throw new Error(`the craft has no joint on part ${JSON.stringify(id)}`);
  batch.setJointLock(jointBase + k, locked, breakLoad);
}
