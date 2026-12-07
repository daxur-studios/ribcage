/**
 * Purpose: the example scenes of milestone 11 (plan 014, phase 14.7), built from the craft file's
 * joints and named actions: the wheel-unit rover on sand, the three-hinge arm, the hopper on its
 * compact legs and the plane with retractable gear. Each scene carries a few `controls`: a button on
 * the craft page that sends one named action (or a lock) with the next step's commands.
 * Value: the page and the headless checks drive the same scenes the same way, and a recording of one
 * replays without knowing about actions, because a press is only joint commands in the step's list.
 *
 * The scenes keep their numbers here (not in tests) so a game can start from the same craft.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';
import type { Flight } from './flight.ts';
import { GROUNDS, ROVER_PARAMS, placeGround, roverField } from './ground-scenes.ts';
import { PAD, prepareDrop } from './landing.ts';
import { lockJoint, sendAction } from './parts/actions.ts';
import { armCraftFile, type ArmSpec } from './parts/arm.ts';
import { compileCraft, type Craft } from './parts/assemble.ts';
import { loadCraft, saveCraft } from './parts/craft-file.ts';
import { withCompactLegs, withGear, type LegSpec } from './parts/legs.ts';
import { unitRoverCraftFile, type UnitRoverParams } from './parts/unit.ts';
import type { Scenario } from './craft-page.ts';
import { compileTerrain, flatTerrain } from './terrain.ts';

/** One button of a scene: `press` appends the commands it stands for to the next step's list. */
export interface MechControl {
  id: string;
  label: string;
  title: string;
}

export interface Mech {
  controls: readonly MechControl[];
  /** Appends the commands of control `id` pressed before step `step`. */
  press(batch: CommandBatch, id: string, step: number): void;
}

// ---- the wheel-unit rover ---------------------------------------------------------------------

/** The unit rover of `test/wheel-units.test.ts`: the hand-wired rover's chassis on four sprung, steered units. */
export const UNIT_ROVER: UnitRoverParams = {
  rover: ROVER_PARAMS,
  sag: 0.08,
  shock: 0.3,
  stroke: 0.22,
  dampingRatio: 0.5,
  designRadius: 8,
  throttleCap: 150,
  brakeCap: 400,
  steerCap: 3000,
  steerRate: 1.5,
};
/** Rotor speed in rad/s the drive buttons ask for (0.8 m/s on a 0.4 m wheel). */
export const UNIT_SPEED = 2;
/** The front servos are sent at step 0 so they hold zero (unsent they are free and the rover wanders). */
export const UNIT_SETTLE = 240;

export function unitRoverScenario(groundName = 'sand'): Scenario {
  const ground = GROUNDS.find((g) => g.name === groundName) ?? GROUNDS.find((g) => g.name === 'sand')!;
  const loaded = loadCraft(saveCraft(unitRoverCraftFile(UNIT_ROVER)));
  const craft = loaded.craft;
  const field = roverField();
  const setup = new CommandBatch();
  placeGround(setup, field, ground);
  compileCraft(setup, craft, { rigid: true, structDamp: 0, breakGroups: false, wheelContact: true });
  const flight: Flight = { loaded, field, setup, thrusterCount: 0, segmentOf: [] };
  const mech: Mech = {
    controls: [
      { id: 'drive', label: 'Drive', title: 'Drive straight at 0.8 m/s (action steer 0, then cruise)' },
      { id: 'left', label: 'Circle left', title: 'Steer to the design circle (8 m) and drive round it (actions steer, throttle)' },
      { id: 'right', label: 'Circle right', title: 'The same circle to the right' },
      { id: 'brake', label: 'Brake', title: 'Hold every wheel still (action brake)' },
    ],
    press(batch, id) {
      if (id === 'drive') {
        sendAction(batch, craft, 'steer', 0);
        sendAction(batch, craft, 'cruise', UNIT_SPEED);
      } else if (id === 'left' || id === 'right') {
        sendAction(batch, craft, 'steer', id === 'left' ? 1 : -1);
        sendAction(batch, craft, 'throttle', UNIT_SPEED);
      } else if (id === 'brake') sendAction(batch, craft, 'brake', 1);
    },
  };
  return {
    kind: 'unit',
    flight,
    script: (batch, step) => {
      if (step === 0) sendAction(batch, craft, 'steer', 0);
    },
    steps: null,
    ground,
    mech,
  };
}

// ---- the arm ----------------------------------------------------------------------------------

