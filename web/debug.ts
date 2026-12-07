/**
 * Purpose: plan 026, phase 26.4. The "Debug view" page: one scene at a time (a hard landing, two craft colliding, the rover on
 * sand, a raft, the parked planet craft, and sixteen craft where this machine has the recording) with a checkbox for every
 * debug category drawn over it by `createDebugView`. The scenes are the ones `src/debug-scenes.ts` steps, so Node steps the
 * same code; the debug view only reads, so the hash on the page is Node's whatever is switched on.
 * Value: the way to see what the engine is doing, and the browser measurement of what drawing it costs.
 * Query: `?scene=hopper|headon|rover|raft|planet|b3`, `?mask=all|none|<bits>`, `?speed=1|2|4|16|0`, `?skip=<steps>` (play that many
 * steps before the first frame), `?auto=1` (play to the end with every step's debug view written, no drawing), `?cost=1`
 * (draw `?frames=` frames, one step each, timing the debug write and the draw with the debug view on and off), `?report=1`
 * (post the result to `POST /result`), `?webgl=1`.
 * Notes: the effects category is drawn from a visual layer, which runs on the Craft page's plane flights; these scenes have none.
 */

import { DirectionalLight, GridHelper, HemisphereLight, Light, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three/webgpu';
import { DEFORM_GRID_CELL, DEFORM_GRID_N } from '../src/commands.ts';
import { Core, DEBUG } from '../src/core.ts';
import { createDebugView } from '../src/debug-view.ts';
import { DEBUG_SCENES, openDebugScene, type DebugFiles, type DebugRun, type DebugSceneInfo } from '../src/debug-scenes.ts';
import { packSea } from '../src/water-f32.ts';
import { seaWater } from '../src/water-scenes.ts';
import { Stage } from './stage3d.ts';

const CATS: readonly { key: keyof typeof DEBUG; label: string; rgb: string; hint: string }[] = [
  { key: 'colliders', label: 'Colliders', rgb: '#4de84d', hint: 'The shapes the core collides with' },
  { key: 'contacts', label: 'Contacts', rgb: '#ff2619', hint: 'Where things touch, and craft against craft' },
  { key: 'joints', label: 'Joints', rgb: '#33ccff', hint: 'Axes, arms, limits and travel of hinges and sliders' },
  { key: 'sleep', label: 'Sleep', rgb: '#ffd933', hint: 'Which nodes are awake, rigid or parked' },
  { key: 'islands', label: 'Islands', rgb: '#c18bff', hint: 'Groups of nodes that move together' },
  { key: 'forces', label: 'Forces', rgb: '#ff8019', hint: 'Applied forces, weight and the environment' },
  { key: 'gravity', label: 'Gravity', rgb: '#ff3399', hint: 'Which way is down, and how hard' },
  { key: 'groundPatch', label: 'Ground patch', rgb: '#a68050', hint: 'The part of the ground the core is using' },
  { key: 'effects', label: 'Effects', rgb: '#80ff80', hint: "The visual layer's debug lines (drawn on the Craft page's plane flights)" },
];
const ALL = CATS.reduce((m, c) => m | DEBUG[c.key], 0);

const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('canvas');
const stepEl = $('step');
const hashEl = $('hash');
const stateEl = $('state');
const backendEl = $('backend');
const countsEl = $('counts');
const captionEl = $('caption');
const sceneEl = $<HTMLSelectElement>('scene');
const speedEl = $<HTMLSelectElement>('speed');
const pauseEl = $<HTMLButtonElement>('pause');
const catsEl = $('cats');

const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;

async function gunzip(res: Response): Promise<Uint8Array> {
  const body = res.body!.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(body).arrayBuffer());
}

/** Where the page serves a scene file from, and whether it is gzipped. */
const served = (name: string): { url: string; gz: boolean } => (name === 'planet-parked.rcrd' ? { url: './planet-parked.rcrd.gz', gz: true } : { url: `./${name}`, gz: false });

