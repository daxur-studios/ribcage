/**
 * Purpose: the Events page (plan 024, phase 24.6). It replays a committed crash recording and shows
 * what `EventStream` reports: a live log (step, kind, size, vessels, place), filters by kind, vessel
 * and minimum size, rings where events happen, sparks, dust and spray from the game-fx example, and
 * generated sound that starts off. "Replay twice and compare" runs the same crash twice from scratch
 * and shows an FNV-1a 64 digest of each run's event bytes side by side.
 * Value: the way to see the event layer working, and the check that it is deterministic: the two
 * digests match, and for the three crashes here they equal the native digests of
 * `core/tests/event_bytes.rs`.
 * Query: `?scene=<name>`, `?pkg=1` loads the library from the packed package (`dist/pkg/`, the output
 * of `pnpm build:package`) instead of the compiled `src/`, `?report=1` runs the twice replay at once
 * and posts the result to `POST /result` (test/events-browser.test.ts), `?speed=<n>`, `?paused=1` starts paused (the demo video).
 * Notes: events are only read; nothing here writes to the world. Sound needs a click first, as
 * browsers require, so it starts off.
 */

import type * as Lib from '../src/index.ts';
import type * as Fx from '../src/examples/game-fx.ts';

interface SceneInfo {
  name: string;
  label: string;
  /** The digest `core/tests/event_bytes.rs` and `test/event-bytes.test.ts` hold for this crash. */
  native: bigint;
}

const SCENES: readonly SceneInfo[] = [
  { name: 'catch-ram-crush', label: 'A ram crushes a tower', native: 0x925b_14c2_a6ac_ca24n },
  { name: 'weak-bridge', label: 'A weak bridge breaks', native: 0x4491_155b_b438_425en },
  { name: 'raft-breach', label: 'A raft is breached', native: 0xf4e5_1361_1db9_48c3n },
];

const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('canvas');
const plainEl = $('plain');
const statusEl = $('status');
const countsEl = $('counts');
const logEl = $('log');
const kindsEl = $('kinds');
const sceneEl = $<HTMLSelectElement>('scene');
const viewEl = $<HTMLSelectElement>('view');
const speedEl = $<HTMLSelectElement>('speed');
const pauseEl = $<HTMLButtonElement>('pause');
const restartEl = $<HTMLButtonElement>('restart');
const soundEl = $<HTMLButtonElement>('sound');
const twiceBtn = $<HTMLButtonElement>('twiceBtn');
const vesselEl = $<HTMLSelectElement>('vessel');
const minEl = $<HTMLInputElement>('minsize');
const twiceEl = $('twice');
const verdictEl = $('verdict');
const twiceTable = $('twiceTable');

const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;
const reporting = params.get('report') === '1';
const usePackage = params.get('pkg') === '1';

function fail(message: string): void {
  plainEl.textContent = `Could not start: ${message}`;
  document.documentElement.dataset['errors'] = message;
  if (reporting) void fetch('/result', { method: 'POST', body: JSON.stringify({ ok: false, error: message, pkg: usePackage }) });
}
window.addEventListener('error', (e) => fail(String(e.message)));
window.addEventListener('unhandledrejection', (e) => fail(String((e.reason as Error | undefined)?.message ?? e.reason)));

// The library comes from the compiled src/ or, with ?pkg=1, from the package's own files.
const lib = (await import(usePackage ? '../pkg/index.js' : '../src/index.js')) as typeof Lib;
const fxLib = (await import(usePackage ? '../pkg/examples/game-fx.js' : '../src/examples/game-fx.js')) as typeof Fx;
const { Core, World, EventStream, Player, decodeRecording, EVENT_NAMES, EVENT_KIND_MAX, ANY_EVENT, NO_VESSEL, IMPACT_GROUND, NODE_ALIVE, beamIsLive } = lib;
type GameEventT = Lib.GameEvent;

// --- the log's rows ------------------------------------------------------------------------------

interface Row {
  seq: number;
  step: number;
  kind: number;
  size: number;
  vesselA: number;
  vesselB: number;
  x: number;
  y: number;
  z: number;
}

