/**
 * Purpose: plan 018. The "Parts" page: what a part generator promises and how a part made outside ribcage keeps it.
 * View "Part contract" (18.2) draws any part with its datums (rings, mount patches, axles, wheels, thrust lines), its
 * centre of mass and the contract sheet beside it, all read from `src/parts/contract.ts`, the code the tests run.
 * Value: a person sees the contract a CAD drawing must match, on the same numbers the unit tests pin.
 * Query: `?view=contract|custom|recipe`, `?part=<type>`, `?scene=fin|refused|flight` (the custom view), `?export=matching|mismatched` (the recipe view), `?spin=1` (turn the camera slowly), `?report=1` (post the contract of every part type to `POST /result`), `?webgl=1`.
 */

import { BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three/webgpu';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_FREEZE, EVENT_YIELD } from '../src/core.ts';
import { flightCommands, prepareFlight, type Flight, type ThrottleScript } from '../src/flight.ts';
import { CraftFileError, loadCraft, parseCraft, PART_TYPES, type CraftPartType } from '../src/parts/craft-file.ts';
import { checkConformance, contractToCad, exampleExports, type CadPart } from '../src/parts/conformance.ts';
import type { CustomParams } from '../src/parts/custom.ts';
import { World } from '../src/world.ts';
import { generatePart, paramProblem, type Datum, type PartContract } from '../src/parts/contract.ts';
import { PART_EXAMPLES } from '../src/parts/part-examples.ts';
import { compilePart, type Part, type V3 } from '../src/parts/part.ts';
import { Stage } from './stage3d.ts';

interface ViewDef {
  id: string;
  label: string;
  caption: string;
}

const VIEWS: ViewDef[] = [
  { id: 'contract', label: 'Part contract', caption: 'Every generator returns its contract beside the part. Blue rings, orange mount patches, green axles, yellow wheels and red thrust lines are the datums; the white dot is the centre of mass.' },
  { id: 'recipe', label: 'Consumer recipe', caption: 'The conformance check a consuming game runs: the converter writes the CAD sheet from the contract alone (millimetres, Z up), the CAD program exports its datums, and the check compares them one by one. Green datums agree; red ones are named with how far off they are.' },
  { id: 'custom', label: 'Custom part', caption: 'A grid fin drawn in a CAD program and saved as data: its points, members, mount patch and air, in a version 4 craft file. It loads through the same compiler and budget as a generated part.' },
];

/** The custom view's scenes. */
const SCENES = [
  { id: 'fin', label: 'the fin' },
  { id: 'refused', label: 'three broken copies' },
  { id: 'flight', label: 'a rocket with four fins' },
] as const;
type SceneId = (typeof SCENES)[number]['id'];

const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('canvas');
const labelsEl = $('labels');
const sheetEl = $('sheet');
const stateEl = $('state');
const statusEl = $('status');
const captionEl = $('caption');
const viewEl = $<HTMLSelectElement>('view');
const partEl = $<HTMLSelectElement>('part');

const DATUM_RGB: Record<Datum['kind'], number> = { ring: 0x3ab7d5, patch: 0xd59a3a, axle: 0x4fae6b, wheel: 0xc9c94a, thrust: 0xd5513a };

const stage = new Stage(canvas, params.get('webgl') === '1');
let drawn: Group | null = null;
let tags: { el: HTMLDivElement; at: Vector3 }[] = [];

function setState(s: string): void {
  stateEl.textContent = s;
  document.documentElement.dataset['state'] = s;
}

const f = (v: number, d = 3): string => (Math.abs(v) < 1e-12 ? 0 : v).toFixed(d);
const fv = (v: V3, d = 3): string => `(${f(v[0], d)}, ${f(v[1], d)}, ${f(v[2], d)})`;
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Line segments from pairs of points, one colour. */
function lines(points: number[], rgb: number, opacity = 1): LineSegments {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(points, 3));
  return new LineSegments(g, new LineBasicMaterial({ color: rgb, transparent: opacity < 1, opacity }));
}

