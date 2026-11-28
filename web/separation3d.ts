/**
 * Purpose: plan 010, phase 10.5. The page scenes of the mesh separation test family (S1, S3, S5 and the others) on the
 * page's own drawing path: the scenario's lattice is stepped in the core, the visual layer's `FxRig` re-binds the panels,
 * and `Stage` draws them with the skinning shader. A near-orthographic side camera looks at the bar; the frame is read
 * back and the pixels in the projected gap box are counted against the background.
 * Value: covers the live GPU shader path that a Node test cannot, and makes the pictures the owner looks at.
 * `?scene=S1&layer=on|off&steps=120,180,300&report=1` runs the scene, takes a picture at each step and, with `report=1`,
 * posts the counts and the PNGs to `/result` (the headless test); without it the last picture stays on the canvas.
 * The scene picker (phase 11.8) lists S1 to S7 and reloads the page on a choice; the caption under it says what the
 * picture is, and a pass or fail line at the top says whether the gap stayed empty.
 */

import { RenderTarget, Vector3 } from 'three/webgpu';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { FxRig, type PageReads } from '../src/fx-rig.ts';
import { World } from '../src/world.ts';
import { SCENARIOS, nodePieces, setupCommands, stepCommands, type Scenario } from '../test/separation/scenarios.ts';
import { Stage } from './stage3d.ts';

const WIDTH = 960;
const HEIGHT = 480;
/** The camera's field of view, degrees: small, so the view is orthographic to within a few millimetres over the bar's depth. */
const FOV = 3;
/** Metres the gap box is shrunk by on each side (the skin stands off its nodes), and pixels it is shrunk by after projecting. */
const BOX_MARGIN = 0.1;
const BOX_PIXELS = 2;
/** A pixel differs from the background when a channel is off by more than this (of 255). */
const DIFFER = 6;

interface Shot {
  step: number;
  /** Pixels that differ from the background in the whole picture. */
  drawn: number;
  /** Pixels that differ from the background inside the projected gap box (0 when the scene has one piece). */
  gapPixels: number;
  /** The projected box in pixels (x0, y0, x1, y1, y down), or null. */
  box: [number, number, number, number] | null;
  /** The picture, as a base64 PNG with the box drawn on it. */
  png: string;
}

interface Report {
  ok: boolean;
  error?: string;
  scene: string;
  layer: 'on' | 'off';
  backend: string;
  hidden: number;
  shots: Shot[];
}

const params = new URLSearchParams(location.search);
const statusEl = document.getElementById('status')!;
const summaryEl = document.getElementById('summary')!;
const captionEl = document.getElementById('caption')!;
const sceneEl = document.getElementById('scene') as HTMLSelectElement | null;
const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const stage = new Stage(canvas, params.get('webgl') === '1');

/** The scenes the picker offers, in order: short names for the list and one plain line for the caption. */
const SCENE_TEXT: readonly { id: string; label: string; caption: string }[] = [
  { id: 'S1', label: 'S1 clean cut', caption: 'Scene S1: a bar cut across the middle, its ends pulled apart.' },
  { id: 'S2', label: 'S2 two cuts', caption: 'Scene S2: a bar cut twice, both ends pulled out and the middle held.' },
  { id: 'S3', label: 'S3 ragged cut', caption: 'Scene S3: a slab cut across, held by one thread until it breaks.' },
  { id: 'S4', label: 'S4 cut on a seam', caption: 'Scene S4: a slab cut along a segment seam, its ends pulled apart.' },
  { id: 'S5', label: 'S5 bent, not cut', caption: 'Scene S5: a bar bent at one end, never cut, so there is no gap.' },
  { id: 'S6', label: 'S6 bent, then cut', caption: 'Scene S6: a bent bar cut near the clamp, the far piece pulled out.' },
  { id: 'S7', label: 'S7 cut, then twisted', caption: 'Scene S7: a bar cut across, the far half twisted then released.' },
];

/** Fills the scene picker and shows the caption for `id`; a choice reloads the page on that scene. */
function writePicker(id: string): void {
  if (sceneEl) {
    for (const s of SCENE_TEXT) {
      const o = document.createElement('option');
      o.value = s.id;
      o.textContent = s.label;
      sceneEl.appendChild(o);
    }
    sceneEl.value = id;
    sceneEl.addEventListener('change', () => {
      const q = new URLSearchParams(location.search);
      q.set('scene', sceneEl.value);
      location.search = q.toString();
    });
  }
  captionEl.textContent = SCENE_TEXT.find((s) => s.id === id)?.caption ?? `Scene ${id}.`;
}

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

