// Plan 028, phase 28.5: the damage profiles. The core has generic per-joint thresholds
// (`setJointHurt`, `setJointPinBreak`, `setCharacterDamage`); a profile is only the table of
// numbers a host sends for one kind of character. The cat has none: nothing on it is ever
// hurt or torn. Thresholds are guesses tuned in `core/tests/damage.rs` and logged in the record.

import type { CommandBatch } from '../commands.ts';
import type { Walker } from './walker.ts';

/** Pin forces and fall speeds that hurt or tear a walker's joints. */
export interface DamageProfile {
  /** Pin force (N) that hurts a shoulder or elbow, `Infinity` for never. */
  armHurt: number;
  /** Pin force (N) that tears a shoulder or elbow off, `Infinity` for never. */
  armTear: number;
  /** Downward speed (m/s) at which a landing is reported, and at which it hurts the legs. */
  landing: number;
  legHurtSpeed: number;
}

/** Hurt on, tear off: a 6 m/s block hurts one arm and leaves it on; a 3 m drop hurts both legs. */
export const HUMAN_DAMAGE: DamageProfile = { armHurt: 700, armTear: Infinity, landing: 4, legHurtSpeed: 6 };
/** Hurt on, tear on at a high threshold: a 15 m/s block takes an arm off, 6 m/s does not. */
export const ROBOT_DAMAGE: DamageProfile = { armHurt: 2000, armTear: 4000, landing: 4, legHurtSpeed: 12 };

/** Appends the damage commands for `walker` to `batch`. */
export function addDamage(batch: CommandBatch, walker: Walker, profile: DamageProfile): void {
  for (let leg = 0; leg < 2; leg++) {
    for (const j of [walker.hips[leg]!, walker.knees[leg]!, walker.ankles[leg]!]) batch.setJointHurt(j, Infinity, 0.5, 0);
  }
  for (let arm = 0; arm < 2; arm++) {
    for (const j of [walker.shoulders[arm]!, walker.elbows[arm]!]) {
      batch.setJointHurt(j, profile.armHurt, 0.8, 0.2);
      if (Number.isFinite(profile.armTear)) batch.setJointPinBreak(j, profile.armTear);
    }
  }
  batch.setCharacterDamage(walker.character, profile.landing, profile.legHurtSpeed);
}