/** A circle of `n` segments about `c` square to `axis`. */
function circle(out: number[], c: V3, axis: V3, r: number, n = 48): void {
  const a = new Vector3(...axis).normalize();
  const u = Math.abs(a.y) < 0.9 ? new Vector3(0, 1, 0).cross(a).normalize() : new Vector3(1, 0, 0).cross(a).normalize();
  const v = a.clone().cross(u);
  for (let k = 0; k < n; k++) {
    for (const j of [k, k + 1]) {
      const t = (2 * Math.PI * j) / n;
      out.push(c[0] + r * (Math.cos(t) * u.x + Math.sin(t) * v.x), c[1] + r * (Math.cos(t) * u.y + Math.sin(t) * v.y), c[2] + r * (Math.cos(t) * u.z + Math.sin(t) * v.z));
    }
  }
}

function tag(text: string, kind: string, at: V3): void {
  const el = document.createElement('div');
  el.className = `tag ${kind}`;
  el.textContent = text;
  labelsEl.append(el);
  tags.push({ el, at: new Vector3(...at) });
}

function clearDrawing(): void {
  if (drawn !== null) {
    stage.scene.remove(drawn);
    drawn.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose();
      (m.material as { dispose?: () => void } | undefined)?.dispose?.();
    });
  }
  drawn = null;
  labelsEl.replaceChildren();
  tags = [];
}

/** Draws a part's members (skin brighter), its datums and its centre of mass, and frames the camera on it. */
function drawPart(part: Part, contract: PartContract, label: (d: Datum) => string = (d) => d.id): void {
  clearDrawing();
  const g = new Group();
  const skin: number[] = [];
  const inner: number[] = [];
  for (const b of part.beams) {
    const p = part.nodes[b.a]!;
    const q = part.nodes[b.b]!;
    (b.surface ? skin : inner).push(p.x, p.y, p.z, q.x, q.y, q.z);
  }
  g.add(lines(skin, 0xb4bccb), lines(inner, 0x5d6678, 0.8));
  const extent = Math.max(...[0, 1, 2].map((i) => contract.contacts.bounds.max[i]! - contract.contacts.bounds.min[i]!), 0.2);
  // Many side patches (tank walls) would bury the picture: draw them all, label only the first of each ring of them.
  let sideLabels = 0;
  for (const d of contract.datums) {
    const pts: number[] = [];
    const arrow = Math.max(extent * 0.12, 0.15);
    if (d.kind === 'ring' || d.kind === 'wheel') circle(pts, d.origin, d.axis, d.size);
    if (d.kind === 'patch') {
      const c = d.nodes.map((i) => part.nodes[i]!);
      for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0]] as const) pts.push(c[i]!.x, c[i]!.y, c[i]!.z, c[j]!.x, c[j]!.y, c[j]!.z);
    }
    const len = d.kind === 'axle' ? d.size : arrow;
    pts.push(...d.origin, d.origin[0] + d.axis[0] * len, d.origin[1] + d.axis[1] * len, d.origin[2] + d.axis[2] * len);
    g.add(lines(pts, DATUM_RGB[d.kind]));
    const side = /^side-\d+-(\d+)$/.exec(d.id);
    if (side === null || (side[1] === '0' && sideLabels++ < 3)) tag(label(d), d.kind, d.origin);
  }
  const dot = new Mesh(new SphereGeometry(Math.max(extent * 0.02, 0.03), 16, 12), new MeshStandardMaterial({ color: 0xffffff, emissive: 0x888888 }));
  dot.position.set(...contract.centreOfMass);
  g.add(dot);
  tag(`centre of mass · ${f(contract.mass, 0)} kg`, 'com', contract.centreOfMass);
  drawn = g;
  stage.scene.add(g);
  const lo = contract.contacts.bounds.min;
  const hi = contract.contacts.bounds.max;
  const mid: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const r = Math.max(extent, 0.5) * 1.1;
  stage.camera.far = Math.max(400, r * 20);
  stage.camera.updateProjectionMatrix();
  stage.setView([mid[0] + r * 0.9, mid[1] + r * 0.55, mid[2] + r * 1.1], mid);
}