/** The arm of `test/arm.test.ts`: a 1500 kg base and three links on servo hinges, lifting a 20 kg block. */
export const ARM: ArmSpec = {
  id: 'arm',
  base: { length: 1.2, mass: 1500 },
  links: [
    { length: 0.7, mass: 120 },
    { length: 0.6, mass: 40 },
    { length: 0.4, mass: 15 },
  ],
  width: 0.3,
  height: 0.1,
  baseHeight: 0.1,
  rise: 0.8,
  rate: 3,
  caps: [2000, 1000, 400],
  names: ['shoulder', 'elbow', 'wrist'],
};
export const ARM_BLOCK = { mass: 20, length: 0.2 };
/** The hinge angles (radians) the Reach button asks for, shoulder to wrist. */
export const ARM_REACH = [0.6, 0.5, 0.3] as const;
const ARM_LINKS = ['armLink0', 'armLink1', 'armLink2'];
/** Newton-metres each locked hinge holds before it lets go. */
export const ARM_LOCK_BREAK = 5000;

export function armScenario(): Scenario {
  const loaded = loadCraft(saveCraft(armCraftFile(ARM, { x: 0, y: 0.06, z: 0 }, ARM_BLOCK)));
  const craft = loaded.craft;
  const field = flatTerrain(41, 41, -20, -20, 1);
  const setup = new CommandBatch();
  compileTerrain(setup, field);
  compileCraft(setup, craft, { rigid: true, structDamp: 0, breakGroups: false });
  const flight: Flight = { loaded, field, setup, thrusterCount: 0, segmentOf: [] };
  const names = ARM.names!;
  const free = (batch: CommandBatch): void => {
    for (const [k, j] of craft.joints.entries()) if (ARM_LINKS.includes(craft.tree[j.child]!.id)) batch.setJointTarget(k, 0, 0, 0, 0);
  };
  const mech: Mech = {
    controls: [
      { id: 'reach', label: 'Reach', title: 'Swing the three hinges to 0.6, 0.5 and 0.3 rad, lifting the block' },
      { id: 'lock', label: 'Lock', title: 'Lock the hinges where they are and let the servos go: the lock holds the block' },
      { id: 'lower', label: 'Lower', title: 'Unlock and swing back to rest' },
    ],
    press(batch, id) {
      if (id === 'reach') names.forEach((n, i) => sendAction(batch, craft, n, ARM_REACH[i]!));
      else if (id === 'lock') {
        for (const l of ARM_LINKS) lockJoint(batch, craft, l, true, ARM_LOCK_BREAK);
        free(batch);
      } else if (id === 'lower') {
        for (const l of ARM_LINKS) lockJoint(batch, craft, l, false, 0);
        for (const n of names) sendAction(batch, craft, n, 0);
      }
    },
  };
  return {
    kind: 'arm',
    flight,
    script: (batch, step) => {
      if (step === 0) for (const n of names) sendAction(batch, craft, n, 0);
    },
    steps: null,
    mech,
  };
}

// ---- legs and gear ----------------------------------------------------------------------------

/** The hopper's compact leg (`test/legs.test.ts`): strut on a servo hinge, a slider shock, a foot pad. */
export const HOPPER_LEG: Omit<LegSpec, 'id' | 'parent' | 'parentPort'> = {
  mountWidth: 0.7653668647301797,
  mountHeight: 0.625,
  offset: 0.3,
  strutLength: 2.3,
  shock: 0.6,
  strutWidth: 0.3,
  lean: 0.45,
  reach: 0.5,
  stroke: 0.35,
  stiffness: 3e5,
  damping: 2e4,
  memberArea: 2e-4,
  bracketArea: 1e-3,
  masses: [100, 60, 30],
  swingRate: 1.5,
  swingCap: 2e4,
};
/** Newton-metres a deployed leg's lock holds before it lets go (ten times the 3 m/s landing's load, 14.5). */
export const HOPPER_LOCK_BREAK = 3e5;

/** The hopper's craft file with its four welded legs swapped for compact ones (`deploy` and `retract` actions). */
export function compactHopperText(hopperText: string): string {
  return saveCraft(withCompactLegs(loadCraft(hopperText).file, () => ({ ...HOPPER_LEG })).file);
}

/** The reference plane's gear, two wheeled legs: the main pair on the fuselage and a tail pair. */
export const planeGear = (id: string, parent: string, port: string, mountHeight: number): LegSpec => ({
  id,
  parent,
  parentPort: port,
  mountWidth: 0.5,
  mountHeight,
  offset: 0.45,
  lean: 0.97,
  strutLength: 0.8,
  shock: 0.5,
  strutWidth: 0.2,
  reach: 0.2,
  stroke: 0.3,
  stiffness: 2.5e5,
  damping: 2e4,
  memberArea: 4e-4,
  bracketArea: 1e-3,
  masses: [100, 80, 60],
  swingRate: 1,
  swingCap: 2e4,
  wheels: { track: 1.2, stub: 0.15, rimNodes: 24, radius: 0.4, mass: 30, memberArea: 2e-4 },
  drag: { bracket: 0.02, strut: 0.04, carriage: 0.05, wheel: 0.06 },
});
export const PLANE_LOCK_BREAK = 5e5;

