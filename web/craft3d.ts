/**
 * Purpose: the craft page: the hopper on the landing field, flown with the throttle keys or the
 * scripted hop, dropped from a set height, or any one default part on its own; with a follow
 * camera, slow motion at touchdown, and Save and Load for recordings and craft files.
 * Value: the first place a built craft is seen flying and landing. It drives the world only through
 * the same calls as the headless tests (commands in, step, render data out), and a flight made
 * with keys is recorded as the same command lists a script makes, so it can be saved and replayed.
 *
 * Drawing only reads. The core steps at a fixed 60 Hz from the page's clock and never sees a frame
 * time; slow motion changes how fast steps are asked for, never what a step does.
 * `?scene=hop&steps=1320` starts the scripted hop paused after exactly that many steps, so the hash
 * on screen can be compared with the one Node computes for the same steps.
 */

import { Vector3 } from 'three/webgpu';
import { CommandBatch } from '../src/commands.ts';
import { atSurface, SEA } from '../src/water-scenes.ts';
import { packSea } from '../src/water-f32.ts';
import { COLLIDE_KINDS, COLLIDE_RUN, concatBytes, contactLines, dropSpot, type CollideKind, type ContactLines } from '../src/collision-page.ts';
import { BEAM_BROKEN, Core, DEBUG, EVENT_BREAK, EVENT_YIELD, type AeroView, type BodyView, type CoreBlast, type CoreEvent, type CraftPairView, type ErosionRow, type SegmentView, type SleepView, type PackedVessel, type VesselProps, type VesselView } from '../src/core.ts';
import {
  CIRCUIT_STEPS,
  craftCentre,
  followStep,
  GALLERY_PARTS,
  MECH_KINDS,
  galleryCraft,
  PULL_STEPS,
  readout,
  scenarioFor,
  slowFactor,
  TOUCH_CLEARANCE,
  throttleCommands,
  throttleKey,
  type Readout,
  type Scenario,
  type ScenarioKind,
} from '../src/craft-page.ts';
import { GROUNDS, ROVER_DRIVE_STEPS, ROVER_REST_STEPS, ROVER_SETTLE_STEPS } from '../src/ground-scenes.ts';
import { craftPanels } from '../src/craft-panels.ts';
import { airDensity } from '../src/plane-page.ts';
import { askedRate, catchUp, CostWindow, defaultWarpPolicy, warpLine, warpPace, type Pace, type WarpPolicy } from '../src/physics-warp.ts';
import { STEP_SECONDS } from '../src/design.ts';
import { prepareFlight } from '../src/flight.ts';
import { clearance, HOP_STEPS, PAD, ROUGH_SPOTS, type Spot } from '../src/landing.ts';
import type { LoadedCraft } from '../src/parts/craft-file.ts';
import { lerpPositions } from '../src/render3d.ts';
import {
  beamModeColours,
  bodyBoxes,
  modeCounts,
  rootVesselNodes,
  segmentModes,
  vesselBoxes,
  vesselCount,
  type SegmentMode,
} from '../src/segment-view.ts';
import { arrowLines, arrowScale, elementArrows, flightState, isPlaneKey, planeStatus, vesselBeamColours } from '../src/plane-page.ts';
import { decodeRecording, encodeRecording, ListPlayer, ListRecorder, type Recording } from '../src/recording.ts';
import type { Terrain } from '../src/terrain.ts';
import type { Snapshot } from '../src/world.ts';
import { esc, poolNote, rememberDetails } from './status.ts';
import { SELF_KINDS } from '../src/self-scenes.ts';
import type { ReadSpec } from '../src/sim-host.ts';
import type { SimClient } from '../src/sim-client.ts';
import { startPageSim } from '../src/sim-page.ts';
import { WorldView, type ViewData } from '../src/world-view.ts';
import { createBuilder } from './assemble3d.ts';
import { Stage } from './stage3d.ts';
import { createDebugView } from '../src/debug-view.ts';
import { FxRig } from '../src/fx-rig.ts';
import { RINGS } from '../src/effects/explosion.ts';
import { RenderOrigin, WORLD_ORIGIN } from '../src/render-origin.ts';
import { isScalePageKind, type Jump } from '../src/scale-page.ts';
import { isStabilityKind } from '../src/stability-scene.ts';
import { isSurfaceKind } from '../src/surface-scene.ts';
import { chaseCamera, FLIGHT_KINDS, FlightWatcher, isFlightKind, planeForward } from '../src/flight-page.ts';
import { gaugeText, isRocketKind, ROCKET_KINDS } from '../src/rocket-page.ts';
import { CONTROL_KINDS, isControlKind } from '../src/control-page.ts';

/** The test hook `?burst=`: a fixed cap on steps per frame, in place of the one measured from the step time (Plan 029, 29.2). */
let burstCap = 0;
/** The host's warp policy: the highest rate allowed from what the craft is doing. A consuming game replaces it; `?policy=off` lifts it for the page's own tests. */
let warpPolicy: WarpPolicy = defaultWarpPolicy;
/** The rover on mud runs its settle, drive and rest (`runRover`), then stops. */
const MUD_STEPS = ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS + ROVER_REST_STEPS;
/** The raft scene's length when started from its button (`?steps=` overrides; no stop by default from the URL). */
const RAFT_PAGE_STEPS = -1;
/** Seconds in which the follow camera closes half the gap to the craft. */
const FOLLOW_HALF_LIFE = 0.3;
/** Radius of a drawn node, metres. */
const NODE_DRAW_RADIUS = 0.1;
/** The craft is airborne once its lowest point is higher than this, metres (so a craft resting on the pad is not "touching down"). */
const AIRBORNE_CLEARANCE = 0.3;

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

const canvas = $<HTMLCanvasElement>('view');
const statusEl = $('status');
const plainEl = $('plain');
rememberDetails('craft');
const readoutEl = $('readout');
const flyBtn = $<HTMLButtonElement>('fly');
const hopBtn = $<HTMLButtonElement>('hop');
const rocketBtn = $<HTMLButtonElement>('rocket');
const roverBtn = $<HTMLButtonElement>('rover');
const mudBtn = $<HTMLButtonElement>('mud');
const raftBtn = $<HTMLButtonElement>('raft');
const breachBtn = $<HTMLButtonElement>('breach');
const planeBtn = $<HTMLButtonElement>('plane');
const circuitBtn = $<HTMLButtonElement>('circuit');
const pullBtn = $<HTMLButtonElement>('pull');
const collideBtns = new Map<CollideKind, HTMLButtonElement>(COLLIDE_KINDS.map((k) => [k, $<HTMLButtonElement>(`c-${k}`)]));
const dropTankBtn = $<HTMLButtonElement>('drop-tank');
const mechEl = $<HTMLElement>('mech');
const contactsBox = $<HTMLInputElement>('contacts');
const selfBox = $<HTMLInputElement>('selfcollide');
const jitterBox = $<HTMLInputElement>('jitter');
const arrowsBox = $<HTMLInputElement>('arrows');
const fxBox = $<HTMLInputElement>('fx');
const fxDebugBox = $<HTMLInputElement>('fxdebug');
const sleepBox = $<HTMLInputElement>('sleep');
const stateBox = $<HTMLInputElement>('state');
const stateLegend = $('state-legend');
const stressLegend = $('stress-legend');
const dropBtns = [...document.querySelectorAll<HTMLButtonElement>('button.drop')];
const spotSel = $<HTMLSelectElement>('spot');
const partSel = $<HTMLSelectElement>('part');
const tDownBtn = $<HTMLButtonElement>('t-down');
const tUpBtn = $<HTMLButtonElement>('t-up');
const tFullBtn = $<HTMLButtonElement>('t-full');
const tCutBtn = $<HTMLButtonElement>('t-cut');
const pauseBtn = $<HTMLButtonElement>('pause');
const stepBtn = $<HTMLButtonElement>('step');
const rateSel = $<HTMLSelectElement>('rate');
const slowBox = $<HTMLInputElement>('slow');
const saveBtn = $<HTMLButtonElement>('save');
const loadInput = $<HTMLInputElement>('load');
const sampleBtn = $<HTMLButtonElement>('sample');
const saveWorldBtn = $<HTMLButtonElement>('save-world');
const loadWorldInput = $<HTMLInputElement>('load-world');
const saveCraftBtn = $<HTMLButtonElement>('save-craft');
const loadCraftInput = $<HTMLInputElement>('load-craft');
const beamsBox = $<HTMLInputElement>('beams');
const panelsBox = $<HTMLInputElement>('panels');
const nodesBox = $<HTMLInputElement>('nodes');
const stressBox = $<HTMLInputElement>('stress');
const followBox = $<HTMLInputElement>('follow');
const resetViewBtn = $<HTMLButtonElement>('reset-view');
const sceneSel = $<HTMLSelectElement>('scene');
const sceneDescEl = $('scene-desc');
const sceneNoteEl = $('scene-note');
const spotLabel = $('spot-label');
const partLabel = $('part-label');

type Craft = LoadedCraft['craft'];

type Grid = { x0: number; z0: number; heights: Float64Array };

interface Run {
  /** The simulation (in a worker, or on this thread as a fallback) and the copies of what its last frame read. */
  sim: SimClient;
  view: WorldView;
  nodeCount: number;
  beamCount: number;
  hash: bigint;
  /** A frame's call is out: no other step is sent until it comes back. */
  pending: boolean;
  aero: AeroView | null;
  grid: Grid | null;
  sleepView: SleepView | null;
  flooded: number[];
  dragCapped: number;
  kind: ScenarioKind;
  scenario: Scenario;
  craft: Craft;
  field: Terrain;
  step: number;
  playing: boolean;
  /** Fractional steps owed by the clock. */
  owed: number;
  /** Stop playing after this many steps, or -1. */
  until: number;
  substeps: number;
  snap: Snapshot;
  prev: Float32Array;
  alpha: number;
  drawn: Float32Array;
  /** A live run is recorded as it goes; a replay has a player instead. */
  recorder: ListRecorder | null;
  player: ListPlayer | null;
  label: string;
  total: number;
  /** The throttle the keys ask for, and the one last sent to the core. */
  wanted: number;
  sent: number;
  /** Node positions now and one step ago (full precision, for the readouts). */
  pos: Float64Array;
  before: Float64Array;
  broken: Set<number>;
  yields: number;
  /** True once the craft has been clear of the ground; the first touch after that starts slow motion. */
  airborne: boolean;
  touchStep: number;
  read: Readout;
  /** The pace multiplier slow motion gives this frame. */
  slow: number;
  windowSteps: number;
  windowStart: number;
  /** Warp (Plan 029, 29.2): the step cost of the last second sets the cap on steps per frame. */
  cost: CostWindow;
  /** Frames that hit the cap in this second, and whether any did in the last whole second (the status line says "CPU"). */
  cappedFrames: number;
  cpuBound: boolean;
  /** Touching the ground or water now, from the last readout (the policy reads it). */
  touching: boolean;
  /** The pace the last frame asked of the clock. */
  pace: Pace;
  rate: number;
  coreMs: number;
  coreMsMax: number;
  coreSteps: number;
  /** Sleeping on or off now, or `null` for a replay (the recording decides). */
  sleeping: boolean | null;
  /** A change of the sleeping box, waiting to go out as a recorded `CMD_SET_SLEEPING` on the next step. */
  sleepAsk: boolean | null;
  /** Mechanism buttons pressed since the last step (plan 014, 14.7): each adds its joint commands to the next step's list. */
  mechAsk: string[];
  /** What the core says about segments, bodies and vessels, as of the last step (see `refreshState`). */
  seg: SegmentView | null;
  modes: SegmentMode[];
  bodies: BodyView | null;
  vessels: VesselView | null;
  /** The root vessel's nodes after a split (the follow camera keeps them), or `null` while it is one vessel. */
  rootNodes: number[] | null;
  vesselCount: number;
  beamRgb: Uint8Array;
  /** The breach button was pressed: the next step carries the command that holes the raft's tank. */
  breachAsk: boolean;
  /** The deform grid as last uploaded, so it is uploaded only when it changed. */
  gridSeen: Float64Array | null;
  /** The collision scenes: the step's craft pairs and the lines drawn from them (read only while the contacts box is on). */
  pairs: CraftPairView | null;
  /** The self-collision scenes: the last step's same-vessel pairs and active nodes (`selfStats`). */
  self: { pairs: number; filtered: number; active: number; impulse: number } | null;
  lines: ContactLines | null;
  /** A tank the player asked for: spawned over this spot by the next step's list. */
  dropAsk: { x: number; bottom: number; z: number } | null;
  /** Tanks dropped by the player so far. */
  dropped: number;
  /** The visual layer (plan 009) for this run, or null (fx box off at the start, or not the plane scene). */
  fx: FxRig | null;
  /** Mass, momentum and spin per vessel id as of the last frame (the plane scenes read it). */
  props: VesselProps[] | undefined;
  /** The last frame's blast rows (plan 022, 22.5), read only while the effects run. */
  blasts: CoreBlast[] | undefined;
  /** The Flight scenes (plan 017, 17.5): each joint's angle as of the last frame, and the watcher that words the flight line. */
  joints: Float64Array | null;
  flightWatch: FlightWatcher | null;
  /** The Rockets scenes (plan 021, 21.7): each tank's fuel as of the last frame. */
  fuel: Float64Array | null;
}

