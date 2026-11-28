/**
 * Purpose: the 3D page: the tower on its plain and the bridge over its valley, drawn with Three.js
 * from the core's render buffers, with an orbit camera, a scene picker, Run and Stop.
 * Value: the first place the milestone 3 scenes can be seen; it drives the world only through the
 * same calls as the headless tests (commands in, step, render data out), so what it shows is what
 * the tests check.
 *
 * Drawing only reads. The core steps at a fixed 60 Hz from the page's clock and never sees a frame
 * time. `?scene=bridge&steps=300` starts that scene paused after exactly that many steps, so the
 * hash on screen can be compared with the one Node computes for the same steps.
 *
 * A plain visit shows the standing scene, paused at step 0, with a Start button (plan 011, 11.5).
 * An address with `autostart=1`, `steps`, `stopat` or `action` plays on load, as the tests and the
 * recordings expect; `?scene=...&autostart=1` is the standard address for a run that starts by itself.
 */

import { BoxGeometry, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three/webgpu';
import { CommandBatch } from '../src/commands.ts';
import { locateTruck, STANDARD_TRUCK, STEP_SECONDS, type Truck } from '../src/design.ts';
import { bridgePanels, DECK_SLAB_TOP, towerPanels, type PanelSet } from '../src/panels3d.ts';
import { lerpPositions, pickNode } from '../src/render3d.ts';
import { decodeRecording, encodeRecording, ListPlayer, ListRecorder, type Recording } from '../src/recording.ts';
import {
  ACTION_START_STEP,
  buildBridge3,
  buildTower,
  HEAVY_TRUCK,
  newRides,
  type BridgeRides,
  identifyScene,
  liveBridgeCommands,
  liveTowerCommands,
  MEMBER,
  STANDARD_BRIDGE3,
  STANDARD_TOWER,
  type ActionKind,
  type ArmedAction,
  type BridgeLayout3,
  type TowerLayout,
} from '../src/scenes3d.ts';
import { heightAt } from '../src/terrain.ts';
import type { SimClient } from '../src/sim-client.ts';
import { startPageSim } from '../src/sim-page.ts';
import type { Snapshot } from '../src/world.ts';
import { esc, poolNote, rememberDetails } from './status.ts';
import { Stage } from './stage3d.ts';

type SceneName = 'tower' | 'bridge';

const MAX_STEPS_PER_FRAME = 8;

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

const canvas = $<HTMLCanvasElement>('view');
const statusEl = $('status');
const plainEl = $('plain');
rememberDetails('terrain');
const sceneSel = $<HTMLSelectElement>('scene');
const runBtn = $<HTMLButtonElement>('run');
const stopBtn = $<HTMLButtonElement>('stop');
const nodesBox = $<HTMLInputElement>('nodes');
const beamsBox = $<HTMLInputElement>('beams');
const panelsBox = $<HTMLInputElement>('panels');
const resetViewBtn = $<HTMLButtonElement>('reset-view');
const pauseBtn = $<HTMLButtonElement>('pause');
const stepBtn = $<HTMLButtonElement>('step');
const speedSel = $<HTMLSelectElement>('speed');
const knockBtn = $<HTMLButtonElement>('knock');
const knockHint = $('knock-hint');
const whyRun = $('why-run');
const whyTime = $('why-time');
const whyAction = $('why-action');
const whySave = $('why-save');
const removeBtn = $<HTMLButtonElement>('remove');
const overloadBtn = $<HTMLButtonElement>('overload');
const saveBtn = $<HTMLButtonElement>('save');
const loadInput = $<HTMLInputElement>('load');
const sampleBtn = $<HTMLButtonElement>('sample');

/** Radius of the sphere a click picks a node with, metres (the drawn node is smaller and hard to hit). */
const PICK_RADIUS = 0.5;

interface Run {
  sim: SimClient;
  nodeCount: number;
  beamCount: number;
  /** The state hash after the last step. */
  hash: bigint;
  /** True while a frame is out: the next is sent when it has come back. */
  pending: boolean;
  /** Node positions (f64) after the last step: what the bridge's truck reads. */
  pos: Float64Array;
  scene: SceneName;
  layout: TowerLayout | BridgeLayout3;
  step: number;
  playing: boolean;
  /** Fractional steps owed by the clock. */
  owed: number;
  /** Stop playing after this many steps (the `?steps=` hook), or -1. */
  until: number;
  substeps: number;
  /** The render buffer after the last step, and the one before it (drawing blends the two). */
  snap: Snapshot;
  prev: Float32Array;
  /** How far between `prev` and `snap` the drawing is, 0 to 1. */
  alpha: number;
  /** What is drawn now: `prev` and `snap` blended. */
  drawn: Float32Array;
  /** The action that was started on this run, if any. */
  armed: ArmedAction | null;
  /** Whether each truck has lost its footing (the deck sank under it), and where. */
  rides: BridgeRides;
  /** A live run is recorded as it goes; a replay has a player instead. */
  recorder: ListRecorder | null;
  player: ListPlayer | null;
  /** What a replay is of (shown in the status line), and the steps it has. */
  label: string;
  total: number;
  /** Steps taken in the current one-second window, and the rate measured over the last one. */
  windowSteps: number;
  windowStart: number;
  rate: number;
  /** Wall time spent in the core's commands and step (not drawing): sum and worst, milliseconds, over `coreSteps` steps. */
  coreMs: number;
  coreMsMax: number;
  coreSteps: number;
}

// ---- Three.js scene ------------------------------------------------------------------------

// WebGPU where the browser has it, WebGL 2 otherwise; `?webgl=1` forces the fallback for checking it.
const stage = new Stage(canvas, new URLSearchParams(location.search).get('webgl') === '1');
const { scene, camera, controls } = stage;

/** Where the camera starts for each scene: position and look-at target. */
const VIEWS: Record<SceneName, { from: [number, number, number]; to: [number, number, number] }> = {
  tower: { from: [22, 14, 26], to: [0, 8, 0] },
  bridge: { from: [34, 14, 30], to: [12, -1, 0] },
};

/** The bridge's truck: a box on the deck (the heavy one is bigger and red). Drawing only. */
const truckMesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0xe8b24a, roughness: 0.6 }));
truckMesh.visible = false;
scene.add(truckMesh);
const TRUCK_SIZE = { light: [2.4, 1.1, 1.5], heavy: [4.2, 1.9, 2.2] } as const;
/** The node a knock would hit, shown while aiming. */
const aimMesh = new Mesh(new SphereGeometry(PICK_RADIUS, 16, 12), new MeshStandardMaterial({ color: 0xff9a3c, transparent: true, opacity: 0.55, roughness: 0.4 }));
aimMesh.visible = false;
scene.add(aimMesh);
/** True while the next click on a node knocks it. */
let aiming = false;
/** What each action is called on the plain line. */
const ACTION_WORDS: Record<ActionKind, string> = { knock: 'knock', removeColumn: 'column removed', overload: 'overload' };
let sim: SimClient;
/** Where the simulation runs and how big its pool is, for the status line. */
let simWhere = '';
/** The quiet note for the plain line when the simulation is not running the way it was asked to (empty otherwise). */
let simQuiet = '';
/** Bumped by each start, so a start that was overtaken drops what it was waiting for. */
let startGen = 0;
let run: Run | null = null;
let message = '';
/** The last live run's recording, kept after Stop so it can still be saved. */
let lastRecording: Recording | null = null;
let rendererName = '';

