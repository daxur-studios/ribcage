/**
 * Purpose: the catch tower scene (plan 014, phase 14.8): a launch tower pinned to the ground with
 * two hinged catch arms on its head, and a booster dropped between them. The arms are craft-file
 * hinges (a tower, two arms, an `open` and a `close` action), the booster is a tank with two pins,
 * and the only script is the close, sent as the booster falls, and the 14.1 joint lock once the
 * arms are home.
 * Value: one place builds the scene as command bytes so the headless test and the demo recording
 * see the same world; both craft are ordinary craft files.
 *
 * The tower craft goes first in the world (its hinge, lock and servo commands carry the core's own
 * joint numbers 0 and 1), the booster second, as `collision-scenes.ts` appends them.
 */

import { CommandBatch } from './commands.ts';
import { sizeOf, stubCraft } from './collision-page.ts';
import type { Flight } from './flight.ts';
import type { LoadedCraft } from './parts/craft-file.ts';
import type { Mech } from './mech-scenes.ts';
import type { Scenario } from './craft-page.ts';
import { flatTerrain } from './terrain.ts';
import { lockJoint, sendAction } from './parts/actions.ts';
import { loadCraft, saveCraft, type CraftFile } from './parts/craft-file.ts';
import { append, compiled, contactBytes, counts, finish, rockBytes, type Scene, type Span } from './collision-scenes.ts';
import type { Craft } from './parts/assemble.ts';

/** Every number of one catch tower and its booster, in metres, kilograms and newtons. */
export interface CatchSpec {
  name: string;
  /** Rail top above the ground (the hinge axles' middle is `railTop - hingeSpan / 2`). */
  railTop: number;
  /** Half the closed gap between the arms (the hinge line's x). */
  armGap: number;
  /** Open angle of the arms from closed, in 15° steps (the built pose is open). */
  openSteps: number;
  armLength: number;
  armWidth: number;
  hingeSpan: number;
  towerWidth: number;
  towerMass: number;
  armMass: number;
  /** Servo rate (rad/s) and torque cap (N·m) of the swing, and the lock's break torque (N·m). */
  swingRate: number;
  /** The slower rate the arms ease the last of the swing at, rad/s. */
  seatRate: number;
  swingCap: number;
  lockBreak: number;
  /** Section area of the tower's and arms' members and of the pins' (m²), steel. */
  towerArea: number;
  armArea: number;
  pinArea: number;
  boosterRadius: number;
  boosterLength: number;
  boosterMass: number;
  pinMass: number;
  /** Where along the arms (z) the pins land, and how far above the rail the pin tips start. */
  pinZ: number;
  dropHeight: number;
  /** Booster tank wall member area (m²). */
  wallArea: number;
}

export const STOCK: CatchSpec = {
  name: 'stock booster',
  railTop: 35.9,
  armGap: 1.6,
  openSteps: 2,
  armLength: 9.4,
  armWidth: 1.2,
  hingeSpan: 3,
  towerWidth: 3,
  towerMass: 60000,
  armMass: 2500,
  swingRate: 1.33,
  seatRate: 0.55,
  swingCap: 1e6,
  lockBreak: 6e6,
  towerArea: 4e-3,
  armArea: 1e-3,
  pinArea: 4e-4,
  boosterRadius: 1.0,
  boosterLength: 12,
  boosterMass: 1500,
  pinMass: 200,
  pinZ: 5,
  dropHeight: 2.2,
  wallArea: 5e-4,
};

/** The closed angle: the arms swing this far (negative) from their built, open pose. */
export function closeAngle(s: CatchSpec): number {
  return -Math.round(s.openSteps * (Math.PI / 12) * 1e6) / 1e6;
}

