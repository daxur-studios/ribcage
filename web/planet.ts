/**
 * Purpose: plan 020, phase 20.8. The "Tiny planet" page: the round world of milestone 20 on the page's own drawing path.
 * Six craft rest on both poles and four points of the equator (park, knock one, only it wakes), a rover laps the planet
 * leaving ruts, a hopper makes the far-side hop, another coasts high and resting (plan 040), and a raft floats on the round sea. Every scene is a recorded run of
 * the core (`core/tests/parked.rs`, `planet_drive.rs`, `planet_threads.rs`) played back through `src/planet-tour.ts`: gravity,
 * contact, sleep and the ruts all come from the core, and the host only draws.
 * Value: the hash on the page is Node's for the same scene (test/planet-page.test.ts holds them equal), and the ground a
 * person sees is the ground the core stands the craft on: the coarse mesh is the face grids, the fine patch is read back
 * from the core's own height samples (`groundSample`), so a rut is drawn where the core cut it.
 * Query: `?scene=parked|lap|hop|hop-air|raft`, `?view=<craft 1..6>|planet|follow`, `?speed=1|2|4|16|0`, `?skip=<steps>`
 * (play that many steps before the first frame), `?stepped=1` (a recorder calls `stepPlanet(ms)` for each frame), `?auto=1` (play to the end with no drawing until then), `?report=1`
 * (post the result to `POST /result`), `?webgl=1`.
 * Notes: the camera's up is the local up (away from the planet's centre); positions are drawn relative to a render origin
 * that follows the craft, so the sphere's 250 m radius never costs the craft its precision.
 */

import { BufferAttribute, BufferGeometry, DirectionalLight, DoubleSide, HemisphereLight, Light, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three/webgpu';
import { SEG_NEVER_LIVE } from '../src/commands.ts';
import { Core, NODE_ALIVE, NODE_PARKED } from '../src/core.ts';
import { beamModeColours, segmentModes } from '../src/segment-view.ts';
import { PARKED_SETTLE, readTape, Tour, type TapeInfo, type TourKind } from '../src/planet-tour.ts';
import type { Recording } from '../src/recording.ts';
import { faceAxes, faceW, planetBaseAt, type PlanetGround } from '../src/terrain.ts';
import { Stage } from './stage3d.ts';

interface SceneDef {
  id: string;
  label: string;
  file: string;
  kind: TourKind;
  /** Steps per second as a multiple of 60. */
  speed: number;
  /** Camera distance from the craft, metres. */
  dist: number;
  caption: string;
  /** Show which parts rest: beams coloured by state, and the tag says resting or awake. */
  resting?: boolean;
}

const SCENES: SceneDef[] = [
  { id: 'parked', label: 'Six craft at rest', file: 'planet-parked.rcrd.gz', kind: 'parked', speed: 1, dist: 16, caption: 'Two craft on the poles and four on the equator settle and park. Knock one: only that craft wakes, then it parks again.' },
  { id: 'lap', label: 'Rover lap with ruts', file: 'planet-lap.rcrd.gz', kind: 'tape', speed: 4, dist: 16, caption: 'A rover drives once round the planet; its wheels cut ruts into the fine patch, which follows it across the cube-sphere seams.' },
  { id: 'hop', label: 'Far-side hop (vacuum)', file: 'planet-hop-vacuum.rcrd.gz', kind: 'tape', speed: 2, dist: 20, caption: 'A hopper leaps toward the far side of the planet and lands there, under gravity toward the centre.' },
  { id: 'hop-air', label: 'Far-side hop (air)', file: 'planet-hop-air.rcrd.gz', kind: 'tape', speed: 4, dist: 20, caption: 'The same hop through thin air.' },
  { id: 'raft', label: 'Raft on the round sea', file: 'planet-raft.rcrd.gz', kind: 'tape', speed: 2, dist: 18, caption: 'A raft settles on a sea that wraps a 100 m planet, then parks.' },
  { id: 'coast-land', label: 'Long coast, landing burn (resting)', file: 'planet-coast-land.rcrd.gz', kind: 'tape', speed: 4, dist: 18, resting: true, caption: 'A hopper climbs, cuts its engine and coasts. While its load holds steady it rests (green): it goes rigid and costs far less to simulate. A touch or a change of thrust wakes it (orange).' },
  { id: 'coast-hit', label: 'Long coast, no landing burn (resting)', file: 'planet-coast-hit.rcrd.gz', kind: 'tape', speed: 4, dist: 18, resting: true, caption: 'The same climb with no landing burn: the resting hopper wakes the moment it touches, and breaks.' },
];

const PARKED_NAMES = ['north pole · legs', 'south pole · legs', 'equator +x · rover', 'equator -x · tower', 'equator +z · stack', 'equator -z · tank'];

const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('canvas');
const labelsEl = $('labels');
const stepEl = $('step');
const hashEl = $('hash');
const stateEl = $('state');
const backendEl = $('backend');
const captionEl = $('caption');
const sceneEl = $<HTMLSelectElement>('scene');
const viewEl = $<HTMLSelectElement>('view');
const speedEl = $<HTMLSelectElement>('speed');
const pauseEl = $<HTMLButtonElement>('pause');
const knockWho = $<HTMLSelectElement>('knockwho');
const knockBtn = $<HTMLButtonElement>('knock');
const knockBox = $('knockbox');

const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;

async function gunzip(res: Response): Promise<Uint8Array> {
  const body = res.body!.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(body).arrayBuffer());
}