// ---- skinned panels ------------------------------------------------------------------------

/** The panel sets are fixed per scene; built once each. */
const panelSets: Partial<Record<SceneName, PanelSet>> = {};
function panelsFor(name: SceneName): PanelSet {
  return (panelSets[name] ??= name === 'tower' ? towerPanels(STANDARD_TOWER) : bridgePanels(STANDARD_BRIDGE3));
}

/** Draws the run's current picture: the two last render buffers blended, the truck, the aim marker. */
function drawRun(r: Run): void {
  let positions = r.snap.positions;
  if (r.playing && r.alpha < 1) {
    lerpPositions(r.prev, r.snap.positions, r.alpha, r.drawn);
    positions = r.drawn;
  }
  stage.drawSnapshot(r.snap, positions);
  stage.drawPanels(positions);
  drawTruck(r, positions);
}

/** The truck sits on the deck at the time the drawing is at (the last applied step, plus how far into the next). */
function drawTruck(r: Run, positions: Float32Array): void {
  truckMesh.visible = false;
  // A replay carries the truck as forces in its commands; which truck it was is not in the file.
  if (r.scene !== 'bridge' || r.player) return;
  const layout = r.layout as BridgeLayout3;
  const heavy = r.armed?.kind === 'overload' && r.step > r.armed.start;
  const truck: Truck = heavy ? HEAVY_TRUCK : STANDARD_TRUCK;
  const t0 = r.step - 1 + (r.playing ? r.alpha : 1) - (heavy ? r.armed!.start : 0);
  if (t0 < 0) return;
  const [fx, fy, fz] = heavy ? TRUCK_SIZE.heavy : TRUCK_SIZE.light;
  const fell = (heavy ? r.rides.heavy : r.rides.light).fell;
  if (fell && t0 >= fell.k) {
    // The deck sank under it: it drops from where it was, and rests on the ground below.
    const secs = (t0 - fell.k) * STEP_SECONDS;
    const ground = heightAt(layout.terrain, fell.x, fell.z) + fy / 2;
    truckMesh.scale.set(fx, fy, fz);
    truckMesh.position.set(fell.x, Math.max(fell.y + DECK_SLAB_TOP + fy / 2 - 0.5 * 9.81 * secs * secs, ground), fell.z);
    (truckMesh.material as MeshStandardMaterial).color.setHex(heavy ? 0xd9523e : 0xe8b24a);
    truckMesh.visible = true;
    return;
  }
  const at = locateTruck(layout.rail, truck, t0);
  if (at === null) return;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let s = 0; s < 2; s++) {
    const a = layout.deck(s, at.bay) * 3;
    const b = layout.deck(s, at.bay + 1) * 3;
    x += (positions[a]! * (1 - at.t) + positions[b]! * at.t) / 2;
    y += (positions[a + 1]! * (1 - at.t) + positions[b + 1]! * at.t) / 2;
    z += (positions[a + 2]! * (1 - at.t) + positions[b + 2]! * at.t) / 2;
  }
  const [sx, sy, sz] = heavy ? TRUCK_SIZE.heavy : TRUCK_SIZE.light;
  truckMesh.scale.set(sx, sy, sz);
  truckMesh.position.set(x, y + DECK_SLAB_TOP + sy / 2, z);
  (truckMesh.material as MeshStandardMaterial).color.setHex(heavy ? 0xd9523e : 0xe8b24a);
  truckMesh.visible = true;
}

