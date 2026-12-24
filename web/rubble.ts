/**
 * Purpose: the Rubble field page (Plan 038, phase 38.5): drive a rover through a field covered in
 * loose pieces, crash two more, set off a blast, and choose what happens to the wreckage.
 * Value: shows live which pieces are awake, rigid or asleep and what a step costs. The physics runs
 * in its own worker with three pool workers, the way a game is meant to run it, and `Wreckage`
 * works on what the worker sends back.
 */
import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CommandBatch } from '../src/commands.ts';
import { EVENT_BREAK, EVENT_VESSEL_RETIRED, NODE_ALIVE, NODE_PARKED, type BodyView, type SegmentView, type SleepView, type VesselView } from '../src/core.ts';
import { Pace } from '../src/pace.ts';
import { rubbleScene, RUBBLE_BLAST_KG, RUBBLE_BLAST_REACH, RUBBLE_LOOSE, RUBBLE_PIECES, type RubbleRocks, type RubbleScene } from '../src/rubble-scene.ts';
import { SimClient } from '../src/sim-client.ts';
import type { ReadSpec } from '../src/sim-host.ts';
import type { Snapshot } from '../src/world.ts';
import { capPieces, fadeAfter, trimWhenBusy, Wreckage, WreckageFeed, type WreckagePolicy } from '../src/wreckage.ts';
import { bodyRests, RubbleView } from './rubble-view.ts';

const el = (id: string): HTMLElement => document.getElementById(id)!;
const button = (id: string): HTMLButtonElement => el(id) as HTMLButtonElement;
const canvas = el('view') as HTMLCanvasElement;
const query = new URLSearchParams(location.search);
const STEP = 1 / 60;
/** A 60 Hz frame, ms: the graph's line. */
const FRAME = 1000 / 60;
const POLICIES: Record<string, WreckagePolicy[]> = { keep: [], fade: [fadeAfter(5)], cap: [capPieces(5)], busy: [trimWhenBusy(8)] };
const READS: ReadSpec[] = [...WreckageFeed.READS, ['sleep'], ['segments'], ['deformGrid']];

