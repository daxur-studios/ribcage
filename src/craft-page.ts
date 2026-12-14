/**
 * Purpose: the parts of the craft page that are plain numbers and need no browser: the throttle
 * keys, the follow camera, the slow-motion rule, the scenarios (fly, hop, drop, one part on the pad)
 * and the readouts.
 * Value: they are tested in Node, so the page itself only wires them to a canvas and a keyboard,
 * and a flight flown with keys is recorded as the same command lists a script makes.
 *
 * Nothing here touches the core's step or its state: the page asks for a throttle, and the only
 * thing that reaches the world is a `setThrottle` command in a recorded list.
 */

import { warpScenario } from './warp-scene.ts';
import { isStabilityKind, stabilityScenario, type StabilityKind } from './stability-scene.ts';
import { isSurfaceKind, surfaceScenario, type SurfaceKind } from './surface-scene.ts';
import { CommandBatch } from './commands.ts';
import { prepareFlight, type Flight } from './flight.ts';
import { centreOf, clearance, hopCommands, lostLegs, PAD, prepareDrop, prepareHop, tiltDegrees, type Spot } from './landing.ts';
import type { Craft } from './parts/assemble.ts';
import type { LoadedCraft } from './parts/craft-file.ts';
import { saveCraft, type CraftPartSpec } from './parts/craft-file.ts';
import { compileRover, driveRover, rover, type RoverParams } from './parts/rover.ts';
import { CircuitPilot, preparePlaneFlight, type PlaneFlight } from './plane-flight.ts';
import { LoadPilot, pullSchedule, trimAt } from './plane-load.ts';
import { LoadMeter, PlaneKeyboard } from './plane-page.ts';
import { loadCraft } from './parts/craft-file.ts';
import type { WorldReads } from './world-view.ts';
import { prepareTallRocket, tallRocketCommands } from './tall-rocket.ts';
import { compileTerrain, flatTerrain, landingField, type Terrain } from './terrain.ts';
import { compileCraft } from './parts/assemble.ts';
import {
  placeGround,
  ROVER_CAP as MUD_ROVER_CAP,
  ROVER_DRIVE_STEPS,
  ROVER_PARAMS as MUD_ROVER_PARAMS,
  ROVER_ROTOR,
  ROVER_SETTLE_STEPS,
  roverField,
  type Ground,
} from './ground-scenes.ts';
import { MUD } from './surface.ts';
import { addSea, keelBeam, RECORDED_BREACH_TANK, SEA, seaWater } from './water-scenes.ts';
import type { Water } from './water.ts';
import { catchScenario } from './catch-scenes.ts';
import { armScenario, gearPlaneText, legMech, legsScenario, PLANE_LOCK_BREAK, unitRoverScenario, type Mech } from './mech-scenes.ts';
import { isScalePageKind, scalePageScenario, type PageScaleKind, type Teleport } from './scale-page.ts';
import { SELF_KINDS, selfLegScenario, selfWingScenario, type SelfKind } from './self-scenes.ts';
import { collisionScenario, type CollideExtras, type CollideKind } from './collision-page.ts';
import { flightScenario, isFlightKind, type FlightKind, type GearProbe, type Recorded, type Strip } from './flight-page.ts';
import { isRocketKind, rocketScenario, type FuelGauges, type RocketKind } from './rocket-page.ts';
import { controlScenario, isControlKind, type ControlKind } from './control-page.ts';
import type { Core } from './core.ts';

type V = [number, number, number];

// ---- throttle keys -------------------------------------------------------------------------

/** How far one press of the throttle keys moves the throttle. */
export const THROTTLE_STEP = 0.1;

/** The throttle, to the nearest tenth, kept in 0 to 1. */
function tenths(x: number): number {
  return Math.max(0, Math.min(1, Math.round(x * 10) / 10));
}