const stage = new Stage(canvas, params.get('webgl') === '1');
stage.camera.far = 3000;
stage.camera.near = 0.15;
// The stage's lights point along the world's +y; on a planet "up" is wherever the craft is, so the page lights it itself.
for (const c of [...stage.scene.children]) if (c instanceof Light && !(c as Light & { isAmbientLight?: boolean }).isAmbientLight) stage.scene.remove(c);
const sky = new HemisphereLight(0xcfe0ff, 0x2a2f3a, 1.5);
const sun = new DirectionalLight(0xffffff, 2.4);
stage.scene.add(sky, sun);

const PATCH_N = 64;
const PATCH_SPACING = 0.5;
const PATCH_LIFT = 0.08;
const FAR_TIP = 3.2;

interface Loaded {
  def: SceneDef;
  tour: Tour;
  info: TapeInfo;
  coarse: Mesh | null;
  sea: Mesh | null;
  patch: Mesh | null;
  groups: [number, number][];
  tags: HTMLDivElement[];
}

let core: Core;
let cur: Loaded | null = null;
let backendName = 'none';
let drawing = true;
let paused = false;
let owed = 0;
let lastTime = 0;
let origin: [number, number, number] = [0, 0, 0];
let t1 = new Vector3(0, 0, 1);
let yaw = 0.6;
let pitch = 0.45;
let dist = 16;
let patchFocus: [number, number, number] | null = null;
let patchAge = 0;

function setState(s: string): void {
  stateEl.textContent = s;
  document.documentElement.dataset['state'] = s;
}

// ---------------------------------------------------------------------------------------------------------------- meshes

/** The face grids as one mesh about the planet's centre (the coarse ground). */
function coarseMesh(g: PlanetGround | null, radius: number): Mesh {
  const n = g !== null && g.n > 0 ? g.n : 49;
  const real = g !== null && g.n > 0;
  const pos = new Float32Array(6 * n * n * 3);
  const col = new Float32Array(6 * n * n * 3);
  let hMin = Infinity;
  let hMax = -Infinity;
  if (real) for (const h of g!.heights) (hMin = Math.min(hMin, h)), (hMax = Math.max(hMax, h));
  for (let f = 0; f < 6; f++) {
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const w = faceW(f, -1 + (2 * i) / (n - 1), -1 + (2 * j) / (n - 1));
        const len = Math.hypot(w[0], w[1], w[2]);
        const h = real ? g!.heights[f * n * n + i + j * n]! : 0;
        const k = (f * n * n + i + j * n) * 3;
        for (let a = 0; a < 3; a++) pos[k + a] = (w[a]! / len) * (radius + h);
        const t = real && hMax > hMin ? (h - hMin) / (hMax - hMin) : 0.5;
        const check = g !== null && !real && ((i >> 2) + (j >> 2)) & 1 ? 0.75 : 1;
        col[k] = (0.2 + 0.18 * t) * check;
        col[k + 1] = (0.26 + 0.2 * t) * check;
        col[k + 2] = (0.2 + 0.1 * t) * check;
      }
    }
  }
  const index = new Uint32Array(6 * (n - 1) * (n - 1) * 6);
  let q = 0;
  for (let f = 0; f < 6; f++) {
    const flip = faceAxes(f)[1] < 0;
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        const v00 = f * n * n + i + j * n;
        const v10 = v00 + 1;
        const v01 = v00 + n;
        const v11 = v01 + 1;
        // The core's diagonal (`locate_grid`): v00 - v10 - v11 below it, v00 - v11 - v01 above.
        const tri = flip ? [v00, v11, v10, v00, v01, v11] : [v00, v10, v11, v00, v11, v01];
        for (const v of tri) index[q++] = v;
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('color', new BufferAttribute(col, 3));
  geo.setIndex(new BufferAttribute(index, 1));
  geo.computeVertexNormals();
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
  const m = new Mesh(geo, mat);
  m.frustumCulled = false;
  return m;
}