async function start(): Promise<void> {
  const renderer = new T.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  await renderer.init();
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error('The physics file is missing.');
  const sim = await SimClient.start({
    wasm: await res.arrayBuffer(), pool: Number(query.get('pool') ?? 3),
    simUrl: new URL('../src/sim-worker.js', import.meta.url), poolUrl: new URL('../src/pool-worker.js', import.meta.url),
  });

  const world = new T.Scene();
  const haze = new T.Color(0xc3cdd0);
  world.background = haze;
  world.fog = new T.Fog(haze, 60, 190);
  const camera = new T.PerspectiveCamera(50, 1, 0.1, 400);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.minDistance = 4;
  controls.maxDistance = 90;
  controls.maxPolarAngle = 1.5;
  const sun = new T.DirectionalLight(0xffeccb, 3.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -38, right: 38, top: 38, bottom: -38, near: 1, far: 160 });
  sun.shadow.normalBias = 0.05;
  world.add(sun, sun.target, new T.HemisphereLight(0xd6e4ee, 0x8a7c5e, 1.5));

  const count = Number(query.get('pieces') ?? RUBBLE_PIECES);
  let scene: RubbleScene, view: RubbleView, feed: WreckageFeed, wreckage: Wreckage;
  let rocks: RubbleRocks = query.get('rocks') === 'solid' ? 'solid' : 'breakable';
  let policy = 'keep', gone = 0, crashedAt = -1, steps = 0, ready = false, follow = true, braked = false;
  let next = new CommandBatch();
  const hurt: number[] = [];
  const costs: number[] = [];
  let pace = new Pace(query.get('slowmo') !== 'off');
  const target = new T.Vector3(), last = new T.Vector3();
  const keys = new Set<string>();
  let driven = '';

  /** Swaps the policy, keeping what is known about each piece. */
  function choose(name: string, fresh = false): void {
    policy = name;
    const state = fresh ? undefined : wreckage.state();
    if (!fresh) wreckage.dispose();
    wreckage = new Wreckage(feed, feed, { policies: POLICIES[name]!, ...(state ? { state } : {}) });
    if (fresh) wreckage.guard(scene.player.span.node0);
  }

  let bodies: BodyView | undefined;
  let current: Snapshot, vessels: VesselView, asleep: SleepView, segments: SegmentView;
  /** Finished steps the picture has not reached yet, oldest first. */
  let waiting: { from: number; to: number; show(): void }[] = [];
  /** One call to the worker: the steps, then everything the page draws and counts. Returns the steps' seconds. */
  async function advance(n: number, now: number, first = false, later = false): Promise<number> {
    const lists = Array.from({ length: n }, (_, k) => {
      if (k > 0) return new Uint8Array(0);
      const bytes = next.bytes.slice();
      next = new CommandBatch();
      return bytes;
    });
    const r = await sim.frame({ lists, after: rocks === 'solid' ? [...READS, ['bodies']] : READS, events: true, hash: false });
    if (r.rejected > 0) console.warn(`the core refused ${r.rejected} commands`);
    steps += n;
    costs.push(...r.stepMs);
    if (costs.length > 600) costs.splice(0, costs.length - 600);
    const heights = r.after![5] as { heights: Float64Array } | null;
    [, current, vessels, asleep, segments] = r.after as [bigint, Snapshot, VesselView, SleepView, SegmentView];
    bodies = rocks === 'solid' ? (r.after!.at(-1) as BodyView) : undefined;
    if (first) {
      view = new RubbleView(scene, current.beams.ends);
      view.own(scene);
      world.add(view.group);
    }
    feed.take(r);
    // A piece with anything broken counts as wreckage, not only what came off it.
    for (const node of hurt.splice(0)) wreckage.add(node);
    const picked = wreckage.update(next, { stepMs: r.stepMs.reduce((a, b) => a + b, 0) / n });
    for (const p of picked) {
      const nodes: number[] = [];
      vessels.nodeVessel.forEach((v, i) => { if (v === p.vessel) nodes.push(i); });
      view.clear(nodes, p.x, p.y, p.z, now);
    }
    const [snap, sleep, seg, solids] = [current, asleep, segments, bodies];
    const show = (): void => view.take(snap, sleep.asleep, seg.nodeSegment, heights?.heights ?? null, first, solids);
    if (later) waiting.push({ from: steps - n, to: steps, show });
    else show();
    if (crashedAt >= 0 && !braked && steps - crashedAt > 120) { scene.brake(next); braked = true; }
    return r.stepMs.reduce((a, b) => a + b, 0) / 1000;
  }

  function look(): void {
    const wide = Math.max(1, 1.5 / camera.aspect);
    if (follow) view.middle(scene.player.span.node0, 8, target);
    else target.set(0, 0, 4);
    last.copy(target);
    controls.target.copy(target);
    camera.position.copy(target).add(follow ? new T.Vector3(-10 * wide, 6 * wide, 5) : new T.Vector3(-30 * wide, 32 * wide, 46 * wide));
    controls.update();
  }
  /** Where the camera looks: the rover, or the whole field. */
  function setFollow(on: boolean): void {
    follow = on;
    button('follow').setAttribute('aria-pressed', String(on));
    look();
  }

  async function reset(): Promise<void> {
    ready = false;
    // Steps still running belong to the field being cleared.
    await running;
    for (const id of ['crash', 'blast', 'reset', 'rocks']) button(id).disabled = true;
    el('hint').textContent = 'Laying out the field…';
    await sim.reset();
    view?.dispose();
    wreckage?.dispose();
    // To compare: `?rest=usual` keeps the rules for craft on every piece, `?whole=0` wakes every piece breakable.
    scene = rubbleScene(count, query.get('rest') === 'usual' ? {} : { ...RUBBLE_LOOSE, whole: query.get('whole') !== '0' }, rocks);
    feed = new WreckageFeed();
    feed.on(EVENT_BREAK, (e) => hurt.push(feed.beamEnds()[e.index * 2]!, feed.beamEnds()[e.index * 2 + 1]!));
    feed.on(EVENT_VESSEL_RETIRED, () => gone++);
    hurt.length = costs.length = 0;
    gone = steps = 0;
    crashedAt = -1;
    braked = false;
    driven = '';
    choose(policy, true);
    next = scene.setup;
    await advance(1, 0, true);
    view.frame(1, 0);
    look();
    el('count').textContent = String(scene.pieces.length);
    // The pieces drop a few millimetres and settle before the page is handed over.
    for (let k = 0; k < 20; k++) {
      await advance(12, 0);
      view.frame(1, 0);
      renderer.render(world, camera);
      el('hint').textContent = `Letting the field settle… ${Math.round((k + 1) * 5)}%`;
    }
    costs.length = 0;
    repace(pace.slowMo);
    ready = true;
    for (const id of ['crash', 'blast', 'reset', 'rocks']) button(id).disabled = false;
  }

  function steer(): void {
    const forward = Number(keys.has('forward')) - Number(keys.has('back'));
    const turn = Number(keys.has('left')) - Number(keys.has('right'));
    const now = `${forward},${turn}`;
    if (now === driven || (driven === '' && now === '0,0')) return;
    driven = now;
    scene.drive(next, forward, turn);
  }

  const KEYS: Record<string, string> = { ArrowUp: 'forward', ArrowDown: 'back', ArrowLeft: 'left', ArrowRight: 'right', KeyW: 'forward', KeyS: 'back', KeyA: 'left', KeyD: 'right' };
  addEventListener('keydown', (e) => {
    const k = KEYS[e.code];
    if (k === undefined || e.target instanceof HTMLSelectElement) return;
    e.preventDefault();
    keys.add(k);
  });
  addEventListener('keyup', (e) => keys.delete(KEYS[e.code] ?? ''));
  addEventListener('blur', () => keys.clear());
  for (const b of document.querySelectorAll<HTMLButtonElement>('#pad button')) {
    const k = b.dataset['key']!;
    b.onpointerdown = (e) => { b.setPointerCapture(e.pointerId); keys.add(k); };
    b.onpointerup = b.onpointercancel = () => keys.delete(k);
  }
  button('crash').onclick = () => {
    scene.launch(next);
    crashedAt = steps;
    button('crash').disabled = true;
    if (!follow) return;
    setFollow(false);
    const at = scene.crash[0].span;
    view.middle(at.node0, 8, target);
    controls.target.set(0, 0.5, target.z);
    camera.position.set(-8, 7, target.z + 15);
    controls.update();
  };
  button('blast').onclick = () => {
    next.blast(0, 0.3, 0, RUBBLE_BLAST_KG, RUBBLE_BLAST_REACH);
    if (follow) setFollow(false);
  };
  button('reset').onclick = () => { failed(reset()); };
  button('colours').onclick = () => { view.colours = !view.colours; button('colours').setAttribute('aria-pressed', String(view.colours)); };
  button('slowmo').onclick = () => repace(!pace.slowMo);
  button('follow').onclick = () => setFollow(!follow);
  (el('policy') as HTMLSelectElement).onchange = (e) => {
    choose((e.target as HTMLSelectElement).value);
    (e.target as HTMLSelectElement).blur();
  };

  const kind = el('rocks') as HTMLSelectElement;
  kind.value = rocks;
  kind.onchange = () => {
    rocks = kind.value as RubbleRocks;
    kind.blur();
    failed(reset());
  };

  function resize(): void {
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  }
  addEventListener('resize', resize);
  resize();

  const graph = el('graph') as HTMLCanvasElement, pen = graph.getContext('2d')!;
  function readout(): void {
    let awake = 0, rigid = 0, parked = 0;
    for (const p of scene.pieces) {
      if (p.solid !== undefined) {
        if (bodyRests(bodies!, p.solid.body)) parked++;
        else awake++;
        continue;
      }
      const f = current.nodeFlags[p.node0]!;
      if ((f & NODE_ALIVE) === 0) continue;
      if ((f & NODE_PARKED) !== 0) parked++;
      else if (asleep.asleep[segments.nodeSegment[p.node0]!] === 1) rigid++;
      else awake++;
    }
    el('awake').textContent = String(awake);
    el('rigid').textContent = String(rigid);
    el('asleep').textContent = String(parked);
    el('wreck').textContent = String(wreckage.pieces.length);
    el('gone').textContent = String(gone);
    el('speed').textContent = `${Math.round(100 * pace.speed)}%`;
    const recent = costs.slice(-30);
    if (recent.length > 0) el('cost').textContent = (recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(1) + ' ms';
    const w = (graph.width = graph.clientWidth * devicePixelRatio), h = (graph.height = graph.clientHeight * devicePixelRatio);
    const top = Math.max(2 * FRAME, ...costs);
    for (let x = 0; x < w; x += 2) {
      const at = costs.length - 600 + Math.floor((x / w) * 600);
      const ms = Math.max(0, ...costs.slice(Math.max(0, at), Math.max(0, at + Math.ceil(1200 / w))));
      pen.fillStyle = ms > FRAME ? '#ff9d2e' : '#7fc4a0';
      pen.fillRect(x, h - (ms / top) * h, 2, h);
    }
    pen.fillStyle = '#f5f8ff';
    pen.fillRect(0, h - (FRAME / top) * h, w, 1);
    if (ready) el('hint').textContent = pace.speed < 0.9 ? (pace.slowMo ? 'Slow motion while so much is moving.' : 'Running slower than real time while so much is moving.') : driven === '' ? 'Drive with the arrow keys or WASD. Drag to look around.' : 'Drive with the arrow keys or WASD.';
  }

  // `?stepped=1`: a recorder draws each frame itself, `ms` of page time apart, so its pace cannot matter.
  const stepped = query.has('stepped');
  let clock = 0, previous = 0, owed = 0, seen = 0, alpha = 1, busy = false;
  /** The call to the worker being waited for, if any. */
  let running: Promise<unknown> = Promise.resolve();
  let drawn: (typeof waiting)[number] | null = null;
  function paint(): void {
    view.frame(alpha, clock);
    if (follow) {
      view.middle(scene.player.span.node0, 8, target);
      const by = target.clone().sub(last);
      controls.target.add(by);
      camera.position.add(by);
      last.copy(target);
    }
    camera.position.y = Math.max(0.4, camera.position.y);
    controls.update();
    sun.target.position.copy(controls.target);
    sun.position.copy(controls.target).add(new T.Vector3(-34, 46, 26));
    renderer.render(world, camera);
    if (clock - seen > 0.15) { seen = clock; readout(); }
  }
  /** Brings the drawn state up to where the pace says the picture is. */
  function reach(): void {
    while (waiting.length > 0 && waiting[0]!.from < pace.shown) {
      const w = waiting[0]!;
      if (drawn !== w) { w.show(); drawn = w; }
      alpha = Math.min(1, (pace.shown - w.from) / (w.to - w.from));
      if (alpha < 1) break;
      waiting.shift();
    }
  }
  /** Starts again from the newest state, with automatic slow motion or without. */
  function repace(slowMo: boolean): void {
    for (const w of waiting) if (w !== drawn) w.show();
    waiting = [];
    alpha = 1;
    pace = new Pace(slowMo, steps);
    button('slowmo').setAttribute('aria-pressed', String(slowMo));
  }
  /** Runs `n` steps, and whatever the pace asks for as they finish. */
  async function work(n: number): Promise<void> {
    while (n > 0) {
      const mine = pace;
      steer();
      const took = await advance(n, clock, false, true);
      if (!ready) return;
      if (mine !== pace) return repace(pace.slowMo); // switched meanwhile
      n = pace.done(took);
    }
  }
  function draw(ms: number): void {
    const dt = previous > 0 ? (ms - previous) / 1000 : 0;
    previous = ms;
    clock += dt;
    if (ready) {
      const n = pace.tick(dt);
      if (n > 0 && !busy) {
        busy = true;
        running = work(n).finally(() => { busy = false; });
        failed(running);
      }
      reach();
      paint();
    }
    requestAnimationFrame(draw);
  }
  /** Stepped: every step due in `ms` runs, however long it takes. */
  async function step(ms: number): Promise<void> {
    clock += ms / 1000;
    owed += ms / 1000;
    const n = Math.floor(owed / STEP + 1e-6);
    if (n > 0) { owed -= n * STEP; steer(); await advance(n, clock); }
    alpha = 1;
    paint();
  }
  // Stepped, but as it would have looked live on a 60 Hz screen: the pace is told that each step took
  // the next of `replay`'s times (ms), not what it took here. After the last one a step costs 3 ms.
  let replay: number[] = [], due: { at: number; took: number } | null = null;
  async function live(ms: number): Promise<void> {
    const begin = async (n: number, at: number): Promise<void> => {
      if (n <= 0) return;
      let took = 0;
      for (let k = 0; k < n; k++) took += (replay.shift() ?? 3) / 1000;
      steer();
      await advance(n, clock, false, true);
      due = { at: at + took, took };
    };
    for (const end = clock + ms / 1000; clock < end - 1e-6; ) {
      const to = clock + STEP;
      while (due !== null && due.at <= to) {
        const { at, took } = due;
        due = null;
        await begin(pace.done(took), at);
      }
      clock = to;
      await begin(pace.tick(STEP), to);
      reach();
    }
    paint();
  }
  function failed(p: Promise<unknown>): void {
    p.catch((e: Error) => { ready = false; el('hint').textContent = 'The simulation stopped: ' + e.message; console.error(e); });
  }

  await reset();
  /** What the page's test reads. */
  Object.assign(window, {
    rubble: {
      stats: () => ({ steps, gone, wreck: wreckage.pieces.length, mode: sim.mode, note: sim.note, rover: view.middle(scene.player.span.node0, 8, new T.Vector3()).toArray(), costs: [...costs], speed: pace.speed, shown: pace.shown }),
      hash: async () => String(await sim.stateHash()),
    },
  });
  if (stepped) {
    Object.assign(window, { stepRubble: step, liveRubble: live, replayRubble: (ms: number[]) => { replay = [...ms]; } });
    await step(1000 / 60);
  } else requestAnimationFrame(draw);
  document.documentElement.dataset['ready'] = '1';
}

start().catch((error: Error) => { el('hint').textContent = 'Could not start: ' + error.message; console.error(error); });