/** The contract sheet beside the drawing. */
function sheet(c: PartContract): string {
  const rows = c.params
    .filter((d) => c.values[d.key] !== undefined || !d.optional)
    .map((d) => {
      const v = c.values[d.key];
      const lim = [d.min !== undefined ? `${d.minOpen === true ? '>' : '≥'} ${d.min}` : '', d.max !== undefined ? `${d.maxOpen === true ? '<' : '≤'} ${d.max}` : '', d.integer === true ? 'whole' : '', d.choices !== undefined && d.kind === 'number' ? `one of ${d.choices.join(' ')}` : ''].filter((s) => s !== '').join(', ');
      const bad = paramProblem(d, v);
      const shown = Array.isArray(v) ? `${v.length} ${v.length === 1 ? 'entry' : 'entries'}` : String(v);
      return `<tr title="${esc(d.meaning)}"><td>${d.key}</td><td class="${bad === null ? 'ok' : 'bad'}">${esc(shown)}</td><td>${d.unit}</td><td>${lim}</td></tr>`;
    })
    .join('');
  const optional = c.params.filter((d) => d.optional && c.values[d.key] === undefined).map((d) => d.key);
  const datums = c.datums
    .filter((d) => !/^side-\d+-[1-9]/.test(d.id))
    .map((d) => `<tr><td>${d.id}</td><td>${d.kind}</td><td>${fv(d.origin)}</td><td>${fv(d.axis, 2)}</td><td>${f(d.size, d.kind === 'thrust' ? 0 : 3)}</td></tr>`)
    .join('');
  const sides = c.datums.filter((d) => /^side-/.test(d.id)).length;
  const k = c.contacts;
  const b = c.budget;
  return `<h2>${c.type} · parameters</h2><table><tr><th>name</th><th>value</th><th>unit</th><th>limits</th></tr>${rows}</table>`
    + (optional.length > 0 ? `<p>optional, left out: ${optional.join(', ')}</p>` : '')
    + `<h2>Datums (${c.datums.length})</h2><table><tr><th>id</th><th>kind</th><th>origin m</th><th>axis</th><th>size</th></tr>${datums}</table>`
    + (sides > 0 ? `<p>${sides} side patches (side-&lt;bay&gt;-&lt;k&gt;), the first of each bay shown.</p>` : '')
    + `<h2>Mass</h2><table><tr><td>mass</td><td>${f(c.mass, 3)} kg</td></tr><tr><td>centre of mass</td><td>${fv(c.centreOfMass)} m</td></tr></table>`
    + `<h2>Contacts</h2><table><tr><td>skin nodes / members</td><td>${k.surfaceNodes} / ${k.surfaceBeams}</td></tr><tr><td>node radius</td><td>${f(k.nodeRadius.min)}–${f(k.nodeRadius.max)} m</td></tr>`
    + `<tr><td>capsule</td><td>${k.capsule === null ? 'none' : `${fv(k.capsule.a, 2)}–${fv(k.capsule.b, 2)} r ${f(k.capsule.radius, 2)}`}</td></tr><tr><td>wheels</td><td>${k.wheels}</td></tr><tr><td>hull triangles / compartments</td><td>${k.hullTriangles} / ${k.compartments}</td></tr>`
    + `<tr><td>bounds</td><td>${fv(k.bounds.min, 2)} to ${fv(k.bounds.max, 2)}</td></tr></table>`
    + `<h2>Budget</h2><table><tr><td>solver splits per step</td><td>${b.substeps}</td></tr><tr><td>node mass ratio</td><td>${f(b.massRatio, 1)}</td></tr><tr><td>gap</td><td>${f(b.gapDiameter, 3)} m</td></tr><tr><td>stands alone</td><td class="${b.withinBudget ? 'ok' : ''}">${b.withinBudget ? 'yes' : `no: ${esc(b.problems.join('; '))} (a joint part, held by what it joins)`}</td></tr></table>`;
}

// ---- Custom part (plan 018, phase 18.5) ----------------------------------------------------------

let rocketText = '';
let core: Core | null = null;
let run: { flight: Flight; world: World; step: number; beams: LineSegments; pod: number[]; fins: number[][]; bad: number; top: number } | null = null;
const FLIGHT_SCRIPT: ThrottleScript = [{ step: 60, throttle: 1 }, { step: 240, throttle: 0 }];
const FLIGHT_STEPS = 420;
const sceneEl = document.createElement('select');
sceneEl.id = 'scene';