/**
 * The throttle a key asks for, given the one now set, or `null` for a key that is not a throttle key.
 * Up (or w) and down (or s) move it by a tenth; z is full and x is cut.
 */
export function throttleKey(current: number, key: string): number | null {
  switch (key) {
    case 'ArrowUp':
    case 'w':
      return tenths(current + THROTTLE_STEP);
    case 'ArrowDown':
    case 's':
      return tenths(current - THROTTLE_STEP);
    case 'z':
      return 1;
    case 'x':
      return 0;
    default:
      return null;
  }
}

/**
 * Appends the command that makes the throttle `wanted`, if it is not what was last sent; returns
 * what was sent last. A step with no change adds no record, so a held throttle costs no bytes.
 */
export function throttleCommands(batch: CommandBatch, thrusterCount: number, wanted: number, lastSent: number): number {
  if (wanted === lastSent) return lastSent;
  for (let t = 0; t < thrusterCount; t++) batch.setThrottle(t, wanted);
  return wanted;
}

// ---- follow camera -------------------------------------------------------------------------

/**
 * One frame of a camera that follows the craft: the look-at point moves toward `centre` so that
 * half the gap is closed every `halfLife` seconds, whatever the frame time. The page moves the
 * camera by the same amount, so what the player has orbited to stays as it was.
 */
export function followStep(target: V, centre: V, dt: number, halfLife: number): V {
  const k = halfLife <= 0 ? 1 : 1 - Math.pow(2, -dt / halfLife);
  return [target[0] + (centre[0] - target[0]) * k, target[1] + (centre[1] - target[1]) * k, target[2] + (centre[2] - target[2]) * k];
}

// ---- slow motion at touchdown --------------------------------------------------------------

/** Slow motion starts this high above the ground when falling faster than `SLOW_FALL_SPEED`. */
export const SLOW_BELOW = 4;
export const SLOW_FALL_SPEED = 2;
/** It stays on this many steps after the first touch, long enough to watch a leg fold and go. */
export const SLOW_HOLD_STEPS = 40;
/** The wall-clock pace while it is on. */
export const SLOW_FACTOR = 0.1;
/** The craft counts as touching when its lowest point is closer than this to the ground, metres. */
export const TOUCH_CLEARANCE = 0.05;

/**
 * The pace multiplier for the next frame: `SLOW_FACTOR` on the way down near the ground and for a
 * short while after the first touch, 1 otherwise. It changes how fast the page asks for steps, never
 * what a step does, so a run is the same at any pace. `sinceTouch` is the steps since the first
 * touch, or -1 for none yet; `descent` is the downward speed, metres per second, positive falling.
 */
export function slowFactor(altitude: number, descent: number, sinceTouch: number): number {
  if (sinceTouch >= 0) return sinceTouch < SLOW_HOLD_STEPS ? SLOW_FACTOR : 1;
  return altitude < SLOW_BELOW && descent > SLOW_FALL_SPEED ? SLOW_FACTOR : 1;
}

// ---- readouts ------------------------------------------------------------------------------

/** What the page prints about the craft. `null` where the craft has no such thing. */
export interface Readout {
  /** Height of the lowest point above the ground under it, metres. */
  altitude: number;
  /** Mean node speed, metres per second. */
  speed: number;
  /** Mean node vertical speed, metres per second, positive up. */
  climb: number;
  /** Degrees between the craft's axis and straight up, or `null` without an engine and a pod. */
  tilt: number | null;
  /** Legs lost, of the legs there are, or `null` for a craft without the hopper's four legs. */
  lostLegs: number | null;
  legCount: number;
}

/** True when the craft has the parts the leg and tilt readouts read: a pod, four legs and an engine. */
export function isHopperShaped(craft: LoadedCraft['craft']): boolean {
  const ids = new Set(craft.tree.map((t) => t.id));
  return craft.thrusters.length > 0 && ids.has('pod') && [0, 1, 2, 3].every((i) => ids.has(`leg${i}`));
}