/** The reference plane's craft file with the two gear legs added, as `test/legs.test.ts` flies it. */
export function gearPlaneText(planeText: string): string {
  const base = loadCraft(planeText).file;
  const { file } = withGear(base, [planeGear('gA', 'fuselage', 'side-0-2', 1.5), planeGear('gB', 'tail', 'side-2-2', 0.8)]);
  return saveCraft(file);
}

/** Steps a deployed strut gets to swing home before its lock is set again. */
export const DEPLOY_STEPS = 150;

/**
 * The retract and deploy buttons of a craft whose struts are named `...Strut`: the struts start
 * locked, Retract unlocks them and folds them, Deploy swings them out and locks them again
 * `DEPLOY_STEPS` later (a landing must not push a servo back, so a leg that is out is locked, not held).
 * Returns the controls, and the script's lock commands (the first step, and a pending lock when due).
 */
export function legMech(craft: Craft, breakLoad: number): { mech: Mech; script: (batch: CommandBatch, step: number) => void } {
  const struts = craft.joints.filter((j) => j.kind !== 'slider').map((j) => craft.tree[j.child]!.id).filter((id) => id.endsWith('Strut'));
  const lock = (batch: CommandBatch, on: boolean): void => {
    for (const s of struts) lockJoint(batch, craft, s, on, breakLoad);
  };
  let lockAt = -1;
  const mech: Mech = {
    controls: [
      { id: 'retract', label: 'Retract', title: 'Unlock the struts and fold them up (action retract)' },
      { id: 'deploy', label: 'Deploy', title: 'Swing the struts out, then lock them (action deploy); on the ground they cannot lift the craft, so use it in the air' },
    ],
    press(batch, id, step) {
      if (id === 'retract') {
        lockAt = -1;
        lock(batch, false);
        sendAction(batch, craft, 'retract', 1);
      } else if (id === 'deploy') {
        lock(batch, false);
        sendAction(batch, craft, 'deploy', 1);
        lockAt = step + DEPLOY_STEPS;
      }
    },
  };
  const script = (batch: CommandBatch, step: number): void => {
    if (step === 0) lock(batch, true);
    else if (step === lockAt) {
      lock(batch, true);
      lockAt = -1;
    }
  };
  return { mech, script };
}

/** The hopper on four compact legs, dropped on the pad at `speed` m/s (3 by default), with Retract and Deploy. */
export function legsScenario(hopperText: string, speed: number, sleeping: boolean): Scenario {
  const flight = prepareDrop(compactHopperText(hopperText), PAD, speed, undefined, { sleeping });
  const { mech, script } = legMech(flight.loaded.craft, HOPPER_LOCK_BREAK);
  return { kind: 'legs', flight, script, steps: null, mech };
}

// ---- recordings (J7) --------------------------------------------------------------------------

/** One press of a control, before step `step`. */
export interface Press {
  step: number;
  id: string;
}

/**
 * Plays `scenario` on a fresh world for `steps` steps with the given presses, and returns the
 * recording (a press is only joint commands in a step's list, so the replay needs no scene code).
 */
export function recordMech(core: Core, scenario: Scenario, steps: number, presses: readonly Press[]): Recording {
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    const r = rec.setup(scenario.flight.setup);
    if (r.rejected > 0) throw new Error(`${scenario.kind}: the core refused ${r.rejected} setup commands`);
    for (let k = 0; k < steps; k++) {
      const batch = new CommandBatch();
      scenario.script?.(batch, k);
      for (const p of presses) if (p.step === k) scenario.mech?.press(batch, p.id, k);
      rec.step(batch);
    }
    return rec.finish();
  } finally {
    world.free();
  }
}

/** What the committed recordings of these scenes press, and for how long they run. */
export const MECH_RECORDINGS: readonly { file: string; steps: number; presses: readonly Press[] }[] = [
  { file: 'mech-unit.rcrd', steps: 900, presses: [{ step: 240, id: 'drive' }, { step: 480, id: 'left' }, { step: 780, id: 'brake' }] },
  { file: 'mech-arm.rcrd', steps: 900, presses: [{ step: 120, id: 'reach' }, { step: 480, id: 'lock' }, { step: 700, id: 'lower' }] },
  { file: 'mech-legs.rcrd', steps: 700, presses: [{ step: 300, id: 'retract' }, { step: 450, id: 'deploy' }] },
  { file: 'mech-gear.rcrd', steps: 400, presses: [{ step: 60, id: 'retract' }, { step: 200, id: 'deploy' }] },
  { file: 'mech-catch.rcrd', steps: 900, presses: [{ step: 60, id: 'drop' }, { step: 600, id: 'open' }] },
];