/** The rocket file with fin 0's params changed by `edit`. */
function brokenCopy(edit: (p: CustomParams) => void): string {
  const raw = JSON.parse(rocketText) as { parts: { id: string; params: CustomParams }[] };
  edit(raw.parts.find((p) => p.id === 'fin0')!.params);
  return JSON.stringify(raw, null, 2);
}

/** The three broken exports: what was changed, where it is drawn, and the reason the loader gives. */
function refusals(): { what: string; point: string; reason: string }[] {
  const cases: { what: string; point: string; edit: (p: CustomParams) => void }[] = [
    { what: 'a member names point s9lo1, which is not in the file', point: 'm0', edit: (p) => (p.members[7]!.b = 's9lo1') },
    { what: 'one point weighs 500 kg, the rest 7 kg', point: 's1lo0', edit: (p) => (p.points[10]!.mass = 500) },
    { what: 'a skin panel over a whole grid cell', point: 's0lo1', edit: (p) => {
      for (const id of ['s0lo0', 's0lo2', 's1lo0', 's1lo2']) p.points.find((q) => q.id === id)!.surface = true;
      p.quads = [['s0lo0', 's0lo2', 's1lo2', 's1lo0']];
    } },
  ];
  return cases.map((c) => {
    try {
      loadCraft(brokenCopy(c.edit));
      return { what: c.what, point: c.point, reason: 'loaded (it should have been refused)' };
    } catch (e) {
      return { what: c.what, point: c.point, reason: e instanceof CraftFileError ? `${e.code}: ${e.message}` : String(e) };
    }
  });
}

function stopFlight(): void {
  if (run !== null) run.world.free();
  run = null;
}

function finSpec(): { part: Part; contract: PartContract; params: CustomParams } {
  const spec = parseCraft(rocketText).parts.find((p) => p.id === 'fin0')!;
  const { part, contract } = generatePart(spec);
  return { part, contract, params: spec.params as CustomParams };
}

function showFin(): void {
  const { part, contract, params } = finSpec();
  drawPart(part, contract);
  sheetEl.innerHTML = `<h2>grid-fin-rocket.craft.json · fin0</h2><table><tr><td>type</td><td>custom (version 4)</td></tr><tr><td>points</td><td>${params.points.length}</td></tr><tr><td>members</td><td>${params.members.length}, ${params.material}</td></tr><tr><td>patches</td><td>${(params.patches ?? []).map((p) => p.id).join(', ')}</td></tr><tr><td>air</td><td>${(params.aero ?? []).length} drag station, lattice Cd ${params.aero?.[0]?.coef[1] ?? ''}</td></tr></table>` + sheet(contract);
  statusEl.textContent = `the fin: ${params.points.length} points, ${params.members.length} members, ${f(contract.mass, 0)} kg, ${contract.budget.substeps} splits per step`;
}

function showRefused(): void {
  const { part, contract, params } = finSpec();
  drawPart(part, contract, () => '');
  for (const t of tags) t.el.remove();
  tags = [];
  const rows = refusals();
  for (const [k, r] of rows.entries()) {
    const i = params.points.findIndex((q) => q.id === r.point);
    tag(`${k + 1}`, 'bad', [part.nodes[i]!.x, part.nodes[i]!.y, part.nodes[i]!.z]);
  }
  sheetEl.innerHTML = `<h2>Three broken copies of fin0, refused at load</h2><table>${rows.map((r, k) => `<tr><td>${k + 1}</td><td>${esc(r.what)}</td></tr><tr><td></td><td class="bad">${esc(r.reason)}</td></tr>`).join('')}</table><p>The loader names the part and the reason; nothing reaches the core.</p>`;
  statusEl.textContent = `${rows.filter((r) => !r.reason.startsWith('loaded')).length} of 3 refused`;
}

