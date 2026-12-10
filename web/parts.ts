/**
 * Purpose: plan 018. The "Parts" page: what a part generator promises and how a part made outside ribcage keeps it.
 * View "Part contract" (18.2) draws any part with its datums (rings, mount patches, axles, wheels, thrust lines), its
 * centre of mass and the contract sheet beside it, all read from `src/parts/contract.ts`, the code the tests run.
 * Value: a person sees the contract a CAD drawing must match, on the same numbers the unit tests pin.
 * Query: `?view=contract`, `?part=<type>`, `?spin=1` (turn the camera slowly), `?report=1` (post the contract of every part type to `POST /result`), `?webgl=1`.
 */

import { BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three/webgpu';
import { CommandBatch } from '../src/commands.ts';
import { PART_TYPES, type CraftPartType } from '../src/parts/craft-file.ts';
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
];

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
      return `<tr title="${esc(d.meaning)}"><td>${d.key}</td><td class="${bad === null ? 'ok' : 'bad'}">${esc(String(v))}</td><td>${d.unit}</td><td>${lim}</td></tr>`;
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
  url.searchParams.set('part', partEl.value);
  history.replaceState(null, '', url);
  showContract(partEl.value as CraftPartType);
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
  document.documentElement.dataset['backend'] = await stage.init();
  stage.resize();
  // `?spin=1` turns the camera slowly round the part (the demo videos).
  stage.controls.autoRotate = params.get('spin') === '1';
  stage.controls.autoRotateSpeed = 1.2;
  addEventListener('resize', () => stage.resize());
  viewEl.addEventListener('change', show);
  partEl.addEventListener('change', show);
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