async function fetchFiles(info: DebugSceneInfo): Promise<DebugFiles | null> {
  const files: Record<string, Uint8Array> = {};
  for (const name of info.files) {
    const s = served(name);
    const res = await fetch(s.url);
    if (!res.ok) return null;
    files[name] = s.gz ? await gunzip(res) : new Uint8Array(await res.arrayBuffer());
  }
  return files;
}

const stage = new Stage(canvas, params.get('webgl') === '1');
stage.camera.far = 3000;
stage.camera.near = 0.1;

let core: Core;
let run: DebugRun | null = null;
let info: DebugSceneInfo = DEBUG_SCENES[0]!;
let backendName = 'none';
let drawing = true;
let paused = false;
let owed = 0;
let lastTime = 0;
let origin: [number, number, number] = [0, 0, 0];
let mask = 0;
let debugView: ReturnType<typeof createDebugView>;
let sameHeightsSeen: Float64Array | null = null;

function setState(s: string): void {
  stateEl.textContent = s;
  document.documentElement.dataset['state'] = s;
}

function sameHeights(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// -------------------------------------------------------------------------------------------------------------- categories

function setMask(m: number): void {
  mask = m;
  for (const c of CATS) ($<HTMLInputElement>(`cat-${c.key}`)).checked = (m & DEBUG[c.key]) !== 0;
  debugView.setMask(m);
  if (run !== null && drawing) draw();
}

function buildCategories(): void {
  for (const c of CATS) {
    const l = document.createElement('label');
    l.title = c.hint;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.id = `cat-${c.key}`;
    box.addEventListener('change', () => {
      let m = 0;
      for (const k of CATS) if ($<HTMLInputElement>(`cat-${k.key}`).checked) m |= DEBUG[k.key];
      mask = m;
      debugView.setMask(m);
      if (run !== null && drawing) draw();
    });
    const sw = document.createElement('span');
    sw.className = 'sw';
    sw.style.background = c.rgb;
    l.append(box, sw, document.createTextNode(c.label));
    catsEl.append(l);
  }
  for (const [id, label, m] of [['all', 'All', ALL], ['none', 'None', 0]] as const) {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = `cat-${id}`;
    b.textContent = label;
    b.addEventListener('click', () => setMask(m));
    catsEl.append(b);
  }
}

// ----------------------------------------------------------------------------------------------------------------- scene

let extras: { dispose(): void }[] = [];

function addExtra(m: Mesh | GridHelper): void {
  stage.scene.add(m);
  extras.push({
    dispose: () => {
      stage.scene.remove(m);
      m.geometry.dispose();
    },
  });
}

function clearExtras(): void {
  for (const e of extras) e.dispose();
  extras = [];
}

function centroid(p: ArrayLike<number>): [number, number, number] {
  const n = Math.floor(p.length / 3);
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < n; i++) {
    x += p[3 * i]!;
    y += p[3 * i + 1]!;
    z += p[3 * i + 2]!;
  }
  return n === 0 ? [0, 0, 0] : [x / n, y / n, z / n];
}

function extent(p: ArrayLike<number>, c: readonly number[]): number {
  let r = 1;
  for (let i = 0; i < Math.floor(p.length / 3); i++) r = Math.max(r, Math.hypot(p[3 * i]! - c[0]!, p[3 * i + 1]! - c[1]!, p[3 * i + 2]! - c[2]!));
  return r;
}

