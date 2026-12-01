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

import { CommandBatch, COMMAND_BYTES } from './commands.ts';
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
  /** Section area of the tower's bracing and of the arms' webs (m²), steel. */
  towerBrace: number;
  armArea: number;
  armWeb: number;
  pinArea: number;
  boosterRadius: number;
  boosterLength: number;
  /** Rings of the booster tank (the pins sit on its top band, a ring spacing high). */
  rings: number;
  boosterMass: number;
  pinMass: number;
  /** Where along the arms (z) the pins land, and how far above the rail the pin tips start. */
  pinZ: number;
  /** Moves the pin tips outward so they sit over the middle of the closed trough. */
  pinShift: number;
  dropHeight: number;
  /** Booster tank wall member area (m²). */
  wallArea: number;
  /** The scripted steps: the close is sent, the arms ease home (seat), the joints lock, the booster is let go. */
  closeAt: number;
  seatAt: number;
  lockAt: number;
  releaseAt: number;
}

export const STOCK: CatchSpec = {
  name: 'stock booster',
  railTop: 35.9,
  armGap: 1.6,
  openSteps: 2,
  armLength: 9.4,
  armWidth: 3,
  hingeSpan: 3,
  towerWidth: 5,
  towerMass: 400000,
  armMass: 7000,
  swingRate: 0.3,
  seatRate: 0.2,
  swingCap: 5e6,
  lockBreak: 6e6,
  towerArea: 0.06,
  towerBrace: 0.015,
  armArea: 0.004,
  armWeb: 0.0015,
  pinArea: 4e-4,
  boosterRadius: 1.0,
  boosterLength: 12,
  rings: 5,
  boosterMass: 1500,
  pinMass: 200,
  pinZ: 5,
  pinShift: 0,
  dropHeight: 1,
  wallArea: 5e-4,
  closeAt: 1,
  seatAt: 80,
  lockAt: 180,
  releaseAt: 190,
};

/**
 * The full-scale booster: a 6 m wide, 36 m, 200 t tank (aluminium shell, 0.02 m² wall members)
 * caught by steel arms 14 m long on a 40 m tower. Members are sized for the static catch load with
 * margin; what the drop does beyond that is the result the test matrix records.
 */
export const FULL: CatchSpec = {
  ...STOCK,
  name: 'full-scale booster',
  railTop: 40,
  armGap: 3.9,
  armWidth: 3,
  armLength: 14,
  hingeSpan: 4,
  towerWidth: 8,
  towerMass: 500000,
  armMass: 45000,
  swingRate: 0.15,
  seatRate: 0.04,
  swingCap: 2e7,
  lockBreak: 1e8,
  towerArea: 0.05,
  towerBrace: 0.012,
  armArea: 0.02,
  armWeb: 0.012,
  pinArea: 0.01,
  boosterRadius: 3,
  boosterLength: 27,
  rings: 10,
  boosterMass: 200000,
  pinMass: 10000,
  pinZ: 7,
  pinShift: 0.33,
  dropHeight: 1.5,
  wallArea: 0.02,
  seatAt: 170,
  lockAt: 400,
  releaseAt: 410,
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
      { id: 'tower', type: 'catchtower', params: { height: mid, width: s.towerWidth, armGap: s.armGap, hingeSpan: s.hingeSpan, headHalfWidth: s.armGap + s.armWidth + 0.1, bays: 8, material: 'steel', memberArea: s.towerArea, braceArea: s.towerBrace, mass: s.towerMass } },
      { id: 'armL', type: 'catcharm', params: { length: s.armLength, width: s.armWidth, height: s.hingeSpan, trough: 0.2, bays: 3, railRadius: 0.2, material: 'steel', memberArea: s.armArea, webArea: s.armWeb, mass: s.armMass } },
      { id: 'armR', type: 'catcharm', params: { inverted: 1, length: s.armLength, width: s.armWidth, height: s.hingeSpan, trough: 0.2, bays: 3, railRadius: 0.2, material: 'steel', memberArea: s.armArea, webArea: s.armWeb, mass: s.armMass } },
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
  const bay = s.boosterLength / (s.rings - 1);
  const chord = 2 * s.boosterRadius * Math.sin(Math.PI / 8);
  const apothem = s.boosterRadius * Math.cos(Math.PI / 8);
  const pin = { mountWidth: chord, mountHeight: bay, offset: s.armGap + s.armWidth / 2 - apothem + s.pinShift, tip: 0.3, tipRadius: 0.15, material: 'steel' as const, memberArea: s.pinArea, mass: s.pinMass };
  const file: CraftFile = {
    root: 'tank',
    place: { x, y: 0, z: s.pinZ, yaw: 0 },
    parts: [
      { id: 'tank', type: 'tank', params: { radius: s.boosterRadius, length: s.boosterLength, ringNodes: 8, rings: s.rings, material: 'aluminium', wallArea: s.wallArea, mass: s.boosterMass - 2 * s.pinMass, turn: 3 } },
      { id: 'pinR', type: 'catchpin', params: pin },
      { id: 'pinL', type: 'catchpin', params: pin },
    ],
    joins: [
      { child: 'pinR', childPort: 'mount', parent: 'tank', parentPort: `side-${s.rings - 2}-7`, clock: 0 },
      { child: 'pinL', childPort: 'mount', parent: 'tank', parentPort: `side-${s.rings - 2}-3`, clock: 0 },
    ],
  };
  // Put the pin tips `dropHeight` above where they rest on the rail (the trough floor + the two radii).
  const tipY = s.railTop - 0.2 + 0.2 + 0.15 + s.dropHeight;
  const probe = loadCraft(saveCraft(file)).craft;
  const pinTip = probe.tree.find((t) => t.id === 'pinR')!.nodeOf[4]!;
  file.place = { ...file.place, y: tipY - probe.nodes[pinTip]!.y };
  return saveCraft(file);
}