/** The camera looks along -z at the middle of the bar, far enough that the wide view (the final gap) fits the frame. */
function placeCamera(s: Scenario, extentX: number): void {
  const l = s.lattice;
  let y0 = Infinity;
  let y1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (let n = 0; n < l.nodeCount; n++) {
    y0 = Math.min(y0, l.rest[n * 3 + 1]!);
    y1 = Math.max(y1, l.rest[n * 3 + 1]!);
    z0 = Math.min(z0, l.rest[n * 3 + 2]!);
    z1 = Math.max(z1, l.rest[n * 3 + 2]!);
  }
  const cx = 6;
  const cy = (y0 + y1) / 2;
  const cz = (z0 + z1) / 2;
  const aspect = WIDTH / HEIGHT;
  const distance = extentX / 2 / (Math.tan((FOV / 2) * (Math.PI / 180)) * aspect);
  const cam = stage.camera;
  cam.fov = FOV;
  cam.aspect = WIDTH / HEIGHT;
  cam.near = 10;
  cam.far = distance * 3;
  cam.position.set(cx, cy, cz + distance);
  cam.lookAt(cx, cy, cz);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
}

/** The gap between the low piece and the next one at this step, as a pixel box, or null for a scene that is one piece. */
function gapBox(s: Scenario, step: number, positions: Float64Array): [number, number, number, number] | null {
  if (s.cutPlanes.length === 0) return null;
  const piece = nodePieces(s, step);
  const l = s.lattice;
  let lowMax = -Infinity;
  let highMin = Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let n = 0; n < l.nodeCount; n++) {
    const x = positions[n * 3]!;
    if (piece[n] === 0) lowMax = Math.max(lowMax, x);
    else if (piece[n] === 1) highMin = Math.min(highMin, x);
    y0 = Math.min(y0, positions[n * 3 + 1]!);
    y1 = Math.max(y1, positions[n * 3 + 1]!);
  }
  const xa = lowMax + BOX_MARGIN;
  const xb = highMin - BOX_MARGIN;
  if (!(xb > xa)) return null;
  let px0 = Infinity;
  let py0 = Infinity;
  let px1 = -Infinity;
  let py1 = -Infinity;
  const v = new Vector3();
  for (const x of [xa, xb])
    for (const y of [y0 + BOX_MARGIN, y1 - BOX_MARGIN])
      for (const z of [-1, 1]) {
        v.set(x, y, z).project(stage.camera);
        const sx = (v.x * 0.5 + 0.5) * WIDTH;
        const sy = (0.5 - v.y * 0.5) * HEIGHT;
        px0 = Math.min(px0, sx);
        px1 = Math.max(px1, sx);
        py0 = Math.min(py0, sy);
        py1 = Math.max(py1, sy);
      }
  return [Math.ceil(px0) + BOX_PIXELS, Math.ceil(py0) + BOX_PIXELS, Math.floor(px1) - BOX_PIXELS, Math.floor(py1) - BOX_PIXELS];
}

/** The picture as a PNG data URL: drawn pixels white, background dark, the gap box outlined in red. */
function pictureUrl(rgba: Uint8Array, flip: boolean, box: Shot['box']): string {
  const c = document.createElement('canvas');
  c.width = WIDTH;
  c.height = HEIGHT;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(WIDTH, HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    const from = (flip ? HEIGHT - 1 - y : y) * WIDTH * 4;
    img.data.set(rgba.subarray(from, from + WIDTH * 4), y * WIDTH * 4);
  }
  ctx.putImageData(img, 0, 0);
  if (box) {
    ctx.strokeStyle = '#ff3030';
    ctx.lineWidth = 1;
    ctx.strokeRect(box[0] - 0.5, box[1] - 0.5, box[2] - box[0] + 1, box[3] - box[1] + 1);
  }
  return c.toDataURL('image/png');
}