async function openScene(def: DebugSceneInfo): Promise<boolean> {
  info = def;
  captionEl.textContent = def.caption;
  setState('loading');
  const files = await fetchFiles(def);
  if (files === null) {
    setState('missing');
    return false;
  }
  const r = openDebugScene(core, def.id, files);
  run = r;
  const world = r.world;
  debugView = createDebugView(stage.scene, { core, host: world.host }, {});
  const nodes = world.nodeCount;
  stage.makeInstances(nodes, world.beamCount, def.id === 'b3' ? 0.12 : 0.09);
  const p0 = world.positions();
  if (r.planet) {
    // The planet's coordinates are large and round: draw relative to the first craft.
    const c = centroid(p0.subarray(0, 3 * Math.max(1, r.planet.crafts[0]![1] + 1)));
    origin = [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])];
    stage.setRenderOrigin(origin);
    const lights = [...stage.scene.children].filter((c2) => c2 instanceof Light && !(c2 as Light & { isAmbientLight?: boolean }).isAmbientLight);
    for (const l of lights) stage.scene.remove(l);
    stage.scene.add(new HemisphereLight(0xcfe0ff, 0x2a2f3a, 1.5), new DirectionalLight(0xffffff, 2.4));
    const g = new SphereGeometry(r.planet.radius, 96, 48);
    const m = new Mesh(g, new MeshStandardMaterial({ color: 0x40523f, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
    m.position.set(r.planet.centre[0] - origin[0], r.planet.centre[1] - origin[1], r.planet.centre[2] - origin[2]);
    m.frustumCulled = false;
    addExtra(m);
  } else if (r.field) {
    stage.showTerrain(r.field);
    stage.clearGround();
    const grid = world.deformGrid();
    if (grid) stage.showDeform(grid.x0, grid.z0, DEFORM_GRID_N, DEFORM_GRID_CELL, [0.62, 0.52, 0.34]);
  } else if (def.id === 'raft') {
    stage.showWater();
  } else {
    // A drawing aid only: the hard landing and the collision run on level ground.
    const grid = new GridHelper(80, 80, 0x3a4558, 0x232a36);
    addExtra(grid);
  }
  // On the planet the six craft sit all round it, so their joint centre is near the planet's centre: frame the first
  // craft instead, from above its local up, or the camera ends up inside the planet and the screen is empty.
  focusCount = r.planet ? r.planet.crafts[0]![1] + 1 : nodes;
  const fp = p0.subarray(0, 3 * focusCount);
  const c = centroid(fp);
  const ext = extent(fp, c);
  const look: [number, number, number] = [c[0] - origin[0], c[1] - origin[1], c[2] - origin[2]];
  const dist = r.planet ? 16 : Math.max(8, ext * 3.2);
  lastCentre = null;
  if (r.planet) {
    const k = r.planet.centre;
    const up = new Vector3(c[0] - k[0], c[1] - k[1], c[2] - k[2]).normalize();
    const side = new Vector3(Math.abs(up.y) < 0.9 ? 0 : 1, Math.abs(up.y) < 0.9 ? 1 : 0, 0).cross(up).normalize();
    stage.camera.up.copy(up);
    const from = new Vector3(...look).addScaledVector(up, dist * 0.45).addScaledVector(side, dist * 0.9);
    stage.setView([from.x, from.y, from.z], look);
  } else {
    stage.camera.up.set(0, 1, 0);
    stage.setView([look[0] + dist * 0.7, look[1] + dist * 0.45, look[2] + dist * 0.7], look);
  }
  owed = 0;
  sameHeightsSeen = null;
  speedEl.value = params.get('speed') ?? '1';
  setState('ready');
  return true;
}

// ----------------------------------------------------------------------------------------------------------------- drawing

let lastCentre: [number, number, number] | null = null;
/** How many nodes, from the first, the camera follows: the first craft on the planet, every node elsewhere. */
let focusCount = 0;

/** Draws the world as it is now: the craft, the ground, the water, then the debug view. */
function draw(timing?: { write: number }): void {
  const r = run;
  if (r === null) return;
  const world = r.world;
  const snap = world.snapshot(origin);
  stage.drawSnapshot(snap, snap.positions);
  if (r.field) {
    const g = world.deformGrid();
    if (g && (sameHeightsSeen === null || !sameHeights(g.heights, sameHeightsSeen))) {
      stage.drawDeform(g.heights);
      sameHeightsSeen = g.heights;
    }
  }
  if (info.id === 'raft') stage.drawWater(packSea(seaWater(), r.step, origin));
  // Follow the craft: the camera moves by the amount the middle of the craft did.
  const c = centroid(snap.positions.subarray(0, 3 * focusCount));
  if (lastCentre !== null) {
    const d: [number, number, number] = [c[0] - lastCentre[0], c[1] - lastCentre[1], c[2] - lastCentre[2]];
    stage.camera.position.set(stage.camera.position.x + d[0], stage.camera.position.y + d[1], stage.camera.position.z + d[2]);
    stage.controls.target.set(stage.controls.target.x + d[0], stage.controls.target.y + d[1], stage.controls.target.z + d[2]);
  }
  lastCentre = c;
  stage.controls.update();
  const t0 = performance.now();
  debugView.update(origin);
  if (timing) timing.write = performance.now() - t0;
  stage.render();
}

function readout(): void {
  const r = run;
  if (r === null) return;
  stepEl.textContent = String(r.step);
  hashEl.textContent = hex(r.world.stateHash);
  countsEl.textContent = `${debugView.segments} lines, ${debugView.sphereCount} spheres`;
  setState(r.done ? 'done' : 'running');
  document.documentElement.dataset['step'] = String(r.step);
  document.documentElement.dataset['hash'] = hex(r.world.stateHash);
}

/** Steps for up to `ms` of wall clock, at most `max` of them. */
function stepFor(ms: number, max: number): number {
  const r = run;
  if (r === null) return 0;
  const t0 = performance.now();
  let n = 0;
  while (n < max && !r.done) {
    r.advance();
    n++;
    if (performance.now() - t0 >= ms) break;
  }
  return n;
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  const r = run;
  if (r === null) return;
  const dt = lastTime === 0 ? 0 : Math.min(0.1, (now - lastTime) / 1000);
  lastTime = now;
  if (!paused && !r.done) {
    const speed = Number(speedEl.value);
    if (speed === 0) {
      stepFor(12, Infinity);
      owed = 0;
    } else {
      owed += dt * 60 * speed;
      const n = stepFor(12, Math.floor(owed));
      owed = n < Math.floor(owed) ? 0 : owed - n;
    }
  }
  readout();
  if (drawing) draw();
}

// ------------------------------------------------------------------------------------------------------- headless modes

/** Plays to the end (or `until` steps), writing the debug view after every step so the hash shows it changes nothing. */
async function playAll(r: DebugRun, until: number, writeEach: boolean): Promise<void> {
  let t = performance.now();
  while (!r.done && (until === 0 || r.step < until)) {
    r.advance();
    if (writeEach) debugView.update(origin);
    if (performance.now() - t > 40) {
      readout();
      await new Promise((ok) => setTimeout(ok, 0));
      t = performance.now();
    }
  }
}

interface Stats {
  mean: number;
  p50: number;
  p95: number;
  max: number;
}

function stats(xs: number[]): Stats {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number): number => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  return { mean: xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length), p50: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? 0 };
}