function seaMesh(radius: number): Mesh {
  const m = new Mesh(new SphereGeometry(radius, 128, 64), new MeshStandardMaterial({ color: 0x2f6f9f, roughness: 0.35, metalness: 0.1, transparent: true, opacity: 0.82 }));
  m.frustumCulled = false;
  return m;
}

function patchMesh(): Mesh {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(PATCH_N * PATCH_N * 3), 3));
  geo.setAttribute('color', new BufferAttribute(new Float32Array(PATCH_N * PATCH_N * 3), 3));
  const index = new Uint32Array((PATCH_N - 1) * (PATCH_N - 1) * 6);
  let q = 0;
  for (let j = 0; j < PATCH_N - 1; j++) {
    for (let i = 0; i < PATCH_N - 1; i++) {
      const a = i + j * PATCH_N;
      for (const v of [a, a + 1, a + PATCH_N + 1, a, a + PATCH_N + 1, a + PATCH_N]) index[q++] = v;
    }
  }
  geo.setIndex(new BufferAttribute(index, 1));
  const m = new Mesh(geo, new MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, side: DoubleSide }));
  m.frustumCulled = false;
  return m;
}

/**
 * Redraws the fine patch round `focus`: every vertex is the core's own ground sample (`groundSample`, radial height with
 * the patch's ruts in it), and a vertex is darker the deeper the core's ground lies below the face grids' (the rut).
 */
function fillPatch(l: Loaded, focus: [number, number, number]): void {
  const mesh = l.patch!;
  const { centre, radius } = l.info;
  const world = l.tour.world;
  const geo = mesh.geometry;
  const pos = (geo.getAttribute('position') as BufferAttribute).array as Float32Array;
  const col = (geo.getAttribute('color') as BufferAttribute).array as Float32Array;
  const up = new Vector3(focus[0] - centre[0], focus[1] - centre[1], focus[2] - centre[2]).normalize();
  const a = new Vector3().copy(t1).addScaledVector(up, -t1.dot(up)).normalize();
  const b = new Vector3().crossVectors(up, a);
  const half = ((PATCH_N - 1) / 2) * PATCH_SPACING;
  for (let j = 0; j < PATCH_N; j++) {
    for (let i = 0; i < PATCH_N; i++) {
      const sx = i * PATCH_SPACING - half;
      const sy = j * PATCH_SPACING - half;
      const px = focus[0] + a.x * sx + b.x * sy;
      const py = focus[1] + a.y * sx + b.y * sy;
      const pz = focus[2] + a.z * sx + b.z * sy;
      const dx = px - centre[0];
      const dy = py - centre[1];
      const dz = pz - centre[2];
      const len = Math.hypot(dx, dy, dz);
      const d: [number, number, number] = [dx / len, dy / len, dz / len];
      const s = world.core.groundSample(world.host, px, py, pz);
      const h = Number.isFinite(s.height) ? s.height : 0;
      const base = l.info.ground !== null && l.info.ground.n > 0 ? planetBaseAt(l.info.ground, d)[0] : 0;
      const rut = Math.max(0, base - h);
      const r = radius + h + PATCH_LIFT;
      const k = (i + j * PATCH_N) * 3;
      pos[k] = centre[0] + d[0] * r - origin[0];
      pos[k + 1] = centre[1] + d[1] * r - origin[1];
      pos[k + 2] = centre[2] + d[2] * r - origin[2];
      const check = (Math.floor(px) + Math.floor(py) + Math.floor(pz)) & 1 ? 0.92 : 1;
      const dark = Math.max(0.25, 1 - rut * 6);
      col[k] = 0.3 * check * dark;
      col[k + 1] = 0.37 * check * dark;
      col[k + 2] = 0.29 * check * dark + (rut > 0.004 ? 0.04 : 0);
    }
  }
  (geo.getAttribute('position') as BufferAttribute).needsUpdate = true;
  (geo.getAttribute('color') as BufferAttribute).needsUpdate = true;
  geo.computeVertexNormals();
  patchFocus = focus;
  patchAge = 0;
}