function resetView(): void {
  const v = VIEWS[(run?.scene ?? (sceneSel.value as SceneName))];
  camera.position.set(...v.from);
  controls.target.set(...v.to);
  controls.update();
}

// ---- running -------------------------------------------------------------------------------

/** `autoplay` false shows the standing scene paused at step 0; Start (or Pause/Step after it) takes it from there. */
async function startRun(name: SceneName, until = -1, action: ActionKind | null = null, autoplay = true): Promise<void> {
  stopRun();
  setAiming(false);
  const g = ++startGen;
  const batch = new CommandBatch();
  const layout = name === 'tower' ? buildTower(batch, STANDARD_TOWER) : buildBridge3(batch, STANDARD_BRIDGE3);
  const recorder = new ListRecorder();
  recorder.setup(batch.bytes);
  const opened = await openRun(g, name, layout, batch.bytes, recorder, null, '', 0, until, action, autoplay);
  if (!opened && g === startGen) syncButtons();
}

/** Resets the simulation, applies the setup and gathers the first picture; then the run exists. */
async function openRun(
  g: number,
  name: SceneName,
  layout: TowerLayout | BridgeLayout3,
  setup: Uint8Array,
  recorder: ListRecorder | null,
  player: ListPlayer | null,
  label: string,
  total: number,
  until: number,
  action: ActionKind | null,
  autoplay = true,
): Promise<boolean> {
  try {
    await sim.reset();
    const res = setup.byteLength > 0 ? await sim.apply(setup) : { rejected: 0 };
    if (g !== startGen) return false;
    if (res.rejected > 0) {
      message = player ? `The core refused ${res.rejected} of the recorded setup commands.` : `The core refused ${res.rejected} of the commands; the scene was not started.`;
      return false;
    }
    const first = (await sim.reads([['nodeCount'], ['beamCount'], ['stateHash'], ['snapshot'], ['positions']])) as unknown[];
    if (g !== startGen) return false;
    const snap = first[3] as Snapshot;
    stage.showTerrain(layout.terrain);
    stage.makeInstances(layout.nodeCount, layout.beamCount, MEMBER.radius);
    stage.makePanels(panelsFor(name), layout.nodeCount);
    run = {
      sim,
      nodeCount: first[0] as number,
      beamCount: first[1] as number,
      hash: first[2] as bigint,
      pending: false,
      pos: (first[4] as Float64Array).slice(),
      scene: name,
      layout,
      step: 0,
      playing: autoplay && until !== 0,
      owed: 0,
      until,
      substeps: 0,
      snap,
      prev: snap.positions,
      alpha: 1,
      drawn: new Float32Array(snap.positions.length),
      // `?action=` starts an action at the standard step, which is exactly the headless action.
      armed: action === null ? null : { kind: action, start: ACTION_START_STEP },
      rides: newRides(),
      recorder,
      player,
      label,
      total,
      windowSteps: 0,
      windowStart: performance.now(),
      rate: 0,
      coreMs: 0,
      coreMsMax: 0,
      coreSteps: 0,
    };
    message = '';
    drawRun(run);
    resetView();
    syncButtons();
    return true;
  } catch (e) {
    if (g === startGen) message = `The simulation could not start: ${e instanceof Error ? e.message : String(e)}`;
    return false;
  }
}