/** The readout from positions now and one step ago (`dt` seconds apart). */
export function readout(craft: LoadedCraft['craft'], field: Terrain, now: ArrayLike<number>, before: ArrayLike<number>, dt: number, broken: ReadonlySet<number>): Readout {
  const n = craft.nodes.length;
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let i = 0; i < n; i++) {
    mx += (now[3 * i]! - before[3 * i]!) / n;
    my += (now[3 * i + 1]! - before[3 * i + 1]!) / n;
    mz += (now[3 * i + 2]! - before[3 * i + 2]!) / n;
  }
  const shaped = isHopperShaped(craft);
  const lost = shaped ? lostLegs(craft, broken).filter(Boolean).length : null;
  return {
    altitude: clearance(craft, now, field),
    speed: Math.hypot(mx, my, mz) / dt,
    climb: my / dt,
    tilt: shaped ? tiltDegrees(craft, now) : null,
    lostLegs: lost,
    legCount: shaped ? 4 : 0,
  };
}

/**
 * The centre of the craft's nodes, which the follow camera tracks. With `only` (the root vessel's
 * nodes after a split, plan 005 phase 5.12) it is the centre of just those, so a leg that broke off
 * does not drag the camera.
 */
export function craftCentre(craft: LoadedCraft['craft'], positions: ArrayLike<number>, only: readonly number[] | null = null): V {
  return centreOf(
    positions,
    only ?? craft.nodes.map((_, i) => i),
  );
}

// ---- scenarios -----------------------------------------------------------------------------

/** The mechanism scenes (plan 014, 14.7; `src/mech-scenes.ts`). */
export type MechKind = 'unit' | 'arm' | 'legs' | 'gear' | 'catch';
export const MECH_KINDS: readonly MechKind[] = ['unit', 'arm', 'legs', 'gear', 'catch'];

export type ScenarioKind = FlightKind | RocketKind | SelfKind | 'fly' | 'hop' | 'drop' | 'part' | 'rocket' | 'rover' | 'plane' | 'circuit' | 'pull' | 'mud' | 'raft' | MechKind | CollideKind | PageScaleKind | 'warp' | StabilityKind | SurfaceKind | ControlKind;

/**
 * What the page starts: a flight, and the commands a script adds on each step (none for hand flying).
 * `flight.loaded` is a craft file's load for most kinds; the rover has no craft file, so only its
 * `craft` is real (the page reads nothing else of it).
 */