/** The GL context's finish, when the backend has one: it makes the draw call wait for the GPU work it queued. */
function finish(): void {
  const gl = (stage.renderer.backend as { gl?: { finish?: () => void } }).gl;
  gl?.finish?.();
}

/**
 * Draws `frames` frames, one step each, timing per frame: the debug write alone, then the whole draw with the debug view on
 * and the same frame again with it off (the difference is the debug view's share of the draw, which includes its upload).
 */
function measureCost(r: DebugRun, frames: number): Record<string, unknown> {
  const write: number[] = [];
  const on: number[] = [];
  const off: number[] = [];
  const net: number[] = [];
  const submit: number[] = [];
  const warm = Math.min(10, Math.floor(frames / 4));
  for (let i = 0; i < frames; i++) {
    if (!r.done) r.advance();
    const t: { write: number } = { write: 0 };
    debugView.setMask(mask);
    const a = performance.now();
    draw(t);
    const a1 = performance.now();
    finish();
    const b = performance.now();
    debugView.setMask(0);
    const c = performance.now();
    draw();
    const c1 = performance.now();
    finish();
    const d = performance.now();
    debugView.setMask(mask);
    if (i < warm) continue;
    write.push(t.write);
    on.push(b - a);
    off.push(d - c);
    net.push(Math.max(0, b - a - (d - c)));
    submit.push(Math.max(0, a1 - a - (c1 - c)));
  }
  debugView.setMask(mask);
  debugView.update(origin);
  // `submit` is the page's own time handing the frame to GL (the write, the buffer uploads and the draw calls), with the debug view on
  // less the same frame with it off; `net` waits for GL to finish too, so it holds a software rasteriser's work as well.
  return { frames: write.length, write: stats(write), drawOn: stats(on), drawOff: stats(off), net: stats(net), submit: stats(submit), segments: debugView.segments, spheres: debugView.sphereCount, nodes: r.world.nodeCount, beams: r.world.beamCount };
}