// ------------------------------------------------------------------------------------------------------------------- scene

async function loadTapeBytes(file: string): Promise<Uint8Array | null> {
  const res = await fetch(`./${file}`);
  if (!res.ok) return null;
  return gunzip(res);
}

function clearScene(): void {
  if (cur === null) return;
  for (const m of [cur.coarse, cur.sea, cur.patch]) {
    if (m === null) continue;
    stage.scene.remove(m);
    m.geometry.dispose();
  }
  for (const t of cur.tags) t.remove();
  cur.tour.free();
  cur = null;
}

async function loadScene(def: SceneDef): Promise<boolean> {
  clearScene();
  setState('loading');
  captionEl.textContent = def.caption;
  const bytes = await loadTapeBytes(def.file);
  if (bytes === null) {
    setState('missing');
    captionEl.textContent = `${def.caption} (This tape is not built here: run the planet tests with RC_TAPE_DIR set, then pnpm build:web.)`;
    return false;
  }
  const tape = readTape(bytes);
  const tour = new Tour(core, tape, def.kind);
  const info = tape.info;
  const nodes = tour.world.nodeCount;
  stage.makeInstances(nodes, tour.world.beamCount, 0.09);
  const groups: [number, number][] = def.kind === 'parked' ? info.crafts : [[0, nodes - 1]];
  const tags = groups.map(() => {
    const d = document.createElement('div');
    d.className = 'tag settling';
    labelsEl.append(d);
    return d;
  });
  const loaded: Loaded = { def, tour, info, coarse: null, sea: null, patch: null, groups, tags };
  if (info.ground !== null) {
    loaded.coarse = coarseMesh(info.ground, info.radius);
    stage.scene.add(loaded.coarse);
  }
  if (info.seaRadius > 0) {
    loaded.sea = seaMesh(info.seaRadius);
    stage.scene.add(loaded.sea);
  }
  if (info.patch) {
    loaded.patch = patchMesh();
    stage.scene.add(loaded.patch);
  }
  cur = loaded;
  owed = 0;
  patchFocus = null;
  dist = def.dist;
  // The view list: each craft of the parked scene, the one craft otherwise, and the whole planet.
  viewEl.innerHTML = '';
  if (def.kind === 'parked') groups.forEach((_g, i) => viewEl.append(new Option(`Craft ${i + 1}: ${PARKED_NAMES[i] ?? ''}`, String(i + 1))));
  else viewEl.append(new Option('Follow the craft', 'follow'));
  viewEl.append(new Option('Whole planet', 'planet'));
  viewEl.value = params.get('view') ?? (def.kind === 'parked' ? '1' : 'follow');
  if (viewEl.value === '') viewEl.selectedIndex = 0;
  knockBox.style.display = def.kind === 'parked' ? '' : 'none';
  knockWho.innerHTML = '';
  groups.forEach((_g, i) => knockWho.append(new Option(`${i + 1}: ${PARKED_NAMES[i] ?? ''}`, String(i))));
  speedEl.value = params.get('speed') ?? String(def.speed);
  setState('ready');
  return true;
}

function viewGroup(l: Loaded): number {
  const v = viewEl.value;
  if (v === 'planet') return -1;
  if (v === 'follow') return 0;
  return Math.max(0, Math.min(l.groups.length - 1, Number(v) - 1));
}