/** The tower craft file: the tower, its two arms, the `open` and `close` actions. */
export function towerFile(s: CatchSpec): string {
  const mid = s.railTop - s.hingeSpan / 2;
  const angle = closeAngle(s);
  const hinge = { min: Math.round((angle - 0.1) * 1e6) / 1e6, max: 0.02 };
  const file: CraftFile = {
    root: 'tower',
    place: { x: 0, y: 0, z: 0, yaw: 0 },
    parts: [
      { id: 'tower', type: 'catchtower', params: { height: mid, width: s.towerWidth, armGap: s.armGap, hingeSpan: s.hingeSpan, headHalfWidth: s.armGap + s.armWidth + 0.1, bays: 8, material: 'steel', memberArea: s.towerArea, mass: s.towerMass } },
      { id: 'armL', type: 'catcharm', params: { length: s.armLength, width: s.armWidth, height: s.hingeSpan, trough: 0.2, bays: 3, railRadius: 0.2, material: 'steel', memberArea: s.armArea, mass: s.armMass } },
      { id: 'armR', type: 'catcharm', params: { inverted: 1, length: s.armLength, width: s.armWidth, height: s.hingeSpan, trough: 0.2, bays: 3, railRadius: 0.2, material: 'steel', memberArea: s.armArea, mass: s.armMass } },
    ],
    joins: [
      { child: 'armL', childPort: 'hinge', parent: 'tower', parentPort: 'hingeL', clock: s.openSteps, hinge },
      { child: 'armR', childPort: 'hinge', parent: 'tower', parentPort: 'hingeR', clock: s.openSteps, hinge },
    ],
    actions: [
      { name: 'open', targets: ['armL', 'armR'].map((joint) => ({ joint, mode: 'servo' as const, scale: 0, rate: s.swingRate, cap: s.swingCap })) },
      { name: 'seat', targets: ['armL', 'armR'].map((joint) => ({ joint, mode: 'servo' as const, scale: angle, rate: s.seatRate, cap: s.swingCap })) },
      { name: 'close', targets: ['armL', 'armR'].map((joint) => ({ joint, mode: 'servo' as const, scale: angle, rate: s.swingRate, cap: s.swingCap })) },
    ],
  };
  return saveCraft(file);
}

/** The booster craft file: a tank on its end with a pin on each flat side, high on the wall; `x` shifts it sideways. */
export function boosterFile(s: CatchSpec, x = 0): string {
  const bay = s.boosterLength / 4;
  const chord = 2 * s.boosterRadius * Math.sin(Math.PI / 8);
  const apothem = s.boosterRadius * Math.cos(Math.PI / 8);
  const pin = { mountWidth: chord, mountHeight: bay, offset: s.armGap + s.armWidth / 2 - apothem, tip: 0.3, tipRadius: 0.15, material: 'steel' as const, memberArea: s.pinArea, mass: s.pinMass };
  const file: CraftFile = {
    root: 'tank',
    place: { x, y: 0, z: s.pinZ, yaw: 0 },
    parts: [
      { id: 'tank', type: 'tank', params: { radius: s.boosterRadius, length: s.boosterLength, ringNodes: 8, rings: 5, material: 'aluminium', wallArea: s.wallArea, mass: s.boosterMass - 2 * s.pinMass, turn: 3 } },
      { id: 'pinR', type: 'catchpin', params: pin },
      { id: 'pinL', type: 'catchpin', params: pin },
    ],
    joins: [
      { child: 'pinR', childPort: 'mount', parent: 'tank', parentPort: 'side-3-7', clock: 0 },
      { child: 'pinL', childPort: 'mount', parent: 'tank', parentPort: 'side-3-3', clock: 0 },
    ],
  };
  // Put the pin tips `dropHeight` above where they rest on the rail (the trough floor + the two radii).
  const tipY = s.railTop - 0.2 + 0.2 + 0.15 + s.dropHeight;
  const probe = loadCraft(saveCraft(file)).craft;
  const pinTip = probe.tree.find((t) => t.id === 'pinR')!.nodeOf[4]!;
  file.place = { ...file.place, y: tipY - probe.nodes[pinTip]!.y };
  return saveCraft(file);
}

export interface CatchScene {
  scene: Scene;
  towerText: string;
  boosterText: string;
  tower: Craft;
  booster: Craft;
  /** Core node numbers of the booster's pin tips and of the tower's base ring (which the scene pins). */
  pinTips: number[];
  base: number[];
  /** The step the close is sent and the step the lock is sent. */
  closeAt: number;
  lockAt: number;
}

/**
 * The scene: rock, the tower with its base ring pinned, the booster at `x` sideways of the arms'
 * centre line. The close is sent at step `closeAt`, the joint locks at `lockAt`.
 */