/** A test shove: `force` (N, in total) spread over the tower column and head (not the arms) above `above` m, for `steps` steps from `at`. */
export interface Hit {
  at: number;
  steps: number;
  force: [number, number, number];
  above: number;
}

/** The span's nodes whose set-up height is above `y`. */
function nodesAbove(setup: Uint8Array, span: Span, y: number): number[] {
  const out: number[] = [];
  let node = 0;
  for (let o = 0; o < setup.byteLength; o += COMMAND_BYTES) {
    const v = new DataView(setup.buffer, setup.byteOffset + o, COMMAND_BYTES);
    if (v.getUint32(0, true) !== 1) continue;
    if (node >= span.node0 && node < span.node0 + span.nodes && v.getFloat64(16 + 8, true) > y) out.push(node);
    node++;
  }
  return out;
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
export function catchScene(s: CatchSpec, x = 0, steps = 600, over: Partial<Pick<CatchSpec, 'closeAt' | 'seatAt' | 'lockAt' | 'releaseAt'>> & { hit?: Hit } = {}): CatchScene {
  const { closeAt, seatAt, lockAt, releaseAt } = { ...s, ...over };
  const hit = over.hit;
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
  // With a `releaseAt`, the booster hangs pinned (infinite mass) until that step, then falls.
  const hold = new CommandBatch();
  if (releaseAt > 0) for (let i = 0; i < spans[1]!.nodes; i++) hold.setInvMass(spans[1]!.node0 + i, 0);
  if (releaseAt > 0) records.push(hold.bytes.slice());
  let built: Scene | undefined;
  const armNodes = new Set(tower.tree.filter((e) => e.id === 'armL' || e.id === 'armR').flatMap((e) => Array.from(e.nodeOf)));
  const pinTips = ['pinR', 'pinL'].flatMap((id) => [booster.tree.find((t) => t.id === id)!.nodeOf[4]! + spans[1]!.node0, booster.tree.find((t) => t.id === id)!.nodeOf[5]! + spans[1]!.node0]);
  const script = (step: number): Uint8Array | undefined => {
    const b = new CommandBatch();
    if (releaseAt > 0 && step === releaseAt) for (let i = 0; i < spans[1]!.nodes; i++) { const m = built!.mass[spans[1]!.node0 + i]!; b.setInvMass(spans[1]!.node0 + i, m > 0 ? 1 / m : 0); }
    if (hit && step >= hit.at && step < hit.at + hit.steps) {
      const head = nodesAbove(built!.setup, spans[0]!, hit.above).filter((n) => !armNodes.has(n - spans[0]!.node0));
      for (const n of head) b.addForce(n, hit.force[0] / head.length, hit.force[1] / head.length, hit.force[2] / head.length);
    }
    if (step === closeAt) sendAction(b, tower, 'close', 1);
    if (step === seatAt) sendAction(b, tower, 'seat', 1);
    if (step === lockAt) for (const id of ['armL', 'armR']) lockJoint(b, tower, id, true, s.lockBreak);
    return b.bytes.length === 0 ? undefined : b.bytes.slice();
  };
  built = finish(s.name, steps, records, spans, script);
  return { scene: built, towerText, boosterText, tower, booster, pinTips, base, closeAt, lockAt };
}

// ---- the craft page scene ---------------------------------------------------------------------

/** Steps after a close the seat is sent, and after a seat the lock (the scene's own 18 and 41, relative). */
export const SEAT_AFTER = STOCK.seatAt - STOCK.closeAt;
export const LOCK_AFTER_SEAT = STOCK.lockAt - STOCK.seatAt;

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
  let releaseAt = -1;
  const free = (batch: CommandBatch): void => {
    for (let i = 0; i < booster.nodes; i++) batch.setInvMass(booster.node0 + i, invMass(booster.node0 + i));
  };
  const lock = (batch: CommandBatch, on: boolean): void => {
    for (const id of arms) lockJoint(batch, tower, id, on, s.lockBreak);
  };
  const seat = (step: number): void => {
    seatAt = step;
    lockAt = step + LOCK_AFTER_SEAT;
  };
  const mech: Mech = {
    controls: [
      { id: 'drop', label: 'Drop', title: 'Close the arms, ease them home and lock them, then let the booster go' },
      { id: 'open', label: 'Open', title: 'Unlock the arms and swing them open (action open)' },
      { id: 'close', label: 'Close', title: 'Swing the arms shut (action close), then seat and lock them' },
      { id: 'seat', label: 'Seat', title: 'Ease the arms home (action seat), then lock them' },
    ],
    press(batch, id, step) {
      if (id === 'drop') {
        sendAction(batch, tower, 'close', 1);
        seat(step + SEAT_AFTER);
        releaseAt = lockAt + (s.releaseAt - s.lockAt);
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
    if (step === releaseAt) {
      free(batch);
      releaseAt = -1;
    }
  };
  return { kind: 'catch', flight, script, steps: null, mech };
}