// ---------------------------------------------------------------------------------------------------------------- drawing

function groupFocus(rel: Float32Array, flags: Uint32Array, range: [number, number]): [number, number, number] | null {
  let x = 0;
  let y = 0;
  let z = 0;
  let c = 0;
  for (let i = range[0]; i <= range[1]; i++) {
    if (!(flags[i]! & NODE_ALIVE)) continue;
    x += rel[i * 3]!;
    y += rel[i * 3 + 1]!;
    z += rel[i * 3 + 2]!;
    c++;
  }
  return c === 0 ? null : [x / c, y / c, z / c];
}

function draw(): void {
  const l = cur;
  if (l === null) return;
  const { centre, radius } = l.info;
  const world = l.tour.world;
  let snap = world.snapshot(origin);
  const g = viewGroup(l);
  const focusOf = (range: [number, number]): [number, number, number] | null => {
    const f = groupFocus(snap.positions, snap.nodeFlags, range);
    return f === null ? null : [f[0] + origin[0], f[1] + origin[1], f[2] + origin[2]];
  };
  let focus = g >= 0 ? focusOf(l.groups[g]!) : null;
  if (g < 0) {
    origin = [centre[0], centre[1], centre[2]];
  } else if (focus !== null && Math.hypot(focus[0] - origin[0], focus[1] - origin[1], focus[2] - origin[2]) > 4) {
    origin = [focus[0], focus[1], focus[2]];
  }
  snap = world.snapshot(origin);
  stage.setRenderOrigin(origin);
  let beamRgb: Uint8Array | null = null;
  let resting = false;
  if (l.def.resting === true) {
    const seg = world.segments();
    const sleep = world.sleep();
    beamRgb = new Uint8Array(snap.beams.flags.length * 3);
    beamModeColours(snap.beams.ends, seg.nodeSegment, segmentModes(seg, sleep), beamRgb);
    resting = sleep.asleep.length > 0 && sleep.asleep.every((a, i) => a !== 0 || (seg.flags[i]! & SEG_NEVER_LIVE) !== 0);
  }
  stage.drawSnapshot(snap, snap.positions, beamRgb);
  for (const m of [l.coarse, l.sea]) if (m !== null) m.position.set(centre[0] - origin[0], centre[1] - origin[1], centre[2] - origin[2]);
  const cam = stage.camera;
  if (g < 0 || focus === null) {
    const d = new Vector3(0.55, 0.5, 0.67).normalize();
    cam.position.copy(d.multiplyScalar(radius * FAR_TIP * Math.exp((dist - 16) * 0.01)));
    cam.up.set(0, 1, 0);
    cam.lookAt(0, 0, 0);
    if (l.patch) l.patch.visible = false;
  } else {
    const up = new Vector3(focus[0] - centre[0], focus[1] - centre[1], focus[2] - centre[2]).normalize();
    // Carry the tangent frame along (parallel transport) so the view does not spin as the craft goes round.
    t1.addScaledVector(up, -t1.dot(up));
    if (t1.lengthSq() < 1e-6) t1.set(Math.abs(up.z) < 0.9 ? 0 : 1, 0, Math.abs(up.z) < 0.9 ? 1 : 0).addScaledVector(up, 0);
    t1.addScaledVector(up, -t1.dot(up)).normalize();
    const t2 = new Vector3().crossVectors(up, t1);
    const rel = new Vector3(focus[0] - origin[0], focus[1] - origin[1], focus[2] - origin[2]);
    const horiz = dist * Math.cos(pitch);
    cam.position.copy(rel).addScaledVector(up, dist * Math.sin(pitch)).addScaledVector(t1, horiz * Math.cos(yaw)).addScaledVector(t2, horiz * Math.sin(yaw));
    cam.up.copy(up);
    cam.lookAt(rel);
    sky.position.copy(up);
    sun.position.copy(rel).addScaledVector(up, 40).addScaledVector(t1, 14).addScaledVector(t2, 22);
    sun.target.position.copy(rel);
    if (l.patch) {
      l.patch.visible = true;
      patchAge++;
      const moved = patchFocus === null ? Infinity : Math.hypot(focus[0] - patchFocus[0], focus[1] - patchFocus[1], focus[2] - patchFocus[2]);
      if (moved > 2 || patchAge >= 8) fillPatch(l, focus);
    }
  }
  stage.render();
  // Labels.
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  l.groups.forEach((range, c) => {
    const tag = l.tags[c]!;
    const f = focusOf(range);
    if (f === null) {
      tag.style.display = 'none';
      return;
    }
    const parked = l.def.kind === 'parked' ? l.tour.isParked(c, snap.nodeFlags) : allParked(snap.nodeFlags, range);
    const settling = l.def.kind === 'parked' && l.tour.step < PARKED_SETTLE;
    const status = settling ? 'settling' : parked ? 'parked' : 'awake';
    const name = l.def.kind === 'parked' ? `${c + 1}` : 'craft';
    tag.className = `tag ${status}`;
    tag.textContent = `${name} · ${status}`;
    if (l.def.resting === true) {
      const height = Math.hypot(f[0] - centre[0], f[1] - centre[1], f[2] - centre[2]) - radius;
      tag.className = `tag ${resting ? 'parked' : 'awake'}`;
      tag.textContent = `${resting ? 'resting' : 'awake'} · ${l.tour.passes} solver passes a step · ${height.toFixed(0)} m up`;
    }
    // Hidden when it is on the far side of the planet, as seen from the camera.
    const p = new Vector3(f[0] - origin[0], f[1] - origin[1], f[2] - origin[2]);
    const camWorld = cam.position;
    const toCentre = new Vector3(centre[0] - origin[0], centre[1] - origin[1], centre[2] - origin[2]);
    const out = p.clone().sub(toCentre);
    const toCam = camWorld.clone().sub(p);
    const visible = out.dot(toCam) > 0;
    const s = p.clone().project(cam);
    if (!visible || s.z > 1 || s.z < -1) {
      tag.style.display = 'none';
      return;
    }
    tag.style.display = '';
    tag.style.left = `${((s.x + 1) / 2) * w}px`;
    tag.style.top = `${((1 - s.y) / 2) * h}px`;
  });
}