export function catchScene(s: CatchSpec, x = 0, steps = 600, closeAt = 1, lockAt = 41, seatAt = 18): CatchScene {
  const towerText = towerFile(s);
  const boosterText = boosterFile(s, x);
  const tower = loadCraft(towerText).craft;
  const booster = loadCraft(boosterText).craft;
  const records: Uint8Array[] = [rockBytes(), contactBytes(0.5, 2)];
  const n = counts();
  const spans: Span[] = [];
  spans.push(append(records, compiled(towerText), n, 'tower'));
  const base = [0, 1, 2, 3];
  const pins = new CommandBatch();
  for (const b of base) pins.setInvMass(b, 0);
  records.push(pins.bytes.slice());
  spans.push(append(records, compiled(boosterText), n, 'booster'));
  const pinTips = ['pinR', 'pinL'].flatMap((id) => [booster.tree.find((t) => t.id === id)!.nodeOf[4]! + spans[1]!.node0, booster.tree.find((t) => t.id === id)!.nodeOf[5]! + spans[1]!.node0]);
  const script = (step: number): Uint8Array | undefined => {
    const b = new CommandBatch();
    if (step === closeAt) sendAction(b, tower, 'close', 1);
    if (step === seatAt) sendAction(b, tower, 'seat', 1);
    if (step === lockAt) for (const id of ['armL', 'armR']) lockJoint(b, tower, id, true, s.lockBreak);
    return b.bytes.length === 0 ? undefined : b.bytes.slice();
  };
  return { scene: finish(s.name, steps, records, spans, script), towerText, boosterText, tower, booster, pinTips, base, closeAt, lockAt };
}

// ---- the craft page scene ---------------------------------------------------------------------

/** Steps after a close the seat is sent, and after a seat the lock (the scene's own 18 and 41, relative). */
export const SEAT_AFTER = 17;
export const LOCK_AFTER_SEAT = 23;

/**
 * The page's catch tower: the booster hangs pinned above the arms (open) until Drop releases it
 * and sends the scripted close; Open, Close and Seat are the tower's named actions (Seat also
 * locks the arms once they are home). The booster's nodes are pinned in the setup and freed with
 * their own inverse masses, so a press is only core commands in the next step's list.
 */
export function catchScenario(s: CatchSpec = STOCK): Scenario {
  const cs = catchScene(s, 0, 600);
  const { tower } = cs;
  const booster = cs.scene.spans[1]!;
  const arms = ['armL', 'armR'];
  const invMass = (n: number): number => (cs.scene.mass[n]! > 0 ? 1 / cs.scene.mass[n]! : 0);
  const setup = CommandBatch.fromBytes(cs.scene.setup);
  for (let i = 0; i < booster.nodes; i++) setup.setInvMass(booster.node0 + i, 0);
  const size = sizeOf(cs.scene.setup);
  const flight: Flight = {
    loaded: { craft: stubCraft(size.nodes, size.beams) } as unknown as LoadedCraft,
    field: flatTerrain(65, 65, -16, -16, 0.5, 0.8),
    setup,
    thrusterCount: 0,
    segmentOf: null,
  };
  let seatAt = -1;
  let lockAt = -1;
  const lock = (batch: CommandBatch, on: boolean): void => {
    for (const id of arms) lockJoint(batch, tower, id, on, s.lockBreak);
  };
  const seat = (step: number): void => {
    seatAt = step;
    lockAt = step + LOCK_AFTER_SEAT;
  };
  const mech: Mech = {
    controls: [
      { id: 'drop', label: 'Drop', title: 'Let the booster go and close the arms under it (close, seat, lock)' },
      { id: 'open', label: 'Open', title: 'Unlock the arms and swing them open (action open)' },
      { id: 'close', label: 'Close', title: 'Swing the arms shut (action close), then seat and lock them' },
      { id: 'seat', label: 'Seat', title: 'Ease the arms home (action seat), then lock them' },
    ],
    press(batch, id, step) {
      if (id === 'drop') {
        for (let i = 0; i < booster.nodes; i++) batch.setInvMass(booster.node0 + i, invMass(booster.node0 + i));
        sendAction(batch, tower, 'close', 1);
        seat(step + SEAT_AFTER);
      } else if (id === 'open') {
        seatAt = lockAt = -1;
        lock(batch, false);
        sendAction(batch, tower, 'open', 1);
      } else if (id === 'close') {
        sendAction(batch, tower, 'close', 1);
        seat(step + SEAT_AFTER);
      } else if (id === 'seat') {
        sendAction(batch, tower, 'seat', 1);
        seatAt = -1;
        lockAt = step + LOCK_AFTER_SEAT;
      }
    },
  };
  const script = (batch: CommandBatch, step: number): void => {
    if (step === seatAt) {
      sendAction(batch, tower, 'seat', 1);
      seatAt = -1;
    }
    if (step === lockAt) {
      lock(batch, true);
      lockAt = -1;
    }
  };
  return { kind: 'catch', flight, script, steps: null, mech };
}