/** Replays a recording on a fresh world of the scene it was made on, starting to play at once (or paused after `until` steps). */
async function startReplay(rec: Recording, label: string, until = -1): Promise<void> {
  const found = identifyScene(rec.lists[0]!);
  if (found === null) {
    message = `Could not open ${label}: its setup is not the standard tower or bridge, so there is nothing to draw it on.`;
    return;
  }
  stopRun();
  setAiming(false);
  const g = ++startGen;
  const player = new ListPlayer(rec);
  sceneSel.value = found.scene;
  const opened = await openRun(g, found.scene, found.layout, player.setup, null, player, label, rec.steps, until, null, true);
  if (!opened && g === startGen) syncButtons();
}

function stopRun(): void {
  ++startGen;
  if (run?.recorder && run.recorder.steps > 0) lastRecording = run.recorder.finish();
  run = null;
  syncButtons();
}

/** The command lists of the next `k` steps of a live run: the bridge's truck and an armed action. */
function commandLists(r: Run, k: number): Uint8Array[] {
  const lists: Uint8Array[] = [];
  for (let i = 0; i < k; i++) {
    const batch = new CommandBatch();
    if (r.scene === 'bridge') liveBridgeCommands(batch, r.layout as BridgeLayout3, r.armed, r.step + i, STANDARD_TRUCK, r.rides, r.pos);
    else liveTowerCommands(batch, r.layout as TowerLayout, r.armed, r.step + i);
    lists.push(batch.bytes.slice());
  }
  return lists;
}