function allParked(flags: Uint32Array, range: [number, number]): boolean {
  let any = false;
  for (let i = range[0]; i <= range[1]; i++) {
    if (!(flags[i]! & NODE_ALIVE)) continue;
    any = true;
    if (!(flags[i]! & NODE_PARKED)) return false;
  }
  return any;
}

function readout(): void {
  const l = cur;
  if (l === null) return;
  stepEl.textContent = String(l.tour.step);
  hashEl.textContent = hex(l.tour.world.stateHash);
  const t = l.tour;
  let s: string;
  if (t.kind === 'parked') s = t.step < PARKED_SETTLE ? `settling ${Math.round((100 * t.step) / PARKED_SETTLE)}%` : t.knocking >= 0 ? `knocking craft ${t.knocking + 1}` : 'at rest: pick a craft and knock it';
  else s = t.busy ? 'running' : t.mismatch === null ? 'done: matches the recording' : 'done: differs from the recording';
  setState(s);
  knockBtn.disabled = !(t.kind === 'parked' && t.step >= PARKED_SETTLE && t.knocking < 0);
  document.documentElement.dataset['step'] = String(t.step);
  document.documentElement.dataset['hash'] = hex(t.world.stateHash);
}

/** Steps for up to `ms` of wall clock, at most `max` of them. */
function stepFor(ms: number, max: number): number {
  const l = cur;
  if (l === null) return 0;
  const t0 = performance.now();
  let n = 0;
  while (n < max && l.tour.busy) {
    l.tour.advance();
    n++;
    if (performance.now() - t0 >= ms) break;
  }
  return n;
}

/** A recorder's `?stepped=1`: it draws each frame itself, `ms` of page time apart, so its pace cannot matter. */
const stepped = params.has('stepped');