/** Kinds that report a body's rest state rather than something that happened to it; off by default. */
const QUIET = new Set([3, 4, 5, 11, 12]);
const KIND_COLOR = ['#888', '#ffd24a', '#ff4d3d', '#9aa3b2', '#9aa3b2', '#9aa3b2', '#c18bff', '#c18bff', '#4aa3ff', '#6fdc8c', '#ff8a3c', '#9aa3b2', '#9aa3b2', '#ffb347', '#4ad0ff', '#6fdc8c'];
const MAX_ROWS = 50_000;
const SHOWN = 250;

const kindOn: boolean[] = [];
const kindCount: number[] = [];
const kindNumEls: HTMLElement[] = [];
for (let k = 0; k <= EVENT_KIND_MAX; k++) {
  kindOn.push(!QUIET.has(k));
  kindCount.push(0);
}
let logDirty = true;
for (let k = 1; k <= EVENT_KIND_MAX; k++) {
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = kindOn[k];
  box.dataset['kind'] = String(k);
  box.addEventListener('change', () => {
    kindOn[k] = box.checked;
    logDirty = true;
  });
  const text = document.createElement('span');
  text.textContent = EVENT_NAMES[k];
  text.style.color = KIND_COLOR[k];
  const n = document.createElement('span');
  n.className = 'n';
  n.textContent = '0';
  kindNumEls[k] = n;
  label.append(box, text, n);
  kindsEl.append(label);
}

let rows: Row[] = [];
let seqNo = 0;
const vesselsSeen = new Set<number>();
let vesselFilter = -1;
let minSize = 0;

function passes(r: Row): boolean {
  if (!kindOn[r.kind]) return false;
  if (!(r.size >= minSize)) return false;
  if (vesselFilter >= 0 && r.vesselA !== vesselFilter && r.vesselB !== vesselFilter) return false;
  return true;
}

vesselEl.addEventListener('change', () => {
  vesselFilter = vesselEl.value === 'any' ? -1 : Number(vesselEl.value);
  logDirty = true;
});
minEl.addEventListener('input', () => {
  minSize = Math.max(0, Number(minEl.value) || 0);
  logDirty = true;
});

function vesselName(v: number): string {
  return v === NO_VESSEL ? '-' : v === IMPACT_GROUND ? 'ground' : String(v);
}
const fmt = (v: number, d: number): string => (Number.isFinite(v) ? v.toFixed(d) : '-');
const sizeText = (r: Row): string => (r.size === 0 ? '-' : r.size >= 100 ? r.size.toFixed(0) : r.size >= 1 ? r.size.toFixed(1) : r.size.toPrecision(2));

function renderLog(): void {
  logDirty = false;
  const out: string[] = [];
  let shown = 0;
  let total = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (!passes(r)) continue;
    total++;
    if (shown >= SHOWN) continue;
    shown++;
    const place = Number.isFinite(r.x) ? `${fmt(r.x, 1)}, ${fmt(r.y, 1)}, ${fmt(r.z, 1)}` : '-';
    out.push(`<tr><td>${r.step}</td><td style="color:${KIND_COLOR[r.kind]}">${EVENT_NAMES[r.kind]}</td><td>${sizeText(r)}</td><td>${vesselName(r.vesselA)} / ${vesselName(r.vesselB)}</td><td>${place}</td></tr>`);
  }
  logEl.innerHTML = `<table><thead><tr><th>step</th><th>kind</th><th>size</th><th>vessels</th><th>place (m)</th></tr></thead><tbody>${out.join('')}</tbody></table>`;
  countsEl.textContent = `${total} of ${rows.length} events match the filters${total > shown ? `; the newest ${shown} are listed` : ''}.`;
  for (let k = 1; k <= EVENT_KIND_MAX; k++) kindNumEls[k].textContent = String(kindCount[k]);
}

// --- the live world --------------------------------------------------------------------------------

interface Ring {
  x: number;
  y: number;
  z: number;
  size: number;
  kind: number;
  step: number;
}