const stage = new Stage(canvas, new URLSearchParams(location.search).get('webgl') === '1');
const { camera, controls } = stage;

/**
 * The debug view (plan 026): the contact lines and the effects-debug lines come through it. This page's
 * core runs in a worker, so the view has no engine of its own here; both sources are host-side, read
 * from the run on screen, and the view only draws them.
 */
let debugRun: Run | null = null;
const debugView = createDebugView(
  stage.scene,
  { core: { writeDebugView: () => new Float32Array(0) } as unknown as Core, host: 0 },
  {
    overlay: false,
    effects: () => (debugRun?.fx ? debugRun.fx.debugLines(debugRun.pos) : null),
    contacts: () => debugRun?.lines ?? null,
  },
);

/** Sets the debug view's categories from the two boxes and draws it for the run on screen. */
function drawDebug(r: Run): void {
  debugRun = r;
  debugView.setMask((fxDebugBox.checked ? DEBUG.effects : 0) | (r.scenario.collide && contactsBox.checked ? DEBUG.contacts : 0));
  debugView.update(renderOrigin.origin);
}

let core: Core;
/** The simulation every run uses, and where it runs (for the status line). */
let sim: SimClient;
let simWhere = '';
/** The quiet note for the plain line when the simulation is not running the way it was asked to (empty otherwise). */
let simQuiet = '';
/** Bumped by every start, so a start that was overtaken by a later one gives up. */
let startGen = 0;
let run: Run | null = null;

/**
 * The render origin (plan 015, phase 15.6): the page draws everything relative to it, so a craft far from
 * the world origin keeps sub-millimetre detail in 32 bits. It follows the camera target in steps of 512 m
 * (`src/render-origin.ts`); node positions come from the core already relative to it, and the camera,
 * look-at point and the pictures held are moved by each shift so nothing on screen jumps.
 */
const renderOrigin = new RenderOrigin();

/** The snapshot read, relative to the render origin now. */
function snapshotSpec(): ReadSpec {
  return ['snapshot', [...renderOrigin.origin]];
}

/** Moves the render origin onto the camera target when the rule says so, and everything drawn with it. */
function keepRenderOrigin(r: Run | null): void {
  const t = controls.target;
  let shift: [number, number, number] | null;
  if (jitterBox.checked) {
    // "Old f32 jitter": the origin held at the world origin, as every read was before the render origin.
    const o = renderOrigin.origin;
    shift = o[0] === 0 && o[1] === 0 && o[2] === 0 ? null : [-o[0], -o[1], -o[2]];
    if (shift) renderOrigin.reset();
  } else shift = renderOrigin.update([t.x, t.y, t.z]);
  if (!shift) return;
  const [sx, sy, sz] = shift;
  t.set(t.x - sx, t.y - sy, t.z - sz);
  camera.position.set(camera.position.x - sx, camera.position.y - sy, camera.position.z - sz);
  stage.setRenderOrigin(renderOrigin.origin);
  if (!r) return;
  // The pictures held until the next read: moved in 32 bits (the next read replaces them at full precision).
  for (const p of new Set([r.snap.positions, r.prev, r.drawn])) {
    for (let i = 0; i + 2 < p.length; i += 3) {
      p[i] = p[i]! - sx;
      p[i + 1] = p[i + 1]! - sy;
      p[i + 2] = p[i + 2]! - sz;
    }
  }
  if (r.pairs) r.lines = contactLines(r.pairs, undefined, renderOrigin.origin);
  // A paused run reads again, so its picture is cast at the new origin and not moved in 32 bits.
  if (!r.playing) void refresh(r);
}
let message = '';
let rendererName = '';
/** The craft that Fly, Scripted hop and Drop use, as a craft file's text, and its file name. */
let craftText = '';
let craftName = 'hopper.craft.json';
/** The tall rocket's craft file text. */
let rocketText = '';
/** The raft's craft file as shipped (the page raises it to the sea's surface when it starts). */
let raftRaw = '';
/** `?breachat=N`: the raft's tank is holed at step N, as the recorded scene does (test hook; -1 for never). */
let breachAtParam = -1;
/** `?ground=sand|mud|snow`: the soft ground of the rover scene (test hook). */
let groundParam = 'mud';
/** The reference plane's craft file text (the plane, circuit and hard-pull scenarios). */
let planeText = '';
/** The hopper's craft file as shipped (the collision scenes use it whatever craft is loaded). */
let hopperRaw = '';
/** Where the cursor last was over the canvas, in CSS pixels from its top left; `null` until it moves (then the middle of the canvas). */
let cursor: { x: number; y: number } | null = null;
let dropSpeed = 7;
/** What the last started scenario was, for Restart. */
let lastStart: { kind: ScenarioKind; until: number } = { kind: 'fly', until: -1 };
/** The last live run's recording, kept after it is replaced so it can still be saved. */
let lastRecording: Recording | null = null;
/** The `?stopat=N` hook: pause once, exactly at step N. -1 for none. */
let stopAt = -1;

/** Teleports sent in this run (for the status line). */
let jumps = 0;
/** `?press=far@60`: presses that scene button on that step (test hook). */
let pressAt: { id: string; step: number } | null = null;

const spots: readonly Spot[] = [PAD, ...ROUGH_SPOTS];

// ---- the assembly panel --------------------------------------------------------------------

/** Draws the craft being assembled, paused on the pad (or clears the view when nothing is built); `keepView` leaves the camera where it is. */
function showBuild(text: string | null, keepView: boolean): string | null {
  if (text === null) {
    startGen++;
    stopRun();
    stage.clearCraft();
    stage.clearFx();
    message = 'Nothing built yet: add a part.';
    return null;
  }
  let flight;
  try {
    flight = prepareFlight(text, undefined, { sleeping: sleepBox.checked });
  } catch (e) {
    return `Could not draw the craft: ${e instanceof Error ? e.message : String(e)}`;
  }
  const cam = camera.position.clone();
  const target = controls.target.clone();
  stopRun();
  const recorder = new ListRecorder();
  recorder.setup(flight.setup.bytes);
  // The simulation answers a frame later: a craft it refuses is said on the status line, not returned here.
  void openRun('fly', { kind: 'fly', flight, script: null, steps: null }, recorder, null, '', 0, 0, flight.setup.bytes.slice()).then((ok) => {
    if (!ok || !keepView) return;
    camera.position.copy(cam);
    controls.target.copy(target);
    controls.update();
  });
  return null;
}

const builder = createBuilder({
  stage,
  show: showBuild,
  fly: (text) => openCraft(text, 'built.craft.json'),
});

// ---- drawing -------------------------------------------------------------------------------