async function showFlight(): Promise<void> {
  clearDrawing();
  if (core === null) {
    const res = await fetch('./beam_core.wasm');
    if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
    core = await Core.load(await res.arrayBuffer());
  }
  const flight = prepareFlight(rocketText);
  const world = new World(core);
  if (world.apply(flight.setup).rejected !== 0) throw new Error('the core rejected the rocket');
  const g = new Group();
  const beams = lines(new Array(flight.loaded.craft.beams.length * 6).fill(0), 0xb4bccb);
  g.add(beams);
  // The pad: a 32 m grid at ground level.
  const grid: number[] = [];
  for (let k = -16; k <= 16; k += 2) grid.push(k, 0, -16, k, 0, 16, -16, 0, k, 16, 0, k);
  g.add(lines(grid, 0x3a4558, 0.7));
  drawn = g;
  stage.scene.add(g);
  const nodesOf = (id: string): number[] => [...new Set(flight.loaded.craft.tree.find((t) => t.id === id)!.nodeOf)];
  run = { flight, world, step: 0, beams, pod: nodesOf('pod'), fins: [0, 1, 2, 3].map((k) => nodesOf(`fin${k}`)), bad: 0, top: 0 };
  for (const [k] of run.fins.entries()) tag(`fin${k}`, 'patch', [0, 0, 0]);
  tag('pod', 'com', [0, 0, 0]);
  const fins = parseCraft(rocketText).parts.filter((p) => p.type === 'custom').length;
  sheetEl.innerHTML = `<h2>grid-fin-rocket.craft.json</h2><p>The hopper with ${fins} custom grid fins welded to the top bay of its tank, each on a mount patch like a leg's. Three seconds of full thrust, then the engine stops; the run repeats.</p><table id="live"></table>`;
  drawFlight();
}

const meanOf = (ids: number[], pos: Float64Array): V3 => {
  const c = [0, 0, 0];
  for (const n of ids) for (let i = 0; i < 3; i++) c[i]! += pos[3 * n + i]! / ids.length;
  return [c[0]!, c[1]!, c[2]!];
};

/** Updates the rocket's members, tags, camera and the live numbers from the core's positions. */
function drawFlight(): void {
  if (run === null) return;
  const pos = run.world.positions();
  const attr = run.beams.geometry.getAttribute('position') as Float32BufferAttribute;
  const arr = attr.array as Float32Array;
  for (const [k, b] of run.flight.loaded.craft.beams.entries()) {
    for (let i = 0; i < 3; i++) {
      arr[k * 6 + i] = pos[3 * b.a + i]!;
      arr[k * 6 + 3 + i] = pos[3 * b.b + i]!;
    }
  }
  attr.needsUpdate = true;
  run.beams.geometry.computeBoundingSphere();
  const pod = meanOf(run.pod, pos);
  for (const [k, f] of run.fins.entries()) tags[k]!.at.set(...meanOf(f, pos));
  tags[4]!.at.set(...pod);
  run.top = Math.max(run.top, pod[1]);
  const mid: V3 = [pod[0], pod[1] - 2.5, pod[2]];
  stage.setView([mid[0] + 11, mid[1] + 5, mid[2] + 14], mid);
  const throttle = run.step >= 60 && run.step < 240 ? 'full' : 'off';
  const live = document.getElementById('live');
  if (live !== null) live.innerHTML = `<tr><td>time</td><td>${f(run.step / 60, 2)} s</td></tr><tr><td>engine</td><td>${throttle}</td></tr><tr><td>pod height</td><td>${f(pod[1], 1)} m (top ${f(run.top, 1)} m)</td></tr><tr><td>yield, break or freeze</td><td class="${run.bad === 0 ? 'ok' : 'bad'}">${run.bad}</td></tr>`;
  statusEl.textContent = `four-fin rocket · ${f(run.step / 60, 2)} s · ${f(pod[1], 1)} m · ${run.bad === 0 ? 'nothing yielded' : `${run.bad} events`}`;
}

function stepFlight(): void {
  if (run === null) return;
  if (run.step >= FLIGHT_STEPS) {
    void showFlight();
    return;
  }
  const cmds = new CommandBatch();
  flightCommands(cmds, run.flight, FLIGHT_SCRIPT, run.step);
  if (cmds.count > 0) run.world.apply(cmds);
  run.world.step();
  for (const e of run.world.events()) if (e.kind === EVENT_YIELD || e.kind === EVENT_BREAK || e.kind === EVENT_FREEZE) run.bad++;
  run.step++;
  drawFlight();
}