/** True once a replay has fed the last list; it then holds still. */
function replayDone(r: Run): boolean {
  return r.player?.done ?? false;
}

/** One call to the simulation: `k` steps and the pictures around them. */
async function sendFrame(r: Run, k: number): Promise<void> {
  const lists = r.player ? r.player.next(k) : commandLists(r, k);
  if (lists.length === 0) return;
  const blend = lists.length > 1;
  const res = await r.sim.frame({
    lists,
    start: r.step,
    every: r.recorder?.interval ?? r.player!.interval,
    before: blend ? [['snapshot']] : undefined,
    after: [['snapshot'], ['positions'], ['nodeCount'], ['beamCount']],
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
  // `prev` is the picture before the last step; a frame of one step blends from the last frame's.
  r.prev = blend ? (res.before![0] as Snapshot).positions : r.snap.positions;
  const after = res.after!;
  r.snap = after[0] as Snapshot;
  r.pos = (after[1] as Float64Array).slice();
  r.nodeCount = after[2] as number;
  r.beamCount = after[3] as number;
}

/**
 * Takes `n` steps and refreshes the two buffers drawing blends. One call out at a time. The bridge
 * reads where its deck is each step (the truck rides on it), so it sends one step per call; the
 * others send all `n` in one.
 */
async function advance(r: Run, n: number): Promise<void> {
  if (n <= 0 || r.pending) return;
  r.pending = true;
  const t0 = performance.now();
  try {
    const closed = r.scene === 'bridge' && r.player === null;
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
  if (!paused && replayDone(run)) return; // nothing left to play
  run.playing = !paused;
  run.owed = 0;
  run.until = -1;
  run.alpha = 1;
  drawRun(run);
  syncButtons();
}

function singleStep(): void {
  if (!run || run.playing || run.pending || replayDone(run)) return;
  run.until = -1;
  const r = run;
  void advance(r, 1).then(() => {
    r.alpha = 1;
    if (run === r) drawRun(r);
  });
}

/** Starts an action on the run, at the step it is on. */
function arm(kind: ActionKind, aim?: ArmedAction['aim']): void {
  if (!run || run.armed) return;
  run.armed = aim ? { kind, start: run.step, aim } : { kind, start: run.step };
  message = `${kind === 'knock' ? 'knock' : kind === 'removeColumn' ? 'column removed' : 'overload'} at step ${run.step}`;
  setAiming(false);
  syncButtons();
}

function setAiming(on: boolean): void {
  aiming = on && run !== null && run.armed === null;
  aimMesh.visible = false;
  knockBtn.textContent = aiming ? 'Knock: click a node' : 'Knock…';
  knockHint.textContent = aiming ? 'Click a node to push it. Esc cancels.' : 'Then click a node.';
  canvas.style.cursor = aiming ? 'crosshair' : '';
}

/** What Save would write: the live run so far, or the last one after Stop; never a replay. */
function currentRecording(): Recording | null {
  if (run?.recorder) return run.recorder.steps > 0 ? run.recorder.finish() : null;
  return run ? null : lastRecording;
}

function saveRecording(): void {
  const rec = currentRecording();
  if (!rec) return;
  const blob = new Blob([encodeRecording(rec) as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ribcage-3d-${rec.steps}-steps.rcrd`;
  a.click();
  URL.revokeObjectURL(a.href);
  message = `Saved ${rec.steps} steps (${blob.size} bytes).`;
}

async function openRecording(bytes: Uint8Array, label: string, until = -1): Promise<void> {
  try {
    await startReplay(decodeRecording(bytes), label, until);
  } catch (e) {
    message = `Could not open ${label}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function replaySample(until = -1): Promise<void> {
  const res = await fetch('./tower-collapse.rcrd');
  if (!res.ok) {
    message = `could not load the sample recording (${res.status})`;
    return;
  }
  await openRecording(new Uint8Array(await res.arrayBuffer()), 'sample: tower collapse', until);
}

/** Save needs steps to save; checked without copying the recording. */
function canSave(): boolean {
  return run ? run.recorder !== null && run.recorder.steps > 0 : lastRecording !== null;
}

/** Start is the first press on a standing scene; after that it restarts the run. */
function atStart(): boolean {
  return run !== null && !run.playing && run.step === 0 && run.player === null;
}

/** Sets a reason line only when it changed (the frame loop calls this often). */
function setWhy(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function syncButtons(): void {
  runBtn.textContent = run === null || atStart() ? 'Start' : 'Restart';
  stopBtn.disabled = run === null;
  pauseBtn.disabled = run === null || atStart();
  pauseBtn.textContent = run && !run.playing && !atStart() ? 'Resume' : 'Pause';
  stepBtn.disabled = run === null || run.playing || replayDone(run);
  const free = run !== null && run.armed === null && run.player === null;
  knockBtn.disabled = !free;
  removeBtn.disabled = !free;
  overloadBtn.disabled = !free;
  setWhy(whyRun, run === null ? 'Stop is off: nothing is running.' : '');
  const time: string[] = [];
  if (run === null) time.push('Start first.');
  else if (atStart()) time.push('Pause is off until Start; Step runs one step.');
  else {
    if (run.playing) time.push('Pause to step.');
    if (replayDone(run)) time.push('The replay is finished.');
  }
  setWhy(whyTime, time.join(' '));
  setWhy(
    whyAction,
    run === null
      ? 'Start first.'
      : run.player
        ? 'Off in a replay: Stop, then Start, to run live.'
        : run.armed
          ? `Queued for step ${run.armed.start}: it fires when the run gets there.`
          : '',
  );
}

// ---- picking -------------------------------------------------------------------------------

const ndc = new Vector3();
const rayOrigin = new Vector3();
const rayDir = new Vector3();

/** The node under the pointer (client coordinates), or -1. */
function nodeAt(clientX: number, clientY: number): number {
  if (!run) return -1;
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1, 0.5);
  camera.updateMatrixWorld();
  ndc.unproject(camera);
  rayOrigin.copy(camera.position);
  rayDir.copy(ndc).sub(rayOrigin).normalize();
  const positions = run.playing && run.alpha < 1 ? run.drawn : run.snap.positions;
  return pickNode(positions, run.snap.nodeFlags, PICK_RADIUS, rayOrigin.x, rayOrigin.y, rayOrigin.z, rayDir.x, rayDir.y, rayDir.z);
}

/** Knocks the node that was clicked, away from the camera along the ground. */
function knockNode(node: number): void {
  const look = camera.getWorldDirection(rayDir);
  const len = Math.hypot(look.x, look.z);
  // Straight down or up has no ground direction: fall back to +x.
  const dx = len > 1e-6 ? look.x / len : 1;
  const dz = len > 1e-6 ? look.z / len : 0;
  arm('knock', { node, dx, dz });
}

let downAt: { x: number; y: number } | null = null;

function onPointerDown(e: PointerEvent): void {
  downAt = { x: e.clientX, y: e.clientY };
}

/** A press and release within a few pixels is a click; a longer drag was the camera's. */
function onPointerUp(e: PointerEvent): void {
  const d = downAt;
  downAt = null;
  if (!aiming || !d || e.button !== 0) return;
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
  const node = nodeAt(e.clientX, e.clientY);
  if (node >= 0) knockNode(node);
  else message = 'No node there: click on a joint.';
}

function onPointerMove(e: PointerEvent): void {
  if (!aiming || !run) return;
  const node = nodeAt(e.clientX, e.clientY);
  if (node < 0) {
    aimMesh.visible = false;
    return;
  }
  const p = run.playing && run.alpha < 1 ? run.drawn : run.snap.positions;
  aimMesh.position.set(p[node * 3]!, p[node * 3 + 1]!, p[node * 3 + 2]!);
  aimMesh.visible = true;
}

// ---- frame loop ----------------------------------------------------------------------------

let last = performance.now();

function updateText(): void {
  saveBtn.disabled = !canSave();
  setWhy(whySave, canSave() ? '' : run?.player ? 'A replay is not saved.' : 'Nothing recorded yet.');
  if (!run) {
    statusEl.textContent = message || 'Press Start to stand the scene.';
    plainEl.textContent = message || 'Press Start to stand the scene.';
    return;
  }
  const secs = (run.step * STEP_SECONDS).toFixed(2);
  const hash = '0x' + run.hash.toString(16).padStart(16, '0');
  const p = run.player;
  const speedText = speedSel.options[speedSel.selectedIndex]!.text;
  const state = p
    ? p.done
      ? 'replay finished'
      : run.playing
        ? `replaying ${speedText} (${run.rate.toFixed(0)} steps/s)`
        : 'replay paused'
    : run.playing
      ? `running ${speedText} (${run.rate.toFixed(0)} steps/s)`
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
  const action = run.armed ? ` · ${run.armed.kind}${run.armed.aim ? ' (aimed)' : ''} from step ${run.armed.start}` : '';
  const plainState = p ? (p.done ? 'replay finished' : run.playing ? 'replaying' : 'replay paused') : run.playing ? 'running' : 'paused';
  const plainAction = run.armed ? ` · ${ACTION_WORDS[run.armed.kind]} from step ${run.armed.start}` : '';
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
    `<b>${plainState}</b>, step ${run.step}${p ? ` of ${run.total}` : ''}${plainAction}${plainVerdict}${simQuiet ? ` · <span class="quiet">${simQuiet}</span>` : ''}` +
    (aiming ? '\nKnock: click a node to push it away from the camera. Esc cancels.' : message ? `\n${esc(message)}` : '');
  statusEl.innerHTML =
    `<b>${state}</b> · ${run.scene}${action} · step ${run.step}${of} (${secs} s) · ${run.substeps} substeps · ` +
    (run.coreSteps > 0 ? `core ${(run.coreMs / run.coreSteps).toFixed(2)} ms/step (worst ${run.coreMsMax.toFixed(2)}) · ` : '') +
    `${run.nodeCount} nodes, ${run.beamCount} beams · hash ${hash} · ${rendererName} · ${simWhere}${check}` +
    (aiming ? '\nKnock: click a node to push it away from the camera. Esc cancels.' : message ? `\n${message}` : '');
}

/** The `?stopat=N` hook: pause once, exactly at step N, whatever Pause did before (for a repeatable demo). -1 for none. */
let stopAt = -1;

/** One page frame's steps, then what follows them: the blend, and stopping at the end or at a stop step. */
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
    run.owed += dt * Number(speedSel.value) * 60;
    if (run.pending) run.owed = Math.min(run.owed, MAX_STEPS_PER_FRAME);
    else {
      let n = Math.min(MAX_STEPS_PER_FRAME, Math.floor(run.owed));
      run.owed = n === MAX_STEPS_PER_FRAME ? 0 : run.owed - n;
      const capped = n === MAX_STEPS_PER_FRAME;
      if (run.until >= 0) n = Math.min(n, run.until - run.step);
      if (stopAt >= 0 && !run.player) n = Math.min(n, Math.max(0, stopAt - run.step));
      if (run.player) n = Math.min(n, run.total - run.step);
      void playFrame(run, n, capped ? 1 : run.owed);
    }
    if (now - run.windowStart >= 1000) {
      run.rate = (run.windowSteps * 1000) / (now - run.windowStart);
      run.windowSteps = 0;
      run.windowStart = now;
    }
  }
  if (run) drawRun(run);
  controls.update();
  stage.render();
  updateText();
  requestAnimationFrame(frame);
}

// ---- start ---------------------------------------------------------------------------------

async function main(): Promise<void> {
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
  const wasm = await res.arrayBuffer();
  const started = await startPageSim(wasm, new URLSearchParams(location.search), { sim: new URL('../src/sim-worker.js', import.meta.url), pool: new URL('../src/pool-worker.js', import.meta.url) });
  sim = started.sim;
  simWhere = started.where;
  simQuiet = poolNote(started.where);

  rendererName = await stage.init();

  const params = new URLSearchParams(location.search);
  const wanted = params.get('scene');
  if (wanted === 'tower' || wanted === 'bridge') sceneSel.value = wanted;
  const steps = params.get('steps');
  const until = steps === null ? -1 : Math.max(0, Number(steps) | 0);

  const stop = params.get('stopat');
  if (stop !== null) stopAt = Math.max(0, Number(stop) | 0);
  const actionParam = params.get('action');
  const action: ActionKind | null = actionParam === 'knock' || actionParam === 'removeColumn' || actionParam === 'overload' ? actionParam : null;
  // `?beams=0` and `?panels=0` hide either, for a close look at the other.
  if (params.get('beams') === '0') beamsBox.checked = false;
  if (params.get('panels') === '0') panelsBox.checked = false;
  stage.showBeams = beamsBox.checked;
  stage.showNodes = nodesBox.checked;
  stage.showPanels = panelsBox.checked;
  const speed = params.get('speed');
  if (speed !== null && [...speedSel.options].some((o) => o.value === speed)) speedSel.value = speed;

  sceneSel.addEventListener('change', () => void startRun(sceneSel.value as SceneName, -1, null, false));
  runBtn.addEventListener('click', () => {
    if (atStart()) setPaused(false);
    else void startRun(sceneSel.value as SceneName, -1, null, true);
  });
  stopBtn.addEventListener('click', () => {
    stopRun();
    setAiming(false);
    message = 'Stopped.';
  });
  pauseBtn.addEventListener('click', () => run && setPaused(run.playing));
  stepBtn.addEventListener('click', singleStep);
  knockBtn.addEventListener('click', () => setAiming(!aiming));
  removeBtn.addEventListener('click', () => arm('removeColumn'));
  overloadBtn.addEventListener('click', () => arm('overload'));
  saveBtn.addEventListener('click', saveRecording);
  sampleBtn.addEventListener('click', () => void replaySample());
  loadInput.addEventListener('change', () => {
    const file = loadInput.files?.[0];
    loadInput.value = '';
    if (file) void file.arrayBuffer().then((b) => openRecording(new Uint8Array(b), file.name));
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
  resetViewBtn.addEventListener('click', resetView);
  window.addEventListener('resize', () => stage.resize());
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointermove', onPointerMove);
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement) return;
    if (e.key === ' ') {
      if (e.target instanceof HTMLButtonElement) return; // the button's own click does it
      e.preventDefault();
      if (run) setPaused(run.playing);
    } else if (e.key === '.') singleStep();
    else if (e.key === 'Escape') setAiming(false);
  });

  stage.resize();
  if (params.get('replay') === 'sample') await replaySample(until);
  else {
    // Deep links (tests, recordings) play by themselves; a plain visit waits for Start.
    const autoplay = params.get('autostart') === '1' || params.get('steps') !== null || params.get('stopat') !== null || action !== null;
    await startRun(sceneSel.value as SceneName, until, action, autoplay);
  }
  requestAnimationFrame(frame);
}

main().catch((e: unknown) => {
  statusEl.textContent = `could not start: ${String(e)}`;
  plainEl.textContent = `could not start: ${String(e)}`;
  console.error(e);
});