function sameHeights(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The visual layer for a plane run (plan 009 page wiring): effects built from the run's own reads, the panel mesh
 * made again cut at every seam, and the effect meshes made on the stage. Null with the box off or off the plane scene.
 */
async function buildFx(r: Run): Promise<FxRig | null> {
  if (!fxBox.checked || !r.scenario.plane || !r.vessels) return null;
  const seg = r.seg ?? ((await r.sim.reads([['segments']]))[0] as SegmentView);
  const th = r.craft.thrusters;
  const rig = new FxRig(
    { panels: craftPanels(r.craft), beamEnds: Uint32Array.from(r.snap.beams.ends), segments: seg, engines: th.map((t) => ({ nodes: [t.tail, t.head] })), groups: [] },
    { water: r.scenario.sea, groundRow: r.scenario.ground ? GROUND_ROW[r.scenario.ground.name] ?? 0 : -1 },
  );
  stage.makePanels(rig.cutPanels, r.nodeCount);
  stage.applyLayers();
  stage.makeGapParticles(rig.gap.pool);
  stage.makeDebris(rig.debris.pool);
  stage.makeBalls(rig.balls.pool);
  stage.makeDust(rig.dust.pool);
  stage.makeBlast(rig.explosion.puffPool, rig.explosion.chunkPool, RINGS);
  return rig;
}

/** Material rows the effects read: 0 rock, 1 sand, 2 mud, 3 snow. */
const GROUND_ROW: Record<string, number> = { rock: 0, sand: 1, mud: 2, snow: 3 };

/** Gives the layer this page frame's reads. The events are all those of the frame's steps. */
function feedFx(r: Run, events: readonly CoreEvent[]): void {
  if (!r.fx || !r.vessels) return;
  r.fx.feed({ step: r.step, positions: r.pos, events, vessels: r.vessels, props: r.props, beamFlags: r.snap.beams.flags, grid: r.grid, blasts: r.blasts });
}

function drawFx(r: Run): void {
  const fx = r.fx;
  if (!fx) return;
  const step = fx.lastStep;
  const a = fx.tearAttributes();
  if (a) stage.rebindPanels(a);
  stage.drawGapParticles(fx.gap, step);
  stage.drawDebris(fx.debris, step);
  stage.drawBalls(fx.balls, step);
  stage.drawDust(fx.dust, step);
  stage.drawBlast(fx.explosion, step);
}

function drawRun(r: Run): void {
  let positions = r.snap.positions;
  if (r.playing && r.alpha < 1) {
    lerpPositions(r.prev, r.snap.positions, r.alpha, r.drawn);
    positions = r.drawn;
  }
  const state = stateBox.checked && r.seg !== null;
  const byVessel = !state && r.scenario.plane !== undefined && r.vesselCount > 1;
  stage.drawSnapshot(r.snap, positions, state || byVessel ? r.beamRgb : null);
  const plane = r.scenario.plane;
  if (plane && arrowsBox.checked && !r.player) {
    stage.drawArrows(r.aero ? arrowLines(elementArrows(plane.flight, positions, r.aero), arrowScale(plane.flight.mass)) : null);
  } else stage.drawArrows(null);
  stage.drawPanels(positions);
  if (r.scenario.plume) stage.drawPlume(r.scenario.plume(r.step));
  drawFx(r);
  drawDebug(r);
  if (r.scenario.ground) {
    const g = r.grid;
    if (g && (r.gridSeen === null || !sameHeights(g.heights, r.gridSeen))) {
      stage.drawDeform(g.heights);
      r.gridSeen = g.heights;
    }
  }
  if (r.scenario.sea) {
    const at = r.playing && r.alpha < 1 ? Math.max(0, r.step - 1 + r.alpha) : r.step;
    stage.drawWater(packSea(r.scenario.sea, at, renderOrigin.origin));
  }
  if (state && r.bodies && r.vessels) {
    stage.drawBoxes('body', bodyBoxes(r.bodies, positions).boxes);
    stage.drawBoxes('vessel', vesselBoxes(r.vessels, positions).boxes);
  } else stage.hideBoxes();
}

/**
 * What a frame reads after its steps (one call): the picture and positions always, and what this
 * run's views need: segment modes, bodies and vessels for the state view and the follow camera,
 * every vessel's props for the plane's status line, the aero arrows when they are on, the deform
 * grid on soft ground, and the flooded fractions at sea. `keys` name each answer for `absorb`.
 */
function wants(r: Run): { specs: ReadSpec[]; keys: string[] } {
  const specs: ReadSpec[] = [snapshotSpec(), ['positions']];
  const keys = ['snap', 'pos'];
  const add = (k: string, spec: ReadSpec): void => {
    keys.push(k);
    specs.push(spec);
  };
  if (r.scenario.flight.segmentOf !== null) {
    if (r.seg === null) add('seg', ['segments']);
    add('sleep', ['sleep']);
    add('bodies', ['bodies']);
    add('vessels', ['vessels']);
  } else if (r.scenario.teleport) add('vessels', ['vessels']);
  const plane = r.scenario.plane;
  if (plane) {
    add('props', ['vesselPropsAll']);
    if (arrowsBox.checked && !r.player) add('aero', ['aero']);
  }
  if (r.scenario.warp) {
    add('packed', ['packed']);
    if (!plane) add('props', ['vesselPropsAll']);
  }
  if (r.scenario.gear) add('joints', ['joints']);
  if (r.scenario.fuel) add('fuel', ['tankFuel']);
  if (r.scenario.ground) add('grid', ['deformGrid']);
  if (r.scenario.erosion) add('erosion', ['erosion']);
  if (r.scenario.collide && contactsBox.checked) add('pairs', ['craftPairs']);
  if (r.scenario.self !== undefined) add('self', ['selfStats']);
  if (r.fx) add('blasts', ['blasts']);
  if (r.scenario.sea) {
    for (let i = 0; i < (r.craft.compartments?.length ?? 0); i++) add('flood', ['compartmentFlooded', i]);
    add('capped', ['waterDragCapped']);
  }
  return { specs, keys };
}

/** Takes in the answers to `wants`: the page's copies, and the view the scripts read. */
function absorb(r: Run, keys: string[], vals: unknown[]): void {
  const d: ViewData = {};
  const flooded: number[] = [];
  keys.forEach((k, i) => {
    const v = vals[i];
    switch (k) {
      case 'snap':
        r.snap = v as Snapshot;
        d.snap = r.snap;
        break;
      case 'pos':
        r.pos = (v as Float64Array).slice();
        d.positions = r.pos;
        break;
      case 'seg':
        r.seg = v as SegmentView;
        break;
      case 'sleep':
        r.sleepView = v as SleepView;
        d.sleep = r.sleepView;
        break;
      case 'bodies':
        r.bodies = v as BodyView;
        break;
      case 'vessels':
        r.vessels = v as VesselView;
        d.vessels = r.vessels;
        break;
      case 'packed':
        d.packed = v as PackedVessel[];
        break;
      case 'erosion':
        d.erosion = v as ErosionRow[];
        break;
      case 'props':
        d.props = v as VesselProps[];
        r.props = d.props;
        break;
      case 'blasts':
        r.blasts = v as CoreBlast[];
        break;
      case 'aero':
        r.aero = v as AeroView;
        d.aero = r.aero;
        break;
      case 'grid':
        r.grid = v as Grid | null;
        break;
      case 'joints':
        r.joints = (v as { angle: Float64Array }).angle;
        break;
      case 'pairs':
        r.pairs = v as CraftPairView;
        r.lines = contactLines(r.pairs, undefined, renderOrigin.origin);
        break;
      case 'self':
        r.self = v as Run['self'];
        break;
      case 'flood':
        flooded.push(v as number);
        break;
      case 'capped':
        r.dragCapped = v as number;
        break;
      case 'fuel':
        r.fuel = v as Float64Array;
        break;
    }
  });
  if (flooded.length > 0) r.flooded = flooded;
  r.view.update(d);
  refreshState(r);
  fitDraw(r);
}

/** A dropped tank or a dock grows the world: the instanced meshes are made again at the new size. */
function fitDraw(r: Run): void {
  const nodes = r.snap.nodeFlags.length;
  const beams = r.snap.beams.flags.length;
  if (nodes === r.nodeCount && beams === r.beamCount) return;
  r.nodeCount = nodes;
  r.beamCount = beams;
  stage.makeInstances(nodes, beams, NODE_DRAW_RADIUS);
  stage.applyLayers();
  r.prev = r.snap.positions;
  r.drawn = new Float32Array(r.snap.positions.length);
  r.beamRgb = new Uint8Array(beams * 3);
}

/** Works out the modes, beam colours, root vessel and counts from what was last read (the step does not see this). */
function refreshState(r: Run): void {
  if (r.scenario.flight.segmentOf === null || r.seg === null || r.sleepView === null || r.bodies === null || r.vessels === null) return;
  r.modes = segmentModes(r.seg, r.sleepView);
  r.vesselCount = vesselCount(r.vessels);
  r.rootNodes = r.scenario.subject ?? rootVesselNodes(r.vessels, r.scenario.follow);
  if (stateBox.checked) beamModeColours(r.snap.beams.ends, r.seg.nodeSegment, r.modes, r.beamRgb);
  else if (r.scenario.plane && r.vesselCount > 1) vesselBeamColours(r.snap.beams.ends, r.vessels, r.scenario.plane.flight.marks.nose, r.beamRgb);
}

/** Reads what the views need again (a toggle changed what is drawn) and draws. */
async function refresh(r: Run): Promise<void> {
  const { specs, keys } = wants(r);
  const from = renderOrigin.origin;
  try {
    const vals = await r.sim.reads(specs);
    if (run !== r) return;
    absorb(r, keys, vals);
    toOriginNow(from, r.snap.positions);
    drawRun(r);
  } catch (e) {
    message = `The simulation stopped: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Where the camera starts: back and up from the craft, looking at it. */
function resetView(): void {
  if (!run) return;
  const look = run.scenario.look;
  const ro = renderOrigin.origin;
  const c: [number, number, number] = look ? [look[0] - ro[0], look[1] - ro[1], look[2] - ro[2]] : craftCentre(run.craft, run.snap.positions);
  const o: [number, number, number] = run.kind === 'part' ? [5, 3, 7] : run.kind === 'headon' ? [0, 5, 20] : run.kind === 'dock' || run.kind === 'stack' ? [4, 2, 8] : run.kind === 'rocket' ? [20, 8, 26] : run.kind === 'rover' || run.kind === 'mud' ? [5, 2, 7] : run.kind === 'raft' ? [12, 6, 16] : run.kind === 'unit' ? [5, 3, 8] : run.kind === 'arm' ? [2.5, 1.5, 4] : run.kind === 'legs' ? [8, 3, 11] : run.kind === 'catch' ? [18, 8, 40] : run.scenario.plane ? [-16, 6, -24] : [10, 5, 13];
  if (run.scenario.chase) {
    const v = chaseOf(run, run.snap.positions);
    stage.setView(v.eye, v.look);
    return;
  }
  const [dx, dy, dz] = run.scenario.view ?? o;
  stage.setView([c[0] + dx, c[1] + dy, c[2] + dz], c);
}

/**
 * Positions read for the render origin `from`, moved to the origin now: the origin can move while a
 * read is out, and an answer left in the old frame sends the follow camera after a craft that is not there.
 */
function toOriginNow(from: readonly [number, number, number], p: Float32Array): void {
  const o = renderOrigin.origin;
  const dx = from[0] - o[0];
  const dy = from[1] - o[1];
  const dz = from[2] - o[2];
  if (dx === 0 && dy === 0 && dz === 0) return;
  for (let i = 0; i + 2 < p.length; i += 3) {
    p[i] = p[i]! + dx;
    p[i + 1] = p[i + 1]! + dy;
    p[i + 2] = p[i + 2]! + dz;
  }
}

/** Seconds the chase camera takes to close half the gap to where it wants to be. */
const CHASE_HALF_LIFE = 0.6;

/** Where the chase camera wants to stand and look: behind the plane, with the runway in view (render frame). */
function chaseOf(r: Run, positions: ArrayLike<number>): { eye: [number, number, number]; look: [number, number, number] } {
  const c = r.scenario.chase!;
  const o = renderOrigin.origin;
  const v = chaseCamera(craftCentre(r.craft, positions, r.rootNodes), planeForward(positions, c.nose, c.tail), [c.anchor[0] - o[0], c.anchor[1] - o[1], c.anchor[2] - o[2]]);
  return { eye: [v.eye[0], v.eye[1], v.eye[2]], look: [v.look[0], v.look[1], v.look[2]] };
}

/** Moves the look-at point toward the craft and the camera with it, so the orbit the player chose is kept. */
function followCraft(r: Run, dt: number): void {
  if (!followBox.checked || r.scenario.look) return;
  const positions = r.playing && r.alpha < 1 ? r.drawn : r.snap.positions;
  if (r.scenario.chase) {
    const v = chaseOf(r, positions);
    const t = controls.target;
    const look = followStep([t.x, t.y, t.z], v.look, dt, CHASE_HALF_LIFE);
    const eye = followStep([camera.position.x, camera.position.y, camera.position.z], v.eye, dt, CHASE_HALF_LIFE);
    camera.position.set(eye[0], eye[1], eye[2]);
    t.set(look[0], look[1], look[2]);
    return;
  }
  const c = craftCentre(r.craft, positions, r.rootNodes);
  const t = controls.target;
  // A rocket climbs at up to ~200 m/s; a glide that closes half the gap in 0.3 s trails it by tens of metres, off the
  // top of a view framed on a few metres of craft. Rockets, the control scenes (a falling booster at 150 m/s) and the Warp scene's hopper (1.4 km/s) are carried exactly, so they stay where the view framed them.
  const next = isRocketKind(r.scenario.kind) || isControlKind(r.scenario.kind) || r.scenario.warp ? c : followStep([t.x, t.y, t.z], c, dt, FOLLOW_HALF_LIFE);
  camera.position.x += next[0] - t.x;
  camera.position.y += next[1] - t.y;
  camera.position.z += next[2] - t.z;
  t.set(next[0], next[1], next[2]);
}

/**
 * The craft the camera films, as a recorder or a consuming game's demo camera reads it: where it is (world metres, the
 * render origin added back), how big it is, and where its box lands on the canvas (CSS pixels from the canvas's top
 * left) with how much of that box is on screen. The followed vessel after a split; the whole craft before.
 */
export interface SubjectView {
  positionM: [number, number, number];
  sizeM: number;
  screen: { x: number; y: number; w: number; h: number };
  canvas: { w: number; h: number };
  /** Share of the box's corners in front of the camera and inside the canvas, 0..1. */
  onScreen: number;
  step: number;
}

function subjectOf(r: Run): SubjectView {
  const positions = r.playing && r.alpha < 1 ? r.drawn : r.snap.positions;
  const nodes = r.rootNodes ?? r.craft.nodes.map((_, i) => i);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const n of nodes) {
    for (let k = 0; k < 3; k++) {
      const v = positions[n * 3 + k]!;
      if (v < lo[k]!) lo[k] = v;
      if (v > hi[k]!) hi[k] = v;
    }
  }
  const rect = canvas.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  camera.updateMatrixWorld();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, inside = 0;
  const p = new Vector3();
  for (let i = 0; i < 8; i++) {
    p.set(i & 1 ? hi[0]! : lo[0]!, i & 2 ? hi[1]! : lo[1]!, i & 4 ? hi[2]! : lo[2]!).project(camera);
    const sx = ((p.x + 1) / 2) * w;
    const sy = ((1 - p.y) / 2) * h;
    if (p.z > -1 && p.z < 1 && sx >= 0 && sx <= w && sy >= 0 && sy <= h) inside++;
    x0 = Math.min(x0, sx); y0 = Math.min(y0, sy); x1 = Math.max(x1, sx); y1 = Math.max(y1, sy);
  }
  const o = renderOrigin.origin;
  return {
    positionM: [(lo[0]! + hi[0]!) / 2 + o[0], (lo[1]! + hi[1]!) / 2 + o[1], (lo[2]! + hi[2]!) / 2 + o[2]],
    sizeM: Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!),
    screen: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
    canvas: { w, h },
    onScreen: inside / 8,
    step: r.step,
  };
}

/** What each soft ground is drawn as (0..1 RGB); sand pale, mud brown, snow white. */
const GROUND_RGB: Record<string, [number, number, number]> = {
  sand: [0.76, 0.66, 0.44],
  mud: [0.36, 0.26, 0.17],
  snow: [0.88, 0.9, 0.94],
};

// ---- running -------------------------------------------------------------------------------

/**
 * Opens a run on the simulation: resets it, applies the setup, reads the first picture. Resolves
 * false (with `message` saying why) when the core refuses the setup, the world is not this craft's,
 * the simulation fails, or a later start overtook this one.
 */
async function openRun(kind: ScenarioKind, scenario: Scenario, recorder: ListRecorder | null, player: ListPlayer | null, label: string, total: number, until: number, setup: Uint8Array): Promise<boolean> {
  const g = ++startGen;
  const craft = scenario.flight.loaded.craft;
  renderOrigin.reset();
  stage.setRenderOrigin(WORLD_ORIGIN);
  try {
    await sim.reset();
    if (setup.byteLength > 0) {
      const res = await sim.apply(setup);
      if (g !== startGen) return false;
      if (res.rejected > 0) {
        message = player ? `The core refused ${res.rejected} of the recorded setup commands.` : `The core refused ${res.rejected} of the commands; the scenario was not started.`;
        return false;
      }
    }
    const view = new WorldView();
    scenario.bind?.(view);
    const first = (await sim.reads([['nodeCount'], ['beamCount'], ['stateHash'], snapshotSpec(), ['positions'], ...(scenario.ground ? [['deformGrid'] as ReadSpec] : [])])) as unknown[];
    if (g !== startGen) return false;
    const nodeCount = first[0] as number;
    const beamCount = first[1] as number;
    if (nodeCount !== craft.nodes.length) {
      message = `Could not open ${label || kind}: its world has ${nodeCount} nodes and this craft has ${craft.nodes.length}, so it is not a recording of this craft.`;
      return false;
    }
    const snap = first[3] as Snapshot;
    const pos = (first[4] as Float64Array).slice();
    const grid = (first[5] as Grid | null | undefined) ?? null;
    stage.showTerrain(scenario.flight.field);
    stage.clearGround();
    if (scenario.chase) stage.setFar(8000);
    if (scenario.strip) stage.showRunway(scenario.strip.x0, scenario.strip.x1, scenario.strip.z0, scenario.strip.z1);
    if (scenario.ground && grid) stage.showDeform(grid.x0, grid.z0, 128, 0.25, GROUND_RGB[scenario.ground.name] ?? [0.4, 0.34, 0.26]);
    if (scenario.sea) {
      stage.showWater();
      // The raft has no ground: the core's field there is a stub for the readouts, not a place to draw.
      if (!scenario.ground && stage.terrainMesh) stage.terrainMesh.visible = false;
    }
    if (scenario.nodes) {
      nodesBox.checked = true;
      stage.showNodes = true;
    }
    stage.makeInstances(nodeCount, beamCount, NODE_DRAW_RADIUS);
    stage.makePanels(craftPanels(craft), nodeCount);
    stage.applyLayers();
    const r: Run = {
      sim,
      view,
      nodeCount,
      beamCount,
      hash: first[2] as bigint,
      pending: false,
      aero: null,
      grid,
      sleepView: null,
      flooded: [],
      dragCapped: 0,
      kind,
      scenario,
      craft,
      field: scenario.flight.field,
      step: 0,
      playing: until !== 0,
      owed: 0,
      until,
      substeps: 0,
      snap,
      prev: snap.positions,
      alpha: 1,
      drawn: new Float32Array(snap.positions.length),
      recorder,
      player,
      label,
      total,
      wanted: 0,
      sent: 0,
      pos,
      before: pos,
      broken: new Set(),
      yields: 0,
      airborne: false,
      touchStep: -1,
      read: readout(craft, scenario.flight.field, pos, pos, STEP_SECONDS, new Set()),
      slow: 1,
      windowSteps: 0,
      windowStart: performance.now(),
      cost: new CostWindow(),
      cappedFrames: 0,
      cpuBound: false,
      touching: false,
      pace: { rate: 1, limit: 'none', policyMax: Infinity },
      rate: 0,
      coreMs: 0,
      coreMsMax: 0,
      coreSteps: 0,
      sleeping: player ? null : sleepBox.checked,
      sleepAsk: null,
      mechAsk: [],
      seg: null,
      modes: [],
      bodies: null,
      vessels: null,
      rootNodes: scenario.subject ?? null,
      vesselCount: 1,
      beamRgb: new Uint8Array(snap.beams.flags.length * 3),
      breachAsk: false,
      gridSeen: null,
      pairs: null,
      self: null,
      lines: null,
      dropAsk: null,
      dropped: 0,
      fx: null,
      props: undefined,
      blasts: undefined,
      joints: null,
      flightWatch: scenario.gear ? new FlightWatcher(scenario.gear) : null,
      fuel: null,
    };
    const { specs, keys } = wants(r);
    const vals = await sim.reads(specs);
    if (g !== startGen) return false;
    absorb(r, keys, vals);
    stage.clearFx();
    r.fx = await buildFx(r);
    if (g !== startGen) return false;
    run = r;
    message = '';
    drawRun(r);
    resetView();
    syncButtons();
    return true;
  } catch (e) {
    if (g === startGen) message = `The simulation stopped: ${e instanceof Error ? e.message : String(e)}`;
    return false;
  }
}

function currentSpot(): Spot {
  return spots[Number(spotSel.value)] ?? PAD;
}

/** Starts a scenario on a fresh world. `until` stops it after that many steps (0 holds at the start), or -1 for no stop. */
async function startScenario(kind: ScenarioKind, until = -1): Promise<void> {
  let scenario: Scenario;
  try {
    scenario = scenarioFor(kind, craftText, { spot: currentSpot(), speed: dropSpeed, part: partSel.value, sleeping: sleepBox.checked, rocketText, planeText, hopperText: hopperRaw !== '' ? hopperRaw : undefined, raftText: kind === 'raft' && raftRaw !== '' ? atSurface(core, raftRaw, SEA) : undefined, breachAt: breachAtParam >= 0 ? breachAtParam : undefined, ground: GROUNDS.find((g) => g.name === groundParam), selfOn: selfBox.checked, core });
  } catch (e) {
    message = `Could not start ${kind}: ${e instanceof Error ? e.message : String(e)}`;
    return;
  }
  if (scenario.recorded) {
    // A Flight scene that replays a committed recording: the recording carries the setup and every command, the scenario the craft and field to draw.
    const file = scenario.recorded.file;
    let rec: Recording;
    try {
      const res = await fetch(`./${file}`);
      if (!res.ok) throw new Error(`could not load ${file} (${res.status})`);
      rec = decodeRecording(new Uint8Array(await res.arrayBuffer()));
    } catch (e) {
      message = `Could not open ${scenario.recorded.label}: ${e instanceof Error ? e.message : String(e)}`;
      return;
    }
    stopRun();
    jumps = 0;
    lastStart = { kind, until };
    builder.leave();
    const player = new ListPlayer(rec);
    await openRun(kind, scenario, null, player, scenario.recorded.label, rec.steps, until, player.setup);
    return;
  }
  stopRun();
  jumps = 0;
  const recorder = new ListRecorder();
  recorder.setup(scenario.flight.setup.bytes);
  lastStart = { kind, until };
  builder.leave();
  await openRun(kind, scenario, recorder, null, '', 0, until, scenario.flight.setup.bytes.slice());
}

/** Replays a recording on a fresh world drawn as the loaded craft on the landing field; the hashes say whether it is that craft's. */
async function startReplay(rec: Recording, label: string, until = -1): Promise<void> {
  let flight;
  try {
    flight = prepareFlight(craftText);
  } catch (e) {
    message = `Could not open ${label}: ${e instanceof Error ? e.message : String(e)}`;
    return;
  }
  stopRun();
  const player = new ListPlayer(rec);
  await openRun('fly', { kind: 'fly', flight, script: null, steps: null }, null, player, label, rec.steps, until, player.setup);
}

function stopRun(): void {
  if (run?.recorder && run.recorder.steps > 0 && run !== loadedRun) lastRecording = run.recorder.finish();
  run = null;
  syncButtons();
}

/** After a teleport: the camera jumps with the craft, and the drawn ground goes where the core's did. */
function followJump(r: Run, jump: Jump): void {
  const [dx, dy, dz] = jump.shift;
  jumps++;
  if (dx === 0 && dy === 0 && dz === 0) return;
  camera.position.set(camera.position.x + dx, camera.position.y + dy, camera.position.z + dz);
  controls.target.set(controls.target.x + dx, controls.target.y + dy, controls.target.z + dz);
  if (jump.ground) {
    r.field = { ...r.field, x0: r.field.x0 + dx, z0: r.field.z0 + dz, heights: r.field.heights.map((h) => h + dy) };
    stage.showTerrain(r.field);
    stage.setRenderOrigin(renderOrigin.origin);
  }
  // No blend across the jump.
  r.prev = r.snap.positions;
  r.before = r.pos;
  keepRenderOrigin(r);
}

/** The command list for each of the next `k` steps of a live run: sleeping, the script, the breach, the throttle keys. */
function commandLists(r: Run, k: number): Uint8Array[] {
  const lists: Uint8Array[] = [];
  for (let i = 0; i < k; i++) {
    const batch = new CommandBatch();
    if (r.sleepAsk !== null) {
      batch.setSleeping(r.sleepAsk);
      r.sleeping = r.sleepAsk;
      r.sleepAsk = null;
    }
    if (r.scenario.script) r.scenario.script(batch, r.step + i);
    if (pressAt && r.step + i === pressAt.step) r.mechAsk.push(pressAt.id);
    for (const id of r.mechAsk.splice(0)) r.scenario.mech?.press(batch, id, r.step + i);
    if (r.breachAsk) {
      r.breachAsk = false;
      r.scenario.breach?.(batch);
    } else if (r.kind === 'fly') r.sent = throttleCommands(batch, r.scenario.flight.thrusterCount, r.wanted, r.sent);
    let bytes = batch.bytes.slice();
    const collide = r.scenario.collide;
    if (collide) {
      // The collision scenes' own list for this step, then a tank the player asked for (both renumber after what the world holds).
      const own = collide.stepBytes(r.step + i);
      if (own) bytes = concatBytes(bytes, own);
      if (r.dropAsk) {
        bytes = concatBytes(bytes, collide.dropTank(r.dropAsk.x, r.dropAsk.bottom, r.dropAsk.z));
        r.dropAsk = null;
        r.dropped++;
      }
    }
    const raw = r.scenario.raw?.(r.step + i);
    if (raw) bytes = concatBytes(bytes, raw);
    lists.push(bytes);
  }
  return lists;
}

/** The ground point under the cursor (the middle of the canvas before it moves), as a spot to drop a tank over, or `null` off the rock. */
function tankSpot(r: Run): { x: number; bottom: number; z: number } | null {
  const rect = canvas.getBoundingClientRect();
  const nx = cursor ? (cursor.x / rect.width) * 2 - 1 : 0;
  const ny = cursor ? 1 - (cursor.y / rect.height) * 2 : 0;
  const far = camera.position.clone().set(nx, ny, 0.5).unproject(camera);
  const o = camera.position;
  const d: [number, number, number] = [far.x - o.x, far.y - o.y, far.z - o.z];
  const len = Math.hypot(d[0], d[1], d[2]);
  // In world coordinates: the camera's point plus the render origin, against the core's own positions.
  const [ox, oy, oz] = renderOrigin.origin;
  return dropSpot([o.x + ox, o.y + oy, o.z + oz], [d[0] / len, d[1] / len, d[2] / len], r.pos);
}

/** The drop-a-tank button: asks for a tank over what is under the cursor; it spawns with the next step's list. */
function askDropTank(): void {
  const r = run;
  if (!r || !r.scenario.collide || r.player) return;
  const spot = tankSpot(r);
  if (!spot) {
    message = 'Point at the ground first: that is not on the rock.';
    return;
  }
  r.dropAsk = spot;
  message = '';
  // A paused run takes the one step that carries the tank, so it appears at once.
  if (!r.playing) singleStep();
}

function replayDone(r: Run): boolean {
  return r.player?.done ?? false;
}

/**
 * One call to the simulation: `k` steps with the reads around them, then what the page reads off
 * the result. A live run's lists are recorded as sent; a replay's come from its recording and its
 * hashes are compared.
 */
async function sendFrame(r: Run, k: number): Promise<void> {
  const lists = r.player ? r.player.next(k) : commandLists(r, k);
  if (lists.length === 0) return;
  const { specs, keys } = wants(r);
  const blend = lists.length > 1;
  const from = renderOrigin.origin;
  const res = await r.sim.frame({
    lists,
    // A live run counts checkpoints from its recorder's first step (not the world's, after a load).
    start: r.recorder ? r.recorder.steps : r.step,
    every: r.recorder?.interval ?? r.player!.interval,
    before: blend ? [snapshotSpec(), ['positions']] : undefined,
    after: specs,
    events: true,
  });
  if (run !== r) return;
  if (r.player) {
    r.player.refused(res.rejected);
    r.player.accept(lists.length, res.hashes, res.hash);
  } else r.recorder!.add(lists, res.hashes, res.hash);
  r.substeps = res.substeps;
  r.step += lists.length;
  r.windowSteps += lists.length;
  r.hash = res.hash;
  for (const e of res.events) {
    if (e.kind === EVENT_BREAK) r.broken.add(e.index);
    else if (e.kind === EVENT_YIELD) r.yields++;
  }
  // The picture and the positions one step before the last (a frame of one step blends from the last frame's).
  r.prev = blend ? (res.before![0] as Snapshot).positions : r.snap.positions;
  r.before = blend ? (res.before![1] as Float64Array).slice() : r.pos;
  absorb(r, keys, res.after!);
  // `prev` was moved with the origin unless it came with this answer.
  if (blend) toOriginNow(from, r.prev);
  toOriginNow(from, r.snap.positions);
  feedFx(r, res.events);
  const jump = r.scenario.teleport?.take();
  if (jump) followJump(r, jump);
  r.read = readout(r.craft, r.field, r.pos, r.before, STEP_SECONDS, r.broken);
  if (r.read.altitude > AIRBORNE_CLEARANCE) r.airborne = true;
  const clear = clearance(r.craft, r.pos, r.field);
  r.touching = clear < TOUCH_CLEARANCE;
  if (r.airborne && r.touchStep < 0 && r.touching) r.touchStep = r.step;
  r.flightWatch?.look({ altitude: r.read.altitude, speed: r.read.speed, climb: r.read.climb }, r.joints);
}

/**
 * Takes `n` steps. One call out at a time: a frame is sent only when the last one has come back.
 * A scene whose script reads the world each step (the plane's pilots, the load meter) sends one
 * step per call, so each reads what the step before it left; the others send all `n` in one call.
 */
async function advance(r: Run, n: number): Promise<void> {
  if (n <= 0 || r.pending) return;
  r.pending = true;
  const t0 = performance.now();
  try {
    const closed = r.scenario.bind !== undefined && r.player === null;
    const done0 = r.step;
    while (r.step - done0 < n && run === r) {
      const before = r.step;
      await sendFrame(r, closed ? 1 : n - (r.step - done0));
      if (r.step === before) break;
    }
    const taken = r.step - done0;
    if (taken > 0) {
      const ms = performance.now() - t0;
      r.coreMs += ms;
      r.coreMsMax = Math.max(r.coreMsMax, ms / taken);
      r.coreSteps += taken;
      r.cost.add(ms, taken);
    }
  } catch (e) {
    r.playing = false;
    message = `The simulation stopped: ${e instanceof Error ? e.message : String(e)}`;
    syncButtons();
  } finally {
    r.pending = false;
  }
}

function setPaused(paused: boolean): void {
  if (!run) return;
  if (!paused && replayDone(run)) return;
  run.playing = !paused;
  run.owed = 0;
  run.until = -1;
  run.alpha = 1;
  drawRun(run);
  syncButtons();
}

function singleStep(): void {
  const r = run;
  if (!r || r.playing || r.pending || replayDone(r)) return;
  r.until = -1;
  void advance(r, 1).then(() => {
    if (run !== r) return;
    r.alpha = 1;
    drawRun(r);
  });
}

/** A key or button asks for a throttle; it reaches the core as a recorded command on the next step. */
function pressThrottle(key: string): boolean {
  const flown = run?.scenario.plane?.keyboard;
  if (flown && run && !run.player) return flown.down(key === 'ArrowUp' ? '=' : key === 'ArrowDown' ? '-' : key);
  const next = run ? throttleKey(run.wanted, key) : null;
  if (!run || next === null) return false;
  if (run.kind !== 'fly' || run.player) {
    message = run.player ? 'A replay flies itself.' : 'This scenario is not flown by hand: press Hopper first.';
    return true;
  }
  run.wanted = next;
  return true;
}

// ---- recordings and craft files ------------------------------------------------------------

function currentRecording(): Recording | null {
  if (run?.recorder) return run.recorder.steps > 0 ? run.recorder.finish() : null;
  return run ? null : lastRecording;
}

function canSave(): boolean {
  return run ? run !== loadedRun && run.recorder !== null && run.recorder.steps > 0 : lastRecording !== null;
}

function download(name: string, data: Uint8Array<ArrayBuffer> | string, type: string): number {
  const blob = new Blob([data], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
  return blob.size;
}

function saveRecording(): void {
  const rec = currentRecording();
  if (!rec) return;
  const size = download(`ribcage-craft-${rec.steps}-steps.rcrd`, encodeRecording(rec) as Uint8Array<ArrayBuffer>, 'application/octet-stream');
  message = `Saved ${rec.steps} steps (${size} bytes).`;
}

/** A live run that a world save was loaded into: its recording no longer starts from its setup, so it is not saved. */
let loadedRun: Run | null = null;

/** Recording menu, Save world: the whole core state now (ABI 41), downloaded as a file. */
async function saveWorld(): Promise<void> {
  const r = run;
  if (!r) return;
  try {
    // Calls run in order, so a frame already out lands first and `r.step` is the saved step.
    const bytes = await r.sim.saveWorld();
    if (run !== r) return;
    const size = download(`ribcage-${r.kind}-step-${r.step}.rcws`, new Uint8Array(bytes), 'application/octet-stream');
    message = `Saved the world at step ${r.step} (${size} bytes, hash ${hex(r.hash)}).`;
  } catch (e) {
    message = `Could not save the world: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/**
 * Recording menu, Load world: replaces the running scene's world with a save and runs on from its
 * step. A save of another scene (another node count) or another ABI is refused and the run is left
 * as it was.
 */
async function loadWorld(bytes: Uint8Array, name: string): Promise<void> {
  const r = run;
  if (!r || r.player) {
    message = r ? 'A replay plays its recording: start the scene live, then load the world.' : 'Start the scene the world was saved from, then load it.';
    return;
  }
  r.playing = false;
  r.until = -1;
  try {
    const backup = await r.sim.saveWorld();
    await r.sim.loadWorld(bytes);
    const [nodes] = (await r.sim.reads([['nodeCount']])) as [number];
    if (nodes !== r.nodeCount) {
      await r.sim.loadWorld(backup);
      message = `${name} has ${nodes} nodes and this scene ${r.nodeCount}: it was saved from another scene, so it was not loaded.`;
      return;
    }
    if (run !== r) return;
    const from = renderOrigin.origin;
    const head = (await r.sim.reads([['stepCount'], ['stateHash']])) as [number | bigint, bigint];
    const { specs, keys } = wants(r);
    absorb(r, keys, await r.sim.reads(specs));
    toOriginNow(from, r.snap.positions);
    r.step = Number(head[0]);
    r.hash = head[1];
    r.prev = r.snap.positions;
    r.before = r.pos;
    r.broken = new Set();
    r.snap.beams.flags.forEach((f, i) => {
      if ((f & BEAM_BROKEN) !== 0) r.broken.add(i);
    });
    r.read = readout(r.craft, r.field, r.pos, r.before, STEP_SECONDS, r.broken);
    r.alpha = 1;
    // The old recording ends at the load; a fresh recorder keeps the frames' checkpoint counts whole. Never saved.
    r.recorder = new ListRecorder(r.recorder?.interval);
    loadedRun = r;
    drawRun(r);
    message = `Loaded ${name}: step ${r.step}, hash ${hex(r.hash)}, ${r.broken.size} beams broken. Press Resume to run on.`;
  } catch (e) {
    message = `Could not load ${name}: ${e instanceof Error ? e.message : String(e)}`;
  }
  syncButtons();
}

async function openRecording(bytes: Uint8Array, label: string, until = -1): Promise<void> {
  try {
    await startReplay(decodeRecording(bytes), label, until);
  } catch (e) {
    message = `Could not open ${label}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function replaySample(until = -1): Promise<void> {
  const res = await fetch('./hard-landing.rcrd');
  if (!res.ok) {
    message = `could not load the sample recording (${res.status})`;
    return;
  }
  await openRecording(new Uint8Array(await res.arrayBuffer()), 'sample: hard landing', until);
}

/** Loads a craft file and flies it; a file that does not load leaves the page as it was. */
async function openCraft(text: string, name: string): Promise<void> {
  try {
    scenarioFor('fly', text);
  } catch (e) {
    message = `Could not load ${name}: ${e instanceof Error ? e.message : String(e)}`;
    return;
  }
  craftText = text;
  craftName = name;
  builder.leave();
  builder.loadText(text);
  await startScenario('fly');
  if (run) message = `Loaded ${name}.`;
}

// ---- buttons and text ----------------------------------------------------------------------

function syncButtons(): void {
  pauseBtn.disabled = run === null;
  pauseBtn.textContent = run && !run.playing ? 'Resume' : 'Pause';
  stepBtn.disabled = run === null || run.playing || replayDone(run);
  const hand = run !== null && (run.kind === 'fly' || run.scenario.plane?.keyboard != null) && run.player === null;
  for (const b of [tDownBtn, tUpBtn, tFullBtn, tCutBtn]) b.disabled = !hand;
  flyBtn.classList.toggle('on', run?.kind === 'fly' && run.player === null);
  rocketBtn.classList.toggle('on', run?.kind === 'rocket');
  roverBtn.classList.toggle('on', run?.kind === 'rover');
  mudBtn.classList.toggle('on', run?.kind === 'mud');
  raftBtn.classList.toggle('on', run?.kind === 'raft');
  breachBtn.disabled = run === null || run.player !== null || !run.scenario.breach;
  planeBtn.classList.toggle('on', run?.kind === 'plane');
  circuitBtn.classList.toggle('on', run?.kind === 'circuit');
  pullBtn.classList.toggle('on', run?.kind === 'pull');
  sleepBox.disabled = run === null || run.player !== null || run.scenario.flight.segmentOf === null;
  hopBtn.classList.toggle('on', run?.kind === 'hop');
  for (const [k, b] of collideBtns) b.classList.toggle('on', run?.kind === k);
  dropTankBtn.disabled = run === null || run.player !== null || !run.scenario.collide;
  for (const b of dropBtns) b.classList.toggle('on', run?.kind === 'drop' && Number(b.dataset.speed) === dropSpeed);
  syncScene();
}

/** The visual layer scene last picked (`fx-plane` or `fx-pull`), or empty: the same run is also the plane or the hard pull. */
let fxPick = '';

/** The scene list's value for what is on the page now: assembling, a replay (none), or the running scene. */
function sceneValue(): string {
  if (builder.building) return 'assemble';
  if (run === null || (run.player !== null && !run.scenario.recorded)) return '';
  switch (run.kind) {
    case 'drop':
      return `drop${dropSpeed}`;
    case 'plane':
    case 'pull':
      // A scene picked from the visual layer group stays there while it runs.
      return fxPick === `fx-${run.kind}` ? fxPick : run.kind;
    default:
      return run.kind;
  }
}

/**
 * Keeps the scene list, the line under it and the scene's own controls in step with the run (plan 011, phase 11.6):
 * Breach and Drop a tank show only in a scene that uses them, the spot and part lists only for the drop and part
 * scenes, and a short line says why a control is hidden or off.
 */
function syncScene(): void {
  const value = sceneValue();
  if (value !== '' && ![...sceneSel.options].some((o) => o.value === value)) {
    const o = new Option(`Drop at ${dropSpeed} m/s`, value);
    o.dataset.desc = `Drop the hopper to touch down at about ${dropSpeed} m/s.`;
    sceneSel.querySelector('optgroup[label="Drop tests"]')?.append(o);
  }
  sceneSel.value = value;
  sceneSel.dataset.picked = value; // test hook: what the list shows, in the DOM
  const first = sceneSel.options[0];
  if (first) first.textContent = run?.player ? 'Replaying a recording' : 'Pick a scene';
  const chosen = sceneSel.selectedOptions[0];
  sceneDescEl.textContent = value !== '' && chosen?.dataset.desc ? chosen.dataset.desc : run?.player ? `Replaying ${run.label}: a replay flies itself.` : 'Pick a scene and it starts.';
  syncMech();
  breachBtn.hidden = breachBtn.disabled;
  dropTankBtn.hidden = dropTankBtn.disabled;
  spotLabel.hidden = !value.startsWith('drop');
  partLabel.hidden = value !== 'part';
  const why: string[] = [];
  if (breachBtn.hidden) why.push('Breach: the raft only.');
  if (dropTankBtn.hidden) why.push('Drop a tank: the collision scenes only.');
  if (pauseBtn.disabled) why.push('Pause and Step: start a scene first.');
  else if (stepBtn.disabled) why.push(run && !run.playing ? 'Step: the replay has finished.' : 'Step: while paused.');
  sceneNoteEl.textContent = why.join(' ');
}

/** Shows the running mechanism scene's buttons (plan 014, 14.7); a press goes out with the next step. */
function syncMech(): void {
  const mech = run?.player === null ? run.scenario.mech : undefined;
  mechEl.hidden = !mech;
  const ids = (mech?.controls ?? []).map((c) => c.id).join();
  if (mechEl.dataset.ids === ids) return;
  mechEl.dataset.ids = ids;
  mechEl.replaceChildren(
    ...(mech?.controls ?? []).map((c) => {
      const b = document.createElement('button');
      b.textContent = c.label;
      b.title = c.title;
      b.dataset.mech = c.id;
      b.addEventListener('click', () => run?.mechAsk.push(c.id));
      return b;
    }),
  );
}

/** The scene list was changed: close the panel if it was open, then press the matching old button so the scene starts as it always did. */
function pickScene(value: string): void {
  if (value === 'assemble') {
    if (!builder.building) builder.open();
    syncButtons();
    return;
  }
  if (builder.isOpen) builder.close();
  fxPick = value.startsWith('fx-') ? value : '';
  const drop = /^drop(\d+)$/.exec(value);
  if (drop) {
    dropBtns.find((b) => b.dataset.speed === drop[1])?.click();
  } else if (value === 'part') {
    if (partSel.value === '') partSel.value = GALLERY_PARTS[0]!.type;
    partSel.dispatchEvent(new Event('change'));
  } else if (value === 'fx-plane' || value === 'fx-pull') {
    fxBox.checked = true;
    (value === 'fx-plane' ? planeBtn : pullBtn).click();
  } else if (value === 'warp' || isStabilityKind(value) || isSurfaceKind(value) || isScalePageKind(value) || isFlightKind(value) || isRocketKind(value) || isControlKind(value) || MECH_KINDS.some((k) => k === value) || SELF_KINDS.some((k) => k === value)) {
    void startScenario(value as ScenarioKind);
  } else {
    const kind = COLLIDE_KINDS.find((k) => k === value);
    const button = kind ? collideBtns.get(kind) : document.getElementById(value);
    if (button instanceof HTMLButtonElement) button.click();
  }
  syncScene();
}

const hex = (h: bigint): string => '0x' + h.toString(16).padStart(16, '0');

/** Sleeping, segments asleep, bodies and vessels, for the status line (empty for a craft with no segments). */
function stateText(r: Run): string {
  if (r.seg === null) return '';
  const c = modeCounts(r.modes);
  const bodies = r.bodies ? r.bodies.flags.filter((f) => (f & 1) !== 0).length : 0;
  const sleeping = r.sleeping === null ? 'sleeping per recording' : r.sleeping ? 'sleeping on' : 'sleeping off';
  const vessels = r.vesselCount > 1 ? ` · <span class="warn">${r.vesselCount} vessels</span>` : '';
  return `${sleeping} · ${c.asleep} asleep, ${c.live} live, ${c.rigid} rigid · ${bodies} bodies${vessels} · `;
}

function updateText(): void {
  saveBtn.disabled = !canSave();
  saveWorldBtn.disabled = run === null;
  if (!run) {
    readoutEl.textContent = '';
    statusEl.textContent = message || 'Pick a scenario.';
    plainEl.textContent = message || 'Pick a scenario.';
    return;
  }
  const r = run.read;
  const lines: string[] = [];
  const pk = run.scenario.plane?.keyboard;
  if (pk && !run.player) {
    const tenth = Math.round(pk.throttle * 10);
    lines.push(`throttle ${'█'.repeat(tenth)}${'░'.repeat(10 - tenth)} ${Math.round(pk.throttle * 100)}%`);
  } else if (run.kind === 'fly' && !run.player) {
    const pct = Math.round(run.wanted * 100);
    lines.push(`throttle ${'█'.repeat(Math.round(run.wanted * 10))}${'░'.repeat(10 - Math.round(run.wanted * 10))} ${pct}%`);
  } else if (run.scenario.script) {
    lines.push(`<span class="dim">${run.scenario.erosion ? 'scripted exhaust load' : 'scripted throttle'}</span>`);
  }
  // The Surface loads scene flies nothing: its own line (the load, what eroded, the debris) stands in for the flight numbers.
  if (run.scenario.erosion && run.scenario.line) lines.push(run.scenario.line());
  else lines.push(`altitude ${r.altitude.toFixed(1)} m · speed ${r.speed.toFixed(1)} m/s · climb ${r.climb.toFixed(1)} m/s`);
  if (run.flightWatch) lines.push(...run.flightWatch.text().split(' · ').filter((t) => !t.startsWith('speed ') && !t.startsWith('height ')));
  if (r.tilt !== null) lines.push(`tilt ${r.tilt.toFixed(0)}°`);
  if (r.lostLegs !== null) lines.push(r.lostLegs > 0 ? `<span class="warn">legs lost ${r.lostLegs} of ${r.legCount}</span>` : `legs lost 0 of ${r.legCount}`);
  if (run.scenario.fuel && run.fuel) {
    for (const [i, g] of run.scenario.fuel.tanks.entries()) {
      const f = run.fuel[i] ?? 0;
      lines.push(f <= 0 ? `<span class="warn">${gaugeText(g, f)} · empty</span>` : gaugeText(g, f));
    }
  }
  if (run.broken.size > 0) lines.push(`<span class="warn">${run.broken.size} beams broken</span>`);
  if (run.slow < 1) lines.push('<span class="warn">slow motion</span>');
  readoutEl.innerHTML = lines.join('\n');

  const p = run.player;
  const rateText = rateSel.options[rateSel.selectedIndex]!.text;
  const state = p
    ? p.done
      ? 'replay finished'
      : run.playing
        ? `replaying ${rateText} (${run.rate.toFixed(0)} steps/s)`
        : 'replay paused'
    : run.playing
      ? `running ${rateText}${run.slow < 1 ? ' slow-mo' : ''} (${run.rate.toFixed(0)} steps/s)`
      : 'paused';
  const check = p
    ? p.mismatch
      ? ` · DIFFERS at step ${p.mismatch.step}: expected 0x${p.mismatch.expected.toString(16).padStart(16, '0')}`
      : p.rejected > 0
        ? ` · the core refused ${p.rejected} recorded commands`
        : p.done
          ? ' · identical to the recording: every checkpoint and the final hash match'
          : ' · matching the recording so far'
    : '';
  const of = p ? ` of ${run.total} (${run.label})` : '';
  const pl = run.scenario.plane;
  let planeLine = '';
  if (pl && !run.player) {
    const st = planeStatus(run.view, pl.flight, pl.meter.n);
    const fs = flightState(st);
    planeLine =
      ` · airspeed ${st.airspeed.toFixed(1)} m/s · angle of attack ${st.alpha.toFixed(1)}° · dynamic pressure ${st.q.toFixed(0)} Pa · load ${st.load.toFixed(2)} g · ` +
      (st.flying === 0 || fs.includes('stall') ? `<span class="warn">${fs}</span>` : fs) +
      (st.vessels > 1 ? ` · <span class="warn">${st.vessels} vessels</span>` : '');
  }
  let waterLine = '';
  if (run.scenario.sea) {
    const n = run.craft.compartments?.length ?? 0;
    const fl: string[] = [];
    for (let i = 0; i < n; i++) fl.push(`${Math.round((run.flooded[i] ?? 0) * 100)}%`);
    waterLine = ` · flooded ${fl.join(' ')} · drag capped ${run.dragCapped}`;
  }
  if (run.scenario.collide) {
    const n = run.pairs ? run.pairs.kind.length : 0;
    waterLine += ` · ${contactsBox.checked ? `${n} contact pairs` : 'contacts hidden'}` + (run.dropped > 0 ? ` · ${run.dropped} tanks dropped` : '');
  }
  if (run.self) waterLine += ` · self-collision ${run.scenario.self ? 'on' : 'off'}: ${run.self.pairs} self pairs, ${run.self.active} active nodes, impulse ${run.self.impulse.toFixed(1)} N·s`;
  const what = builder.building ? 'assembling' : run.kind === 'part' ? `part ${partSel.value}` : run.kind === 'drop' ? `drop ${dropSpeed} m/s at ${currentSpot().name}` : run.kind;
  const warpText = run.playing ? warpLine(askedRate(rateSel.value), run.pace, run.rate, run.cpuBound, burstCap > 0 ? burstCap : run.cost.cap) : '';
  const plainState = builder.building ? 'assembling' : p ? (p.done ? 'replay finished' : run.playing ? 'replaying' : 'replay paused') : run.playing ? (run.slow < 1 ? 'running in slow motion' : 'running') : 'paused';
  const plainVerdict = p
    ? p.mismatch
      ? ` · <span class="warn">differs from the recording at step ${p.mismatch.step}</span>`
      : p.rejected > 0
        ? ' · <span class="warn">some recorded commands were refused</span>'
        : p.done
          ? ' · replay matches the recording'
          : ' · matching the recording so far'
    : '';
  plainEl.innerHTML =
    `<b>${plainState}</b>${warpText ? ` (${warpText})` : ''}, step ${run.step}${p ? ` of ${run.total}` : ''}${plainVerdict}${simQuiet ? ` · <span class="quiet">${simQuiet}</span>` : ''}` + (message ? `
${esc(message)}` : '');
  if (run.scenario.warp) waterLine += run.scenario.warp.line();
  if (run.scenario.line) waterLine += run.scenario.line();
  if (run.scenario.counts) {
    waterLine += ` · ${run.scenario.counts}`;
    if (run.scenario.teleport) {
      const o = renderOrigin.origin;
      waterLine += ` · render origin ${jitterBox.checked ? 'off (old f32 jitter)' : `at ${(o[0] / 1000).toFixed(1)} km`} · teleports ${jumps}`;
    }
  }
  statusEl.innerHTML =
    `<b>${state}</b>${warpText ? ` · <span class="warn" id="warp-line">${warpText}</span>` : ''} · ${p ? 'replay' : what} · step ${run.step}${of} (${(run.step * STEP_SECONDS).toFixed(2)} s)${planeLine}${run.flightWatch ? ` · ${run.flightWatch.text()}` : ''}${waterLine} · ${run.substeps} substeps · ` +
    (run.coreSteps > 0 ? `core ${(run.coreMs / run.coreSteps).toFixed(2)} ms/step (worst ${run.coreMsMax.toFixed(2)}) · ` : '') +
    stateText(run) +
    (run.fx && run.fx.frames > 0 ? `effects ${(run.fx.ms / run.fx.frames).toFixed(3)} ms/frame (${run.fx.frames} frames) · ` : '') +
    `${run.nodeCount} nodes, ${run.beamCount} beams · hash ${hex(run.hash)} · ${rendererName} · ${simWhere}${check}` +
    (message ? `\n${message}` : '');
}

// ---- frame loop ----------------------------------------------------------------------------

let last = performance.now();

/** One frame's steps, then what follows them: the blend, and the stop the run was told to make. */
async function playFrame(r: Run, n: number, alpha: number): Promise<void> {
  await advance(r, n);
  if (run !== r) return;
  r.alpha = alpha;
  const reachedStop = stopAt >= 0 && !r.player && r.step >= stopAt;
  if (reachedStop) stopAt = -1;
  if ((r.until >= 0 && r.step >= r.until) || replayDone(r) || reachedStop) {
    r.playing = false;
    r.alpha = 1;
    syncButtons();
  }
}

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (run?.playing) {
    run.slow = slowBox.checked && run.scenario.slowMo !== false ? slowFactor(run.read.altitude, -run.read.climb, run.touchStep < 0 ? -1 : run.step - run.touchStep) : 1;
    const rd = run.read;
    // Dynamic pressure only where the scene has air (the plane kinds); a rocket flown without aero meets none.
    const q = run.scenario.plane ? 0.5 * airDensity(rd.altitude) * rd.speed * rd.speed : 0;
    const policyMax = warpPolicy({ touching: run.touching, q, altitude: rd.altitude, descent: -rd.climb });
    run.pace = warpPace(askedRate(rateSel.value), run.slow, policyMax);
    const cap = burstCap > 0 ? burstCap : run.cost.cap;
    const due = catchUp(run.owed, dt * run.pace.rate * 60, cap, run.pending);
    run.owed = due.owed;
    if (due.capped && !run.pending) run.cappedFrames++;
    if (!run.pending) {
      let n = due.n;
      const capped = due.capped;
      if (run.until >= 0) n = Math.min(n, run.until - run.step);
      if (stopAt >= 0 && !run.player) n = Math.min(n, Math.max(0, stopAt - run.step));
      if (run.player) n = Math.min(n, run.total - run.step);
      void playFrame(run, n, capped ? 1 : run.owed);
    }
    if (now - run.windowStart >= 1000) {
      run.rate = (run.windowSteps * 1000) / (now - run.windowStart);
      run.windowSteps = 0;
      run.windowStart = now;
      run.cost.close();
      run.cpuBound = run.cappedFrames > 0;
      run.cappedFrames = 0;
    }
  } else if (run) {
    run.slow = 1;
  }
  if (run) {
    drawRun(run);
    followCraft(run, dt);
  }
  keepRenderOrigin(run);
  controls.update();
  stage.render();
  updateText();
  requestAnimationFrame(frame);
}

// ---- start ---------------------------------------------------------------------------------

function syncLegend(): void {
  stateLegend.style.display = stateBox.checked ? 'block' : 'none';
  stressLegend.style.display = stateBox.checked ? 'none' : 'block';
}

/** Test hook: counts errors on the page so a headless run can say none happened. */
function countErrors(): void {
  const mark = (): void => document.documentElement.setAttribute('data-errors', String(Number(document.documentElement.getAttribute('data-errors') ?? '0') + 1));
  document.documentElement.setAttribute('data-errors', '0');
  window.addEventListener('error', mark);
  window.addEventListener('unhandledrejection', mark);
  const original = console.error.bind(console);
  console.error = (...a: unknown[]) => {
    mark();
    original(...a);
  };
}

async function main(): Promise<void> {
  countErrors();
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
  const wasm = await res.arrayBuffer();
  // The main-thread core only prepares scenes (the raft's surface); every run steps in the simulation.
  core = await Core.load(wasm);
  const started = await startPageSim(wasm, new URLSearchParams(location.search), { sim: new URL('../src/sim-worker.js', import.meta.url), pool: new URL('../src/pool-worker.js', import.meta.url) });
  sim = started.sim;
  simWhere = started.where;
  simQuiet = poolNote(started.where);
  const craftRes = await fetch('./hopper.craft.json');
  if (!craftRes.ok) throw new Error(`could not load hopper.craft.json (${craftRes.status})`);
  craftText = await craftRes.text();
  builder.loadText(craftText);

  rendererName = await stage.init();

  for (const [i, s] of spots.entries()) spotSel.add(new Option(s.name === 'pad' ? 'pad (flat)' : `rough: ${s.name}`, String(i)));
  for (const p of GALLERY_PARTS) partSel.add(new Option(p.type, p.type));
  partSel.add(new Option('— pick a part —', ''), 0);
  partSel.value = '';

  const params = new URLSearchParams(location.search);
  const sceneAsked = params.get('scene');
  // The picker's own names too: `fx-plane` and `fx-pull` start that scene with the visual layer on, `drop5` drops at 5 m/s, `assemble` opens the panel.
  const dropAsked = /^drop([1-9]\d*)$/.exec(sceneAsked ?? '');
  if (dropAsked) dropSpeed = Number(dropAsked[1]);
  const sceneParam = sceneAsked === 'fx-plane' ? 'plane' : sceneAsked === 'fx-pull' ? 'pull' : dropAsked ? 'drop' : sceneAsked;
  if (sceneAsked === 'fx-plane' || sceneAsked === 'fx-pull') fxPick = sceneAsked;
  const kind: ScenarioKind =
    sceneParam === 'hop' || sceneParam === 'drop' || sceneParam === 'part' || sceneParam === 'rocket' || sceneParam === 'rover' || sceneParam === 'mud' || sceneParam === 'raft' || sceneParam === 'plane' || sceneParam === 'circuit' || sceneParam === 'pull' || sceneParam === 'warp' ? sceneParam : sceneParam !== null && (isScalePageKind(sceneParam) || isStabilityKind(sceneParam) || isSurfaceKind(sceneParam)) ? sceneParam : FLIGHT_KINDS.find((k) => k === sceneParam) ?? ROCKET_KINDS.find((k) => k === sceneParam) ?? CONTROL_KINDS.find((k) => k === sceneParam) ?? MECH_KINDS.find((k) => k === sceneParam) ?? SELF_KINDS.find((k) => k === sceneParam) ?? COLLIDE_KINDS.find((k) => k === sceneParam) ?? 'fly';
  const rocketRes = await fetch('./tall-rocket.craft.json');
  if (rocketRes.ok) rocketText = await rocketRes.text();
  rocketBtn.disabled = rocketText === '';
  const planeRes = await fetch('./plane.craft.json');
  if (planeRes.ok) planeText = await planeRes.text();
  for (const b of [planeBtn, circuitBtn, pullBtn]) b.disabled = planeText === '';
  const raftRes = await fetch('./raft.craft.json');
  if (raftRes.ok) raftRaw = await raftRes.text();
  raftBtn.disabled = raftRaw === '';
  hopperRaw = craftText;
  const breachParam = params.get('breachat');
  if (breachParam !== null) breachAtParam = Math.max(0, Number(breachParam) | 0);
  groundParam = params.get('ground') ?? 'mud';
  if (params.get('sleep') === '0') sleepBox.checked = false;
  if (params.get('view') === 'state') stateBox.checked = true;
  if (params.get('arrows') === '1') arrowsBox.checked = true;
  if (params.get('fx') === '0') fxBox.checked = false;
  else if (sceneAsked === 'fx-plane' || sceneAsked === 'fx-pull') fxBox.checked = true;
  if (params.get('fxdebug') === '1') fxDebugBox.checked = true;
  if (params.get('contacts') === '1') contactsBox.checked = true;
  if (params.get('self') === '0') selfBox.checked = false;
  syncLegend();
  const speedParam = Number(params.get('drop'));
  if (speedParam > 0) dropSpeed = speedParam;
  const spotParam = params.get('spot');
  if (spotParam !== null && spots[Number(spotParam)]) spotSel.value = spotParam;
  const partParam = params.get('part');
  if (partParam !== null && GALLERY_PARTS.some((p) => p.type === partParam)) partSel.value = partParam;
  const steps = params.get('steps');
  // Test hook: more steps per frame, so a headless run with slow software rendering reaches its step.
  const burst = Number(params.get('burst'));
  if (burst > 0) burstCap = burst | 0;
  const press = /^([a-z]+)@(\d+)$/.exec(params.get('press') ?? '');
  if (press) pressAt = { id: press[1]!, step: Number(press[2]) };
  if (params.get('jitter') === '1') jitterBox.checked = true;
  const stop = params.get('stopat');
  if (stop !== null) stopAt = Math.max(0, Number(stop) | 0);
  if (params.get('beams') === '0') beamsBox.checked = false;
  if (params.get('panels') === '0') panelsBox.checked = false;
  if (params.get('stress') === '0') stressBox.checked = false;
  if (params.get('slow') === '0') slowBox.checked = false;
  if (params.get('policy') === 'off') warpPolicy = () => Infinity;
  if (params.get('follow') === '0') followBox.checked = false;
  const pace = params.get('pace');
  if (pace !== null && [...rateSel.options].some((o) => o.value === pace)) rateSel.value = pace;
  stage.showBeams = beamsBox.checked;
  stage.showNodes = nodesBox.checked;
  stage.showPanels = panelsBox.checked;
  stage.stressColours = stressBox.checked;

  flyBtn.addEventListener('click', () => void startScenario('fly'));
  hopBtn.addEventListener('click', () => void startScenario('hop', HOP_STEPS));
  rocketBtn.addEventListener('click', () => void startScenario('rocket'));
  roverBtn.addEventListener('click', () => void startScenario('rover'));
  mudBtn.addEventListener('click', () => void startScenario('mud', MUD_STEPS));
  raftBtn.addEventListener('click', () => void startScenario('raft', RAFT_PAGE_STEPS));
  breachBtn.addEventListener('click', () => {
    if (run && run.scenario.breach) run.breachAsk = true;
  });
  planeBtn.addEventListener('click', () => void startScenario('plane'));
  circuitBtn.addEventListener('click', () => void startScenario('circuit', CIRCUIT_STEPS));
  pullBtn.addEventListener('click', () => void startScenario('pull', PULL_STEPS));
  for (const [k, b] of collideBtns) b.addEventListener('click', () => void startScenario(k, COLLIDE_RUN[k]));
  contactsBox.addEventListener('change', () => run && void refresh(run));
  // Self-collision is part of a scene's setup: the toggle restarts a self-collision scene with the new setting.
  selfBox.addEventListener('change', () => {
    if (run && run.scenario.self !== undefined) void startScenario(run.kind);
  });
  jitterBox.addEventListener('change', () => keepRenderOrigin(run));
  dropTankBtn.addEventListener('click', askDropTank);
  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    cursor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  });
  arrowsBox.addEventListener('change', () => run && void refresh(run));
  fxDebugBox.addEventListener('change', () => run && drawRun(run));
  sleepBox.addEventListener('change', () => {
    if (run && run.player === null) run.sleepAsk = sleepBox.checked;
  });
  stateBox.addEventListener('change', () => {
    syncLegend();
    if (run) {
      refreshState(run);
      drawRun(run);
    }
  });
  for (const b of dropBtns) {
    b.addEventListener('click', () => {
      dropSpeed = Number(b.dataset.speed);
      void startScenario('drop');
    });
  }
  spotSel.addEventListener('change', () => run?.kind === 'drop' && void startScenario('drop'));
  partSel.addEventListener('change', () => partSel.value !== '' && void startScenario('part', 0));
  tDownBtn.addEventListener('click', () => pressThrottle('ArrowDown'));
  tUpBtn.addEventListener('click', () => pressThrottle('ArrowUp'));
  tFullBtn.addEventListener('click', () => pressThrottle('z'));
  tCutBtn.addEventListener('click', () => pressThrottle('x'));
  pauseBtn.addEventListener('click', () => run && setPaused(run.playing));
  stepBtn.addEventListener('click', singleStep);
  saveBtn.addEventListener('click', saveRecording);
  sampleBtn.addEventListener('click', () => void replaySample());
  saveWorldBtn.addEventListener('click', () => void saveWorld());
  loadWorldInput.addEventListener('change', () => {
    const file = loadWorldInput.files?.[0];
    loadWorldInput.value = '';
    if (file) void file.arrayBuffer().then((b) => loadWorld(new Uint8Array(b), file.name));
  });
  loadInput.addEventListener('change', () => {
    const file = loadInput.files?.[0];
    loadInput.value = '';
    if (file) void file.arrayBuffer().then((b) => openRecording(new Uint8Array(b), file.name));
  });
  saveCraftBtn.addEventListener('click', () => {
    const part = run?.kind === 'part';
    const built = builder.building ? builder.panel.text() : null;
    const size = download(built !== null ? 'built.craft.json' : part ? `${partSel.value}.craft.json` : craftName, built ?? (part ? galleryCraft(partSel.value) : craftText), 'application/json');
    message = `Saved the craft file (${size} bytes).`;
  });
  loadCraftInput.addEventListener('change', () => {
    const file = loadCraftInput.files?.[0];
    loadCraftInput.value = '';
    if (file) void file.text().then((t) => openCraft(t, file.name));
  });
  for (const [box, layer] of [
    [beamsBox, 'showBeams'],
    [nodesBox, 'showNodes'],
    [panelsBox, 'showPanels'],
  ] as const) {
    box.addEventListener('change', () => {
      stage[layer] = box.checked;
      stage.applyLayers();
      if (run) drawRun(run);
    });
  }
  stressBox.addEventListener('change', () => {
    stage.stressColours = stressBox.checked;
    if (run) drawRun(run);
  });
  resetViewBtn.addEventListener('click', resetView);
  $('build').addEventListener('click', () => {
    if (builder.isOpen) builder.close();
    else builder.open();
    syncButtons();
  });
  sceneSel.addEventListener('change', () => pickScene(sceneSel.value));
  window.addEventListener('resize', () => stage.resize());
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (run && !run.player && run.scenario.plane?.keyboard && isPlaneKey(e.key)) {
      run.scenario.plane.keyboard.down(e.key);
      e.preventDefault();
      return;
    }
    const shortcut = run && !run.player ? run.scenario.keys?.[e.key] : undefined;
    if (shortcut) {
      run!.mechAsk.push(shortcut());
      e.preventDefault();
      return;
    }
    if (e.key === ' ') {
      if (e.target instanceof HTMLButtonElement) return; // the button's own click does it
      e.preventDefault();
      if (run) setPaused(run.playing);
    } else if (e.key === '.') singleStep();
    else if (e.key === 'd') askDropTank();
    else if (e.key === 'r') void startScenario(lastStart.kind, lastStart.until);
    else if (pressThrottle(e.key)) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => run?.scenario.plane?.keyboard?.up(e.key));
  window.addEventListener('blur', () => run?.scenario.plane?.keyboard?.release());

  stage.resize();
  const buildParam = params.get('build');
  // Test hooks: where a free port's marker is on the page, so a headless browser can click it; and a
  // step a live run pauses at once more (the address's `stopat`, again), so a demo can run a loaded world to a set step.
  (window as unknown as { __ribcage: unknown }).__ribcage = {
    markerScreenPosition: (name: string) => builder.markerAt(name),
    stopAt: (step: number) => {
      stopAt = Math.max(0, step | 0);
    },
    subject: () => (run ? subjectOf(run) : null),
  };
  if (buildParam !== null || sceneAsked === 'assemble') {
    builder.open();
    if (buildParam === 'hopper') void builder.demo();
    syncButtons();
  } else if (params.get('replay') === 'sample') await replaySample(steps === null ? -1 : Math.max(0, Number(steps) | 0));
  else {
    const until = steps !== null ? Math.max(0, Number(steps) | 0) : kind === 'hop' ? HOP_STEPS : kind === 'part' ? 0 : kind === 'circuit' ? CIRCUIT_STEPS : kind === 'pull' ? PULL_STEPS : kind === 'mud' ? MUD_STEPS : kind in COLLIDE_RUN ? COLLIDE_RUN[kind as CollideKind] : -1;
    if (kind === 'part' && partSel.value === '') partSel.value = GALLERY_PARTS[0]!.type;
    await startScenario(kind, until);
    // Test hook: run straight to the step in one go (no frames), so a headless run with slow software rendering gets there.
    if (params.get('jump') === '1' && run && until > 0) {
      await advance(run, until - run.step);
      drawRun(run);
      if (run.scenario.chase) {
        // The chase camera glides frame by frame; after a jump it stands where it wants to be at once.
        const v = chaseOf(run, run.snap.positions);
        camera.position.set(v.eye[0], v.eye[1], v.eye[2]);
        controls.target.set(v.look[0], v.look[1], v.look[2]);
      } else if (followBox.checked) {
        // The follow camera glides too: carry it with the craft, keeping the view's offset.
        const c = craftCentre(run.craft, run.snap.positions, run.rootNodes);
        const t = controls.target;
        camera.position.set(camera.position.x + c[0] - t.x, camera.position.y + c[1] - t.y, camera.position.z + c[2] - t.z);
        t.set(c[0], c[1], c[2]);
      }
      updateText();
    }
  }
  requestAnimationFrame(frame);
}

main().catch((e: unknown) => {
  statusEl.textContent = `could not start: ${String(e)}`;
  plainEl.textContent = `could not start: ${String(e)}`;
  console.error(e);
});