async function main(): Promise<void> {
  countErrors();
  const id = (params.get('scene') ?? 'S1').toUpperCase();
  const layer: 'on' | 'off' = params.get('layer') === 'off' ? 'off' : 'on';
  const steps = (params.get('steps') ?? '120,180,300').split(',').map((v) => Math.max(1, Number(v) | 0));
  const make = SCENARIOS.find((m) => m().id === id);
  if (!make) throw new Error(`there is no scene ${id}`);
  const s = make();
  writePicker(id);
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
  const core = await Core.load(await res.arrayBuffer());
  const world = new World(core);
  const backend = await stage.init();
  stage.resize();
  world.apply(setupCommands(s));
  const l = s.lattice;
  const rig = new FxRig({ panels: l.panels, beamEnds: Uint32Array.from(world.snapshot().beams.ends), segments: world.segments(), engines: [], groups: [] }, {});
  stage.makePanels(layer === 'on' ? rig.cutPanels : l.panels, l.nodeCount);
  stage.applyLayers();
  placeCamera(s, 24);
  const target = new RenderTarget(WIDTH, HEIGHT);
  const report: Report = { ok: false, scene: s.id, layer, backend, hidden: 0, shots: [] };
  const last = Math.max(...steps);
  for (let step = 1; step <= last; step++) {
    const batch = new CommandBatch();
    stepCommands(s, step, batch);
    world.apply(batch);
    world.step();
    const nv = world.vessels();
    rig.feed({
      step,
      positions: world.positions(),
      events: world.events(),
      vessels: nv,
      pairs: world.craftPairs(),
      props: Array.from({ length: nv.ids }, (_, v) => world.vesselProps(v)),
      beamFlags: world.snapshot().beams.flags,
      grid: null,
    } satisfies PageReads);
    const a = rig.tearAttributes();
    if (a && layer === 'on') stage.rebindPanels(a);
    if (!steps.includes(step)) continue;
    const positions = Float64Array.from(world.positions());
    stage.drawPanels(Float32Array.from(positions));
    stage.camera.updateMatrixWorld(true);
    const renderer = stage.renderer;
    renderer.setRenderTarget(target);
    await renderer.renderAsync(stage.scene, stage.camera);
    renderer.setRenderTarget(null);
    const px = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT)) as Uint8Array | Uint8ClampedArray;
    const rgba = new Uint8Array(px.buffer, px.byteOffset, px.byteLength);
    const box = gapBox(s, step, positions);
    // The picture is read bottom row first or top row first depending on the backend; the bar sits at the vertical
    // middle of the frame and the box is symmetric about it, so a count does not depend on which.
    const bg = [rgba[0]!, rgba[1]!, rgba[2]!];
    let drawn = 0;
    let gapPixels = 0;
    for (let y = 0; y < HEIGHT; y++)
      for (let x = 0; x < WIDTH; x++) {
        const o = (y * WIDTH + x) * 4;
        if (Math.abs(rgba[o]! - bg[0]!) + Math.abs(rgba[o + 1]! - bg[1]!) + Math.abs(rgba[o + 2]! - bg[2]!) <= DIFFER) continue;
        drawn++;
        if (box && x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) gapPixels++;
      }
    const flip = params.get('flip') === '1';
    report.shots.push({ step, drawn, gapPixels, box, png: pictureUrl(rgba, flip, box).split(',')[1]! });
    stage.render();
    statusEl.textContent = `${s.id} layer ${layer} step ${step}: ${drawn} drawn pixels, ${gapPixels} in the gap box · ${backend}`;
  }
  report.hidden = rig.tear.hidden;
  report.ok = true;
  // The page's own verdict: every step drew the pieces, and no pixel was drawn where the tear should be.
  const emptyGap = report.shots.every((shot) => shot.box === null || shot.gapPixels === 0);
  const drawn = report.shots.every((shot) => shot.drawn > 500);
  const onePiece = report.shots.every((shot) => shot.box === null);
  summaryEl.textContent = emptyGap && drawn
    ? onePiece ? 'Pass: one piece, drawn whole, as this scene should be.' : 'Pass: the pieces are drawn and nothing is drawn in the gap.'
    : 'Fail: the gap or the pieces are drawn wrong; the numbers below say how.';
  document.documentElement.setAttribute('data-done', '1');
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify(report) });
  world.free();
}

main().catch(async (e: unknown) => {
  statusEl.textContent = `could not run: ${String(e)}`;
  summaryEl.textContent = 'Fail: the scene stopped with an error.';
  console.error(e);
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok: false, error: String(e instanceof Error ? e.stack : e), shots: [] }) });
});