export interface Scenario {
  kind: ScenarioKind;
  flight: Flight;
  /** Appends the scripted commands of a step, or `null` when the player or nothing drives it. */
  script: ((batch: CommandBatch, step: number) => void) | null;
  /** Steps the scenario runs for before holding, or `null` for no end. */
  steps: number | null;
  /** Hands the scenario the world it will run in (the plane's pilots look at it); the page calls it once the world is made. */
  bind?: (world: WorldReads) => void;
  /** The plane kinds: the flight, the keyboard (hand flying only) and the load meter the status line reads. */
  plane?: { flight: PlaneFlight; keyboard: PlaneKeyboard | null; meter: LoadMeter };
  /** The ground has a deformable grid and this surface material: the page draws the grid, shaded by the material. */
  ground?: Ground;
  /** The scene has water: the page draws this surface (the TypeScript mirror of the core's sea). */
  sea?: Water;
  /** Holes the raft's tank: appends the command that breaks a keel beam (the page's breach button, and `breachAt`). */
  breach?: (batch: CommandBatch) => void;
  /** Named-action buttons of the mechanism scenes (plan 014, 14.7): a press adds joint commands to the next step. */
  mech?: Mech;
  /** The collision scenes (plan 008, 8.12): raw scene bytes for each step, and the tank drop. */
  collide?: CollideExtras;
  /** Raw command bytes of a step, appended after the rest (the scale and far scenes, plan 015, 15.10). */
  raw?: (step: number) => Uint8Array | undefined;
  /** The scene has teleport buttons: the page follows each jump with its camera and drawn ground. */
  teleport?: Teleport;
  /** The self-collision scenes (plan 016, 16.7): the page shows the self pair counts; the flag says whether self-collision is on. */
  self?: boolean;
  /** What the scene holds, for the status line. */
  counts?: string;
  /** The camera's offset from the craft at the start (from `look` when the scene gives one). */
  view?: [number, number, number];
  /** A fixed point the camera looks at, held in place of following the craft (the Surface loads scene, plan 030, 30.7). */
  look?: [number, number, number];
  /** The scene turns the nodes layer on: its small loose nodes (the Surface loads debris) are the point. */
  nodes?: true;
  /** A surface load to mark at a step: its centre, nozzle height and plume radius on the ground, metres; `null` while off. */
  plume?: (step: number) => { x: number; z: number; h: number; r: number } | null;
  /** The Flight scenes (plan 017, 17.5): a committed recording the page replays to its hash. */
  recorded?: Recorded;
  /** The chase camera: the point it keeps in view with the plane (the runway's middle), and the nose and tail nodes that say which way the plane heads. */
  chase?: { anchor: [number, number, number]; nose: number; tail: number };
  /** The craft's gear struts, so the status line can say whether the gear is down or up. */
  gear?: GearProbe;
  /** A runway strip to draw on the ground. */
  strip?: Strip;
  /** Key shortcuts of a scene's buttons: the key's name to the id of the mech control it presses now. */
  keys?: Record<string, () => string>;
  /** The Rockets scenes (plan 021, 21.7): a fuel gauge per tank, read off the world's tanks. */
  fuel?: FuelGauges;
  /** A node whose vessel the follow camera keeps after a split (default: the lowest-numbered live node's). */
  follow?: number;
  /** Nodes the camera frames for the whole run (the surfaces stand's wing box, so a torn flap can fly off screen). */
  subject?: number[];
  /** The Warp scene (plan 025, 25.6): the hopper on the page's rails; the status line shows its line. */
  warp?: { line(): string };
  /** Text the status line appends each frame (the Stability scenes, plan 025, 25.6). */
  line?: () => string;
  /** The page gathers the last step's erosion table each step for the script (the Surface loads scene, plan 030, 30.7). */
  erosion?: true;
  /** False for scenes that are not landings (the Rockets group settles on its pad): no slow motion near the ground. */
  slowMo?: false;
}

export interface ScenarioOptions {
  spot?: Spot;
  /** Touchdown speed for a drop, metres per second. */
  speed?: number;
  /** The part type for the gallery. */
  part?: string;
  /** Sleeping on (the default) or off at the start, for the craft kinds that have segments. */
  sleeping?: boolean;
  /** The tall rocket's craft file text (for `rocket`). */
  rocketText?: string;
  /** The reference plane's craft file text (for `plane`, `circuit` and `pull`). */
  planeText?: string;
  /** The raft's craft file text, already raised to the sea's surface (`atSurface`), for `raft`. */
  raftText?: string;
  /** The raft: breach the recorded tank at this step, as the recorded script does. */
  breachAt?: number;
  /** The ground of `mud` (default mud). */
  ground?: Ground;
  /** The hopper's craft file text, for `collide`. */
  hopperText?: string;
  /** Self-collision on (default) or off, for the `selfleg` and `selfwing` scenes. */
  selfOn?: boolean;
  /** A core to prepare on: the control scenes build their parts with a probe world (plan 023, 23.9). */
  core?: Core;
}