let core: Lib.Core;
let sceneInfo = SCENES[0];
let world: Lib.World | null = null;
let player: Lib.Player | null = null;
let stream: Lib.EventStream | null = null;
let fx: Fx.GameFx | null = null;
let rings: Ring[] = [];
let paused = params.get('paused') === '1';
let busy = false;
let carry = 0;
let soundOn = false;
let audio: AudioContext | null = null;
let audioSink: Fx.WebAudioSink | null = null;
let tonesHeard = 0;

const recordings = new Map<string, Uint8Array>();
async function recording(name: string): Promise<Uint8Array> {
  let d = recordings.get(name);
  if (d === undefined) {
    const res = await fetch(`./${name}.rcrd`);
    if (!res.ok) throw new Error(`could not load ${name}.rcrd (${res.status})`);
    d = new Uint8Array(await res.arrayBuffer());
    recordings.set(name, d);
  }
  return d;
}

function onEvent(e: GameEventT): void {
  kindCount[e.kind]++;
  const r: Row = { seq: seqNo++, step: e.step, kind: e.kind, size: e.size, vesselA: e.vesselA, vesselB: e.vesselB, x: e.x, y: e.y, z: e.z };
  rows.push(r);
  if (rows.length > MAX_ROWS) rows = rows.slice(rows.length - MAX_ROWS / 2);
  for (const v of [e.vesselA, e.vesselB]) {
    if (v !== NO_VESSEL && v !== IMPACT_GROUND && !vesselsSeen.has(v)) {
      vesselsSeen.add(v);
      const o = document.createElement('option');
      o.value = String(v);
      o.textContent = `vessel ${v}`;
      // Keep the list in vessel order.
      const after = [...vesselEl.options].find((x) => x.value !== 'any' && Number(x.value) > v);
      vesselEl.insertBefore(o, after ?? null);
    }
  }
  if (Number.isFinite(e.x) && passes(r) && e.kind !== 4 && e.kind !== 5) rings.push({ x: e.x, y: e.y, z: e.z, size: e.size, kind: e.kind, step: e.step });
  logDirty = true;
}

async function openScene(info: SceneInfo): Promise<void> {
  sceneInfo = info;
  const data = await recording(info.name);
  if (world !== null) world.free();
  world = new World(core);
  player = new Player(world, decodeRecording(data));
  player.start();
  stream = EventStream.of(world);
  rows = [];
  seqNo = 0;
  rings = [];
  kindCount.fill(0);
  tonesHeard = 0;
  vesselsSeen.clear();
  while (vesselEl.options.length > 1) vesselEl.remove(1);
  vesselEl.value = 'any';
  vesselFilter = -1;
  stream.on(ANY_EVENT, onEvent);
  fx = new fxLib.GameFx(stream, {
    sink: {
      play: (t) => {
        if (soundOn && audioSink !== null) {
          tonesHeard++;
          audioSink.play(t);
        }
      },
    },
  });
  carry = 0;
  bounds = null;
  logDirty = true;
}

// --- drawing -------------------------------------------------------------------------------------

let bounds: [number, number, number, number] | null = null;
const ctx = canvas.getContext('2d')!;

function axes(): [number, number, number] {
  // The horizontal axis, the vertical axis, and the sign of the vertical (a top view puts +z at the bottom).
  const v = viewEl.value;
  return v === 'xy' ? [0, 1, 1] : v === 'zy' ? [2, 1, 1] : [0, 2, -1];
}

viewEl.addEventListener('change', () => (bounds = null));