// -------------------------------------------------------------------------------------------------------------------- start

async function post(body: unknown): Promise<void> {
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify(body) });
}

async function main(): Promise<void> {
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
  core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  try {
    backendName = await stage.init();
  } catch {
    drawing = false;
    backendName = 'no drawing';
  }
  backendEl.textContent = backendName;
  stage.resize();
  addEventListener('resize', () => stage.resize());
  buildCategories();

  // The scenes this page can offer: the sixteen-craft one only where its recording was copied.
  const offered: DebugSceneInfo[] = [];
  for (const s of DEBUG_SCENES) {
    if (s.local) {
      const probe = await fetch(`./${s.files[0]!}`, { method: 'HEAD' });
      if (!probe.ok) continue;
    }
    offered.push(s);
  }
  for (const s of offered) sceneEl.append(new Option(s.label, s.id));
  const wanted = params.get('scene') ?? 'hopper';
  sceneEl.value = offered.some((s) => s.id === wanted) ? wanted : 'hopper';
  sceneEl.addEventListener('change', () => {
    const u = new URL(location.href);
    u.searchParams.set('scene', sceneEl.value);
    for (const k of ['auto', 'skip', 'speed', 'cost']) u.searchParams.delete(k);
    location.href = u.toString();
  });
  pauseEl.addEventListener('click', () => {
    paused = !paused;
    pauseEl.textContent = paused ? 'Resume' : 'Pause';
  });

  const def = offered.find((s) => s.id === sceneEl.value)!;
  const ok = await openScene(def);
  if (!ok) {
    document.documentElement.dataset['done'] = 'missing';
    await post({ ok: false, error: 'a file of this scene is not built here', scene: def.id });
    return;
  }
  const r = run!;
  const m = params.get('mask');
  setMask(m === null ? DEBUG.colliders | DEBUG.contacts | DEBUG.joints : m === 'all' ? ALL : m === 'none' ? 0 : Number(m) >>> 0);
  const auto = params.get('auto') === '1';
  const cost = params.get('cost') === '1';
  const skip = Number(params.get('skip') ?? 0);
  if (auto || cost || skip > 0) {
    const saved = drawing;
    drawing = false;
    await playAll(r, auto ? 0 : skip, auto);
    drawing = saved;
  }
  readout();
  if (cost) {
    if (!drawing) {
      await post({ ok: false, error: 'no drawing here, so no cost to measure', scene: def.id });
      document.documentElement.dataset['done'] = 'fail';
      return;
    }
    const c = measureCost(r, Number(params.get('frames') ?? 200));
    readout();
    document.documentElement.dataset['done'] = 'pass';
    await post({ ok: true, scene: def.id, cost: c, backend: backendName, step: r.step, mask });
    document.documentElement.dataset['ready'] = '1';
    return;
  }
  requestAnimationFrame(frame);
  if (auto) {
    try {
      if (drawing) draw();
    } catch {
      // A browser with no usable GPU path still has the hash.
    }
    document.documentElement.dataset['done'] = 'pass';
    await post({ ok: true, scene: def.id, steps: r.step, hash: hex(r.world.stateHash), mask, segments: debugView.segments, spheres: debugView.sphereCount, backend: backendName });
  }
  document.documentElement.dataset['ready'] = '1';
}

main().catch(async (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  setState(`error: ${msg}`);
  document.documentElement.dataset['done'] = 'fail';
  await post({ ok: false, error: msg });
});