/** The test rover of phase 5.6: a truss on four rotor-driven wheels, set down on the landing field's pad. */
export const ROVER_PARAMS: RoverParams = {
  length: 2,
  width: 1.2,
  height: 0.5,
  x: -6,
  z: 0,
  axleHeight: 0.452,
  chassisMass: 340,
  stub: 0.3,
  wheel: { rimNodes: 24, radius: 0.4, material: 'steel', memberArea: 2e-4, mass: 30, nodeRadius: 0.05 },
};
/** The rover's scripted drive: settle 3 s, roll 5 s at this wheel speed (rad/s) and torque cap (N·m), then stop. */
export const ROVER_DRIVE_FROM = 180;
export const ROVER_DRIVE_TO = 480;
export const ROVER_SPEED = 2;
export const ROVER_CAP = 150;

/** The rover as a scenario: its commands (terrain, parts, joints) and the drive script. */
function roverScenario(sleeping: boolean): Scenario {
  const r = rover(ROVER_PARAMS);
  const setup = new CommandBatch();
  const field = landingField();
  compileTerrain(setup, field);
  compileRover(setup, r, { rigid: true });
  if (sleeping) setup.setSleeping(true);
  // The page reads the nodes, panels and the hopper-shaped readouts off `craft`; the rover has no tree or thrusters.
  const craft = { ...r.craft, beams: r.craft.beams, tree: [], thrusters: [] } as unknown as Craft;
  const flight: Flight = { loaded: { craft } as unknown as LoadedCraft, field, setup, thrusterCount: 0, segmentOf: [] };
  return {
    kind: 'rover',
    flight,
    script: (batch, step) => {
      if (step === ROVER_DRIVE_FROM) driveRover(batch, r, ROVER_SPEED, ROVER_CAP);
      if (step === ROVER_DRIVE_TO) driveRover(batch, r, 0, ROVER_CAP);
    },
    steps: null,
  };
}

/** The rover on a soft ground (plan 007, phase 7.10): the 7.3 scene, `runRover`'s setup and drive, step for step. */
function mudScenario(ground: Ground): Scenario {
  const r = rover(MUD_ROVER_PARAMS);
  const field = roverField();
  const setup = new CommandBatch();
  placeGround(setup, field, ground);
  compileRover(setup, r);
  const craft = { ...r.craft, beams: r.craft.beams, tree: [], thrusters: [] } as unknown as Craft;
  const flight: Flight = { loaded: { craft } as unknown as LoadedCraft, field, setup, thrusterCount: 0, segmentOf: [] };
  return {
    kind: 'mud',
    flight,
    script: (batch, step) => {
      if (step === ROVER_SETTLE_STEPS) driveRover(batch, r, ROVER_ROTOR, MUD_ROVER_CAP);
      if (step === ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS) driveRover(batch, r, 0, MUD_ROVER_CAP);
    },
    steps: null,
    ground,
  };
}

/** The raft in the reference sea (plan 007, phase 7.10): `recordRaft`'s setup, with the breach on a button or at `breachAt`. */
function raftScenario(liftedText: string, breachAt: number | undefined): Scenario {
  const loaded = loadCraft(liftedText);
  const setup = new CommandBatch();
  const segmentOf = compileCraft(setup, loaded.craft, { segments: true, rigid: true, aero: true, hull: true });
  setup.setSleeping(true);
  addSea(setup, SEA);
  const beam = keelBeam(loaded.craft, RECORDED_BREACH_TANK);
  const breach = (batch: CommandBatch): void => {
    batch.breakBeam(beam);
  };
  // No terrain in the core: the field is a small flat patch at the water level that only the readouts look at.
  const field = flatTerrain(2, 2, -1, -1, 2);
  const flight: Flight = { loaded, field, setup, thrusterCount: 0, segmentOf };
  return {
    kind: 'raft',
    flight,
    script: (batch, step) => {
      if (step === breachAt) breach(batch);
    },
    steps: null,
    sea: seaWater(SEA),
    breach,
  };
}

/** Steps of the scripted circuit (the pilot is done at step 6000) and of the hard pull (it breaks at 226, splits by 325). */
export const CIRCUIT_STEPS = 5999;
export const PULL_STEPS = 600;