async function showCustom(scene: SceneId): Promise<void> {
  stopFlight();
  if (rocketText === '') {
    const res = await fetch('./grid-fin-rocket.craft.json');
    if (!res.ok) throw new Error(`could not load grid-fin-rocket.craft.json (${res.status})`);
    rocketText = await res.text();
  }
  if (scene === 'fin') showFin();
  else if (scene === 'refused') showRefused();
  else await showFlight();
}

// ---- Consumer recipe (plan 018, phase 18.6) ------------------------------------------------------

const exportEl = document.createElement('select');
exportEl.id = 'export';

const v3mm = (v: readonly number[]): string => `(${v.map((x) => x.toFixed(1)).join(', ')})`;

function showRecipe(type: CraftPartType, which: 'matching' | 'mismatched'): void {
  const { part, contract } = generatePart(PART_EXAMPLES[type]);
  const cad: CadPart = exampleExports(contract)[which];
  const result = checkConformance(contract, cad);
  const bad = new Map<string, string[]>();
  for (const i of result.issues) bad.set(i.id, [...(bad.get(i.id) ?? []), i.kind]);
  drawPart(part, contract, (d) => (bad.has(d.id) ? `✗ ${d.id}: ${bad.get(d.id)!.join(', ')}` : `✓ ${d.id}`));
  for (const t of tags) if (t.el.textContent?.startsWith('✗')) t.el.className = 'tag bad';
  const sheet = contractToCad(contract);
  const params = sheet.params.filter((p) => typeof p.value !== 'object').map((p) => `<tr title="${esc(p.meaning)}"><td>${p.key}</td><td>${esc(String(p.value))}</td><td>${p.unit}</td></tr>`).join('');
  const shown = cad.datums.filter((d) => !/^side-\d+-[1-6]$/.test(d.id));
  const datums = shown.map((d) => `<tr><td class="${bad.has(d.id) ? 'bad' : 'ok'}">${d.id}</td><td>${d.kind}</td><td>${v3mm(d.origin)}</td><td>(${d.axis.map((x) => x.toFixed(3)).join(', ')})</td><td>${d.size.toFixed(1)}</td></tr>`).join('');
  const issues = result.issues.map((i) => `<tr><td class="bad">${esc(i.detail)}</td></tr>`).join('');
  sheetEl.innerHTML = `<h2>${which === 'matching' ? 'A matching' : 'A mismatched'} CAD export · ${type}</h2>`
    + `<p class="${result.ok ? 'ok' : 'bad'}">${result.ok ? `conforms: ${result.checked} of ${contract.datums.length} datums agree, mass and centre of mass agree` : `does not conform: ${result.issues.length} difference${result.issues.length === 1 ? '' : 's'}`}</p>`
    + (issues === '' ? '' : `<table>${issues}</table>`)
    + `<h2>The CAD export (mm, Z up)</h2><table><tr><th>id</th><th>kind</th><th>origin mm</th><th>axis</th><th>size</th></tr>${datums}</table>`
    + (shown.length < cad.datums.length ? `<p>${cad.datums.length - shown.length} more side patches not listed.</p>` : '')
    + `<h2>The CAD sheet, from the contract alone</h2><table><tr><th>name</th><th>value</th><th>unit</th></tr>${params}</table>`;
  statusEl.textContent = `${type}, ${which} export: ${result.ok ? 'conforms' : `${result.issues.length} differences`}`;
}

function showContract(type: CraftPartType): void {
  const { part, contract } = generatePart(PART_EXAMPLES[type]);
  drawPart(part, contract);
  sheetEl.innerHTML = sheet(contract);
  statusEl.textContent = `${type}: ${contract.datums.length} datums, ${f(contract.mass, 0)} kg`;
}