function frame(now: number): void {
  if (!stepped) requestAnimationFrame(frame);
  const l = cur;
  if (l === null) return;
  const dt = lastTime === 0 ? 0 : Math.min(0.1, (now - lastTime) / 1000);
  lastTime = now;
  if (!paused && l.tour.busy) {
    const speed = Number(speedEl.value);
    const settling = l.tour.kind === 'parked' && l.tour.step < PARKED_SETTLE;
    if (speed === 0 || settling) {
      stepFor(12, Infinity);
      owed = 0;
    } else {
      owed += dt * 60 * speed;
      const n = stepFor(stepped ? Infinity : 12, Math.floor(owed));
      owed = n < Math.floor(owed) ? 0 : owed - n;
    }
  }
  readout();
  if (drawing) draw();
}

// ------------------------------------------------------------------------------------------------------------------- start

async function runToEnd(l: Loaded, steps: number): Promise<void> {
  // Plays without drawing, in slices that let the page breathe. Parked: the settle, then every craft knocked in order.
  const slice = async (until: () => boolean): Promise<void> => {
    while (l.tour.busy && !until()) {
      stepFor(40, Infinity);
      readout();
      await new Promise((ok) => setTimeout(ok, 0));
    }
  };
  await slice(() => steps > 0 && l.tour.step >= steps);
  if (l.def.kind === 'parked' && steps === 0) {
    for (let c = 0; c < l.tour.knockCount; c++) {
      l.tour.knock(c);
      await slice(() => false);
    }
  }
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
  for (const s of SCENES) sceneEl.append(new Option(s.label, s.id));
  const wanted = params.get('scene') ?? 'parked';
  sceneEl.value = SCENES.some((s) => s.id === wanted) ? wanted : 'parked';
  const find = (): SceneDef => SCENES.find((s) => s.id === sceneEl.value)!;

  sceneEl.addEventListener('change', () => {
    const u = new URL(location.href);
    u.searchParams.set('scene', sceneEl.value);
    for (const k of ['auto', 'skip', 'view', 'speed']) u.searchParams.delete(k);
    location.href = u.toString();
  });
  pauseEl.addEventListener('click', () => {
    paused = !paused;
    pauseEl.textContent = paused ? 'Resume' : 'Pause';
  });
  knockBtn.addEventListener('click', () => {
    const l = cur;
    if (l === null) return;
    const c = Number(knockWho.value);
    if (l.tour.knock(c)) viewEl.value = String(c + 1);
  });
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    canvas.dataset['drag'] = '1';
  });
  canvas.addEventListener('pointerup', () => delete canvas.dataset['drag']);
  canvas.addEventListener('pointermove', (e) => {
    if (canvas.dataset['drag'] !== '1') return;
    yaw -= e.movementX * 0.006;
    pitch = Math.max(0.03, Math.min(1.5, pitch + e.movementY * 0.006));
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    dist = Math.max(4, Math.min(120, dist * Math.exp(e.deltaY * 0.001)));
  }, { passive: false });

  const ok = await loadScene(find());
  if (!ok) {
    document.documentElement.dataset['done'] = 'missing';
    if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok: false, error: 'the tape is not built here', scene: sceneEl.value }) });
    return;
  }
  const l = cur!;
  const skip = Number(params.get('skip') ?? 0);
  const auto = params.get('auto') === '1';
  if (auto || skip > 0) {
    const saved = drawing;
    drawing = false;
    await runToEnd(l, auto ? 0 : skip);
    drawing = saved;
  }
  readout();
  if (stepped) {
    let clock = 1;
    Object.assign(window, { stepPlanet: (ms: number) => frame((clock += ms)) });
    frame(clock);
  } else requestAnimationFrame(frame);
  if (auto) {
    try {
      if (drawing) draw();
    } catch {
      // A browser with no usable GPU path still has the hash.
    }
    document.documentElement.dataset['done'] = 'pass';
    if (params.get('report') === '1') {
      const body = { ok: true, scene: sceneEl.value, steps: l.tour.step, hash: hex(l.tour.world.stateHash), tapeHash: hex((l.tour.rec as Recording).finalHash), tapeOk: l.tour.kind === 'tape' ? l.tour.mismatch === null : null, backend: backendName };
      await fetch('/result', { method: 'POST', body: JSON.stringify(body) });
    }
  }
  document.documentElement.dataset['ready'] = '1';
}

main().catch(async (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  setState(`error: ${msg}`);
  document.documentElement.dataset['done'] = 'fail';
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok: false, error: msg }) });
});