/**
 * The plane kinds (plan 006, phase 6.12). The air start is a free flight with no terrain in the core
 * (the committed hashes depend on that), so the landing field is only the page's backdrop. The
 * script appends what the keyboard or the pilot asks for before each step; the page's step is 0-based
 * and the plane's helpers are 1-based "before the step", hence `step + 1`.
 */
function planeScenario(kind: 'plane' | 'circuit' | 'pull', text: string, sleeping: boolean): Scenario {
  const hard = kind === 'pull';
  const pf = preparePlaneFlight(text, hard ? { speed: 180, trim: trimAt(loadCraft(text).craft, 180), sleeping } : { sleeping });
  const flight: Flight = { loaded: pf.loaded, field: landingField(), setup: pf.setup, thrusterCount: pf.thrusterCount, segmentOf: pf.segmentOf };
  const meter = new LoadMeter(pf);
  let world: WorldReads | null = null;
  const bind = (w: WorldReads): void => {
    world = w;
  };
  if (kind === 'plane') {
    const keyboard = new PlaneKeyboard(pf);
    return {
      kind,
      flight,
      script: (batch, step) => {
        if (world) meter.look(world, step + 1);
        keyboard.commands(batch, step + 1);
      },
      steps: null,
      bind,
      plane: { flight: pf, keyboard, meter },
    };
  }
  if (kind === 'circuit') {
    const pilot = new CircuitPilot(pf);
    return {
      kind,
      flight,
      script: (batch, step) => {
        if (!world) return;
        meter.look(world, step + 1);
        pilot.commands(batch, world, step + 1);
      },
      steps: CIRCUIT_STEPS,
      bind,
      plane: { flight: pf, keyboard: null, meter },
    };
  }
  const pilot = new LoadPilot(pf, pullSchedule(120, 6, 10));
  return {
    kind,
    flight,
    script: (batch, step) => {
      if (!world) return;
      meter.look(world, step + 1);
      pilot.commands(batch, world, step + 1);
    },
    steps: PULL_STEPS,
    bind,
    plane: { flight: pf, keyboard: null, meter },
  };
}

/** The default part of each type, for the gallery: the parameters the hopper uses. */
export const GALLERY_PARTS: readonly CraftPartSpec[] = [
  { id: 'tank', type: 'tank', params: { radius: 1, length: 2.5, ringNodes: 8, rings: 5, material: 'aluminium', wallArea: 5e-4, mass: 2000 } },
  { id: 'truss', type: 'truss', params: { section: 'square', length: 4, width: 1, bays: 4, material: 'aluminium', memberArea: 3e-4, mass: 300 } },
  { id: 'engine', type: 'engine', params: { ringNodes: 8, topRadius: 1, nozzleRadius: 0.5, height: 1, material: 'steel', memberArea: 4e-4, mass: 800, maxThrust: 80e3 } },
  { id: 'pod', type: 'pod', params: { ringNodes: 8, bottomRadius: 1, topRadius: 0.6, height: 1.2, material: 'aluminium', memberArea: 4e-4, mass: 1200 } },
  { id: 'wing', type: 'wing', params: { span: 4, chord: 1.2, taper: 0.6, thickness: 0.12, bays: 4, material: 'aluminium', mass: 150 } },
  {
    id: 'leg',
    type: 'leg',
    params: {
      length: 3,
      footOffset: 1.5,
      footSize: 0.35,
      mountWidth: 0.7653668647301797,
      mountHeight: 0.625,
      bodyWidth: 0.9,
      material: 'aluminium',
      memberArea: 2e-4,
      mass: 150,
      sprungStiffness: 3e5,
      sprungStroke: 0.3,
      crushForce: 75e3,
      crushStroke: 0.15,
    },
  },
];