function draw(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0b0e13';
  ctx.fillRect(0, 0, w, h);
  if (world === null) return;
  const [ax, ay, sgn] = axes();
  const snap = world.snapshot();
  const pos = snap.positions;
  const flags = snap.nodeFlags;
  const nodes = flags.length;
  // Fit the view to every place the craft has been, so it does not jump.
  const b: [number, number, number, number] = bounds ?? [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < nodes; i++) {
    if (!(flags[i] & NODE_ALIVE)) continue;
    const u = pos[i * 3 + ax];
    const v = pos[i * 3 + ay] * sgn;
    if (u < b[0]) b[0] = u;
    if (u > b[1]) b[1] = u;
    if (v < b[2]) b[2] = v;
    if (v > b[3]) b[3] = v;
  }
  if (!(b[1] >= b[0])) return;
  if (ay === 1) b[2] = Math.min(b[2], -0.5);
  bounds = b;
  const pad = 28;
  const scale = Math.min((w - 2 * pad) / Math.max(b[1] - b[0], 1), (h - 2 * pad) / Math.max(b[3] - b[2], 1));
  const cx = (b[0] + b[1]) / 2;
  const cy = (b[2] + b[3]) / 2;
  const px = (u: number): number => w / 2 + (u - cx) * scale;
  const py = (v: number): number => h / 2 - (v - cy) * scale;
  const at = (x: number, y: number, z: number): [number, number] => {
    const p = [x, y, z];
    return [px(p[ax]), py(p[ay] * sgn)];
  };
  // The ground line in the side and front views.
  if (ay === 1) {
    ctx.strokeStyle = '#3a4252';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, py(0));
    ctx.lineTo(w, py(0));
    ctx.stroke();
  }
  // Beams, dimmed when a vessel filter is set and neither end is on that vessel.
  const beams = snap.beams;
  const vessels = vesselFilter >= 0 ? core.nodeVesselView(world.host).slice() : null;
  ctx.lineWidth = 1.5;
  for (let i = 0; i < beams.flags.length; i++) {
    if (!beamIsLive(beams.flags[i])) continue;
    const a = beams.ends[i * 2];
    const c = beams.ends[i * 2 + 1];
    const s = Math.min(1, Math.abs(beams.ratio[i]));
    const mine = vessels === null || vessels[a] === vesselFilter || vessels[c] === vesselFilter;
    ctx.globalAlpha = mine ? 1 : 0.18;
    ctx.strokeStyle = s > 0.8 ? `rgb(255,${Math.round(210 - 160 * ((s - 0.8) / 0.2))},60)` : '#7fb2e5';
    ctx.beginPath();
    ctx.moveTo(px(pos[a * 3 + ax]), py(pos[a * 3 + ay] * sgn));
    ctx.lineTo(px(pos[c * 3 + ax]), py(pos[c * 3 + ay] * sgn));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // Event rings that pass the filters; they fade over 45 steps.
  const stepNow = Number(world.stepCount);
  rings = rings.filter((r) => stepNow - r.step < 45);
  for (const r of rings) {
    const age = (stepNow - r.step) / 45;
    const [x, y] = at(r.x, r.y, r.z);
    ctx.globalAlpha = 1 - age;
    ctx.strokeStyle = KIND_COLOR[r.kind];
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 5 + Math.min(18, Math.log10(1 + r.size * 20) * 5) + age * 14, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // Particles from the example: sparks, dust, spray.
  if (fx !== null) {
    for (let i = 0; i < fx.life.length; i++) {
      if (fx.life[i] <= 0) continue;
      const [x, y] = at(fx.pos[i * 3], fx.pos[i * 3 + 1], fx.pos[i * 3 + 2]);
      const k = fx.kind[i];
      ctx.fillStyle = k === fxLib.SPARK ? '#ffcf5a' : k === fxLib.DUST ? '#9a8f80' : '#7fd0ff';
      ctx.globalAlpha = Math.min(1, fx.life[i] * 1.5);
      ctx.fillRect(x - 1, y - 1, k === fxLib.DUST ? 3 : 2, k === fxLib.DUST ? 3 : 2);
    }
    ctx.globalAlpha = 1;
  }
}

// --- play --------------------------------------------------------------------------------------------

function status(): void {
  if (world === null || player === null || stream === null || fx === null) return;
  const tones = fx.played.thud + fx.played.scrape + fx.played.snap + fx.played.creak + fx.played.splash;
  plainEl.innerHTML = `<b>${sceneInfo.label}</b>: step ${player.step}${player.done ? ' (end of the recording)' : ''}, ${rows.length} events, ${tones} sounds made, sound ${soundOn ? 'on' : 'off'}.`;
  statusEl.textContent = `step ${player.step}; ${stream.total} events pulled; ${stream.overflow} dropped past the caps; ${tonesHeard} tones played; state ${hex(world.stateHash)}${player.mismatch ? '; the replay differs at step ' + player.mismatch.step : ''}`;
}

function frame(): void {
  if (!busy && !paused && world !== null && player !== null && stream !== null && fx !== null) {
    carry += Number(speedEl.value);
    const n = Math.floor(carry);
    carry -= n;
    for (let i = 0; i < n && !player.done; i++) {
      player.advance();
      stream.pull();
      fx.update();
    }
  }
  if (logDirty) renderLog();
  draw();
  status();
  requestAnimationFrame(frame);
}

// --- replay twice -------------------------------------------------------------------------------------

const PRIME = 0x0000_0100_0000_01b3n;
const MASK = (1n << 64n) - 1n;
function feed(h: bigint, bytes: Uint8Array): bigint {
  for (const b of bytes) h = ((h ^ BigInt(b)) * PRIME) & MASK;
  return h;
}
const bytesOf = (v: DataView): Uint8Array => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

interface RunResult {
  steps: number;
  events: number;
  /** FNV-1a 64 over, after every step, the four counts then the event, impact and splash bytes (`test/event-bytes.test.ts`). */
  digest: bigint;
  /** The first and last event, as the log shows them. */
  first: string;
  last: string;
  stateHash: bigint;
  ms: number;
  mismatch: boolean;
}

async function headlessRun(info: SceneInfo, progress: (step: number, steps: number) => void): Promise<RunResult> {
  const t0 = performance.now();
  const rec = decodeRecording(await recording(info.name));
  const w = new World(core);
  try {
    const p = new Player(w, rec);
    p.start();
    const es = EventStream.of(w);
    let events = 0;
    let first = '';
    let last = '';
    es.on(ANY_EVENT, (e) => {
      events++;
      const line = `step ${e.step} ${EVENT_NAMES[e.kind]} size ${e.size.toPrecision(4)}`;
      if (first === '') first = line;
      last = line;
    });
    let h = 0xcbf2_9ce4_8422_2325n;
    const counts = new Uint8Array(16);
    const cv = new DataView(counts.buffer);
    let lastYield = performance.now();
    while (!p.done) {
      p.advance();
      es.pull();
      const e = core.eventsView(w.host);
      const i = core.impactsView(w.host);
      const s = core.splashesView(w.host);
      cv.setUint32(0, e.byteLength / 24, true);
      cv.setUint32(4, i.byteLength / 64, true);
      cv.setUint32(8, s.byteLength / 48, true);
      cv.setUint32(12, core.eventOverflow(w.host), true);
      h = feed(h, counts);
      h = feed(h, bytesOf(e));
      h = feed(h, bytesOf(i));
      h = feed(h, bytesOf(s));
      if (performance.now() - lastYield > 40) {
        progress(p.step, rec.steps);
        await new Promise((r) => setTimeout(r, 0));
        lastYield = performance.now();
      }
    }
    return { steps: p.step, events, digest: h, first, last, stateHash: w.stateHash, ms: performance.now() - t0, mismatch: p.mismatch !== null };
  } finally {
    w.free();
  }
}

interface Twice {
  scene: string;
  runs: RunResult[];
  match: boolean;
  native: bigint;
  nativeMatch: boolean;
}

async function replayTwice(): Promise<Twice> {
  busy = true;
  twiceBtn.disabled = true;
  twiceEl.hidden = false;
  verdictEl.className = '';
  const info = sceneInfo;
  const runs: RunResult[] = [];
  try {
    for (let r = 1; r <= 2; r++) {
      verdictEl.textContent = `Replaying ${info.label}, run ${r} of 2...`;
      runs.push(await headlessRun(info, (s, n) => (verdictEl.textContent = `Replaying ${info.label}, run ${r} of 2: step ${s} of ${n}`)));
    }
  } finally {
    busy = false;
    twiceBtn.disabled = false;
  }
  const [a, b] = runs;
  const match = a.digest === b.digest && a.events === b.events && a.stateHash === b.stateHash && !a.mismatch && !b.mismatch;
  const nativeMatch = a.digest === info.native && b.digest === info.native;
  verdictEl.textContent = match ? `Match: both runs gave the same ${a.events} events, byte for byte.` : 'DIFFERENT: the two runs gave different event bytes.';
  verdictEl.className = match ? 'ok' : 'bad';
  const row = (name: string, f: (r: RunResult) => string): string => `<tr><th>${name}</th><td>${f(a)}</td><td>${f(b)}</td></tr>`;
  twiceTable.innerHTML =
    `<thead><tr><th></th><th>Run 1</th><th>Run 2</th></tr></thead><tbody>` +
    row('steps', (r) => String(r.steps)) +
    row('events', (r) => String(r.events)) +
    row('first event', (r) => r.first) +
    row('last event', (r) => r.last) +
    row('event digest', (r) => `<span class="digest">${hex(r.digest)}</span>`) +
    row('end state', (r) => hex(r.stateHash)) +
    `<tr><th>reference digest</th><td colspan="2">${hex(info.native)} ${nativeMatch ? '(both runs equal it)' : '(NOT equal)'}</td></tr></tbody>`;
  twiceEl.dataset['match'] = String(match);
  return { scene: info.name, runs, match, native: info.native, nativeMatch };
}

// --- start ------------------------------------------------------------------------------------------

for (const s of SCENES) {
  const o = document.createElement('option');
  o.value = s.name;
  o.textContent = s.label;
  sceneEl.append(o);
}
const wanted = SCENES.find((s) => s.name === params.get('scene'));
if (wanted) sceneEl.value = wanted.name;
const wantedSpeed = params.get('speed');
if (wantedSpeed !== null && [...speedEl.options].some((o) => o.value === wantedSpeed)) speedEl.value = wantedSpeed;

sceneEl.addEventListener('change', () => void openScene(SCENES.find((s) => s.name === sceneEl.value) ?? SCENES[0]).catch((e) => fail(String(e))));
restartEl.addEventListener('click', () => void openScene(sceneInfo).catch((e) => fail(String(e))));
pauseEl.textContent = paused ? 'Play' : 'Pause';
pauseEl.addEventListener('click', () => {
  paused = !paused;
  pauseEl.textContent = paused ? 'Play' : 'Pause';
});
soundEl.addEventListener('click', () => {
  soundOn = !soundOn;
  if (soundOn && audio === null) {
    audio = new AudioContext();
    audioSink = fxLib.webAudioSink(audio);
  }
  if (soundOn) void audio?.resume();
  soundEl.textContent = `Sound: ${soundOn ? 'on' : 'off'}`;
  soundEl.setAttribute('aria-pressed', String(soundOn));
});
twiceBtn.addEventListener('click', () => void replayTwice().catch((e) => fail(String(e))));

try {
  const res = await fetch(usePackage ? '../pkg/beam_core.wasm' : './beam_core.wasm');
  if (!res.ok) throw new Error(`could not load the core (${res.status})`);
  core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  await openScene(SCENES.find((s) => s.name === sceneEl.value) ?? SCENES[0]);
  document.documentElement.dataset['ready'] = '1';
  requestAnimationFrame(frame);
  if (reporting) {
    const result = await replayTwice();
    await fetch('/result', {
      method: 'POST',
      body: JSON.stringify({
        ok: result.match && result.nativeMatch,
        pkg: usePackage,
        scene: result.scene,
        match: result.match,
        nativeMatch: result.nativeMatch,
        digests: result.runs.map((r) => hex(r.digest)),
        native: hex(result.native),
        events: result.runs.map((r) => r.events),
        steps: result.runs.map((r) => r.steps),
        ms: result.runs.map((r) => Math.round(r.ms)),
        liveEvents: rows.length,
      }),
    });
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