function show(): void {
  const view = VIEWS.find((v) => v.id === viewEl.value) ?? VIEWS[0]!;
  captionEl.textContent = view.caption;
  const url = new URL(location.href);
  url.searchParams.set('view', view.id);
  const custom = view.id === 'custom';
  const recipe = view.id === 'recipe';
  $('partbox').style.display = custom ? 'none' : '';
  sceneEl.style.display = custom ? '' : 'none';
  exportEl.style.display = recipe ? '' : 'none';
  if (custom) url.searchParams.set('scene', sceneEl.value);
  else url.searchParams.set('part', partEl.value);
  if (recipe) url.searchParams.set('export', exportEl.value);
  history.replaceState(null, '', url);
  document.documentElement.dataset['subject'] = 'off';
  if (custom) {
    setState('loading');
    showCustom(sceneEl.value as SceneId).then(() => setState('ready'), (e: unknown) => setState(`error: ${e instanceof Error ? e.message : String(e)}`));
    return;
  }
  stopFlight();
  if (recipe) showRecipe(partEl.value as CraftPartType, exportEl.value as 'matching' | 'mismatched');
  else showContract(partEl.value as CraftPartType);
}

/** Places the labels, and marks the page `data-subject="on"` when every label (so every datum named and the centre of mass) is inside the picture. */
function placeTags(): void {
  const r = canvas.getBoundingClientRect();
  let inside = 0;
  for (const t of tags) {
    const s = t.at.clone().project(stage.camera);
    if (s.z > 1 || s.x < -1.1 || s.x > 1.1 || s.y < -1.1 || s.y > 1.1) {
      t.el.style.display = 'none';
      continue;
    }
    if (s.x > -0.95 && s.x < 0.95 && s.y > -0.95 && s.y < 0.95) inside++;
    t.el.style.display = '';
    t.el.style.left = `${((s.x + 1) / 2) * r.width}px`;
    t.el.style.top = `${((1 - s.y) / 2) * r.height}px`;
  }
  document.documentElement.dataset['subject'] = tags.length > 0 && inside === tags.length ? 'on' : 'off';
}

function frame(): void {
  stepFlight();
  stage.controls.update();
  stage.render();
  placeTags();
  requestAnimationFrame(frame);
}

/** The contract of every part type and the hash of its compiled bytes, as the unit test computes them. */
async function report(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const type of PART_TYPES) {
    const { part, contract } = generatePart(PART_EXAMPLES[type]);
    const batch = new CommandBatch();
    compilePart(batch, part);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', batch.bytes.slice()));
    const hex = [...digest.slice(0, 8)].map((x) => x.toString(16).padStart(2, '0')).join('');
    out[type] = { bytes: hex, mass: contract.mass, centreOfMass: contract.centreOfMass, datums: contract.datums.map((d) => d.id).join(' ') };
  }
  return out;
}

async function main(): Promise<void> {
  for (const v of VIEWS) viewEl.add(new Option(v.label, v.id));
  for (const t of PART_TYPES) partEl.add(new Option(t, t));
  viewEl.value = VIEWS.some((v) => v.id === params.get('view')) ? params.get('view')! : 'contract';
  partEl.value = (PART_TYPES as readonly string[]).includes(params.get('part') ?? '') ? params.get('part')! : 'engine';
  for (const sc of SCENES) sceneEl.add(new Option(sc.label, sc.id));
  sceneEl.value = SCENES.some((sc) => sc.id === params.get('scene')) ? params.get('scene')! : 'fin';
  for (const e of ['matching', 'mismatched']) exportEl.add(new Option(`${e} CAD export`, e));
  exportEl.value = params.get('export') === 'mismatched' ? 'mismatched' : 'matching';
  $('extra').append(sceneEl, exportEl);
  document.documentElement.dataset['backend'] = await stage.init();
  stage.resize();
  // `?spin=1` turns the camera slowly round the part (the demo videos).
  stage.controls.autoRotate = params.get('spin') === '1';
  stage.controls.autoRotateSpeed = 1.2;
  addEventListener('resize', () => stage.resize());
  viewEl.addEventListener('change', show);
  partEl.addEventListener('change', show);
  sceneEl.addEventListener('change', show);
  exportEl.addEventListener('change', show);
  show();
  setState('ready');
  requestAnimationFrame(frame);
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok: true, view: viewEl.value, contracts: await report() }) });
}

main().catch(async (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  setState(`error: ${msg}`);
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok: false, error: msg }) });
});