/** The craft file of one default part on its own, as the loader reads it. Throws for a type that is not in the gallery. */
export function galleryCraft(type: string): string {
  const spec = GALLERY_PARTS.find((p) => p.type === type);
  if (!spec) throw new Error(`there is no gallery part "${type}" (one of ${GALLERY_PARTS.map((p) => p.type).join(', ')})`);
  return saveCraft({ root: spec.id, place: { x: 0, y: 0, z: 0, yaw: 0 }, parts: [spec], joins: [] });
}

/** Builds a scenario from a craft file's text. Throws what the craft loader throws. */
export function scenarioFor(kind: ScenarioKind, craftText: string, opts: ScenarioOptions = {}): Scenario {
  const sleeping = opts.sleeping ?? true;
  if (isScalePageKind(kind)) return scalePageScenario(kind, opts.hopperText ?? craftText);
  if (kind === 'warp') return warpScenario(opts.hopperText ?? craftText);
  if (isStabilityKind(kind)) return stabilityScenario(kind);
  if (isSurfaceKind(kind)) return surfaceScenario();
  if (isFlightKind(kind)) return flightScenario(kind, opts.planeText ?? craftText);
  if (isRocketKind(kind)) return rocketScenario(kind, opts.rocketText ?? craftText);
  if (isControlKind(kind)) {
    if (!opts.core) throw new Error(`the ${kind} scene needs a core to build its control parts`);
    return controlScenario(kind, opts.core, { hopperText: opts.hopperText ?? craftText, planeText: opts.planeText, rocketText: opts.rocketText });
  }
  switch (kind) {
    case 'fly':
      return { kind, flight: prepareFlight(craftText, undefined, { sleeping }), script: null, steps: null };
    case 'rocket': {
      const rocket = prepareTallRocket(opts.rocketText ?? craftText, { sleeping });
      return { kind, flight: rocket.flight, script: (batch, step) => tallRocketCommands(batch, rocket, step), steps: null };
    }
    case 'rover':
      return roverScenario(sleeping);
    case 'mud':
      return mudScenario(opts.ground ?? { name: 'mud', material: MUD });
    case 'raft':
      return raftScenario(opts.raftText ?? craftText, opts.breachAt);
    case 'plane':
    case 'circuit':
    case 'pull':
      return planeScenario(kind, opts.planeText ?? craftText, sleeping);
    case 'selfleg':
      return selfLegScenario(opts.hopperText ?? craftText, opts.selfOn ?? true);
    case 'selfwing':
      return selfWingScenario(opts.planeText ?? craftText, opts.selfOn ?? true);
    case 'unit':
      return unitRoverScenario(opts.ground?.name);
    case 'arm':
      return armScenario();
    case 'catch':
      return catchScenario();
    case 'legs':
      return legsScenario(opts.hopperText ?? craftText, opts.speed ?? 3, sleeping);
    case 'gear': {
      const s = planeScenario('plane', gearPlaneText(opts.planeText ?? craftText), sleeping);
      const { mech, script } = legMech(s.flight.loaded.craft, PLANE_LOCK_BREAK);
      const flown = s.script;
      return { ...s, kind, mech, script: (batch, step) => (script(batch, step), flown?.(batch, step)) };
    }
    case 'hop': {
      const hop = prepareHop(craftText, { sleeping });
      return { kind, flight: hop.flight, script: (batch, step) => hopCommands(batch, hop, step), steps: null };
    }
    case 'drop':
      return { kind, flight: prepareDrop(craftText, opts.spot ?? PAD, opts.speed ?? 7, undefined, { sleeping }), script: null, steps: null };
    case 'part':
      // A lone gallery part need not stand (a leg falls over), so no stance check (src/pose.ts).
      return { kind, flight: prepareDrop(galleryCraft(opts.part ?? 'tank'), PAD, 0, undefined, { sleeping, stance: false }), script: null, steps: null };
    case 'collide':
    case 'headon':
    case 'dock':
    case 'stack':
      return collisionScenario(kind, opts.hopperText ?? craftText);
  }
}
