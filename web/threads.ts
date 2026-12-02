/**
 * Purpose: the browser check of plan 008, phase 8.11. It runs the thread scenes (16 hoppers, join
 * and separate, the two committed collision recordings) with the simulation in a worker and 0, 1,
 * 2 and 4 pool workers, and on the page's thread; kills and crashes a pool worker mid-run; and
 * times a B3 step and its copy share. Results go into the page and, with `?report=1`, as JSON to
 * `POST /result` for test/threads-browser.test.ts.
 * Value: the hashes compared here are the native ones, so a pass means the copy protocol and the
 * merge are bit for bit the single-threaded step in a real browser with real threads.
 * Query: `?only=<scene name part>` runs one scene; `?b3=<steps>` sets the B3 timing run (0 skips it);
 * `?scale=<name,name|all>&runs=5&pool=4` (plan 015, 15.0/15.1) replays the scale recordings in
 * `./scale/` (copied there by hand from artifacts/scale/rcrd; local, not built) with the simulation in
 * a worker and `pool` pool workers: median and fastest of `runs` for the timed window, the hash
 * against the recording's, and, with `&share=<name,...>`, the copy share of that scene.
 * `?start=1` (or `?report=1`, which the headless test sends) starts at once instead of waiting for the button.
 */

import { PoolFailure, type CopyShare } from '../src/sim-host.ts';
import { SimClient, type SimOptions } from '../src/sim-client.ts';
import { b3ThreadScene, HOPPER_PAIRS_DIGEST, hopperThreadScene, joinThreadScene, PairDigest, recordingThreadScene, type ThreadScene } from '../src/thread-scenes.ts';
import type { CraftPairView } from '../src/core.ts';
import { decodeRecording } from '../src/recording.ts';

const out = document.getElementById('out')!;
const summary = document.getElementById('summary')!;
const startButton = document.getElementById('start') as HTMLButtonElement | null;
const params = new URLSearchParams(location.search);
const lines: string[] = [];
const log = (s: string): void => {
  lines.push(s);
  out.textContent = lines.join('\n');
};
const hex = (h: bigint | null): string => (h === null ? 'none' : `0x${h.toString(16).padStart(16, '0')}`);

const SIM_URL = new URL('../src/sim-worker.js', import.meta.url);
const POOL_URL = new URL('../src/pool-worker.js', import.meta.url);

interface Run {
  scene: string;
  where: string;
  pool: number;
  running: number;
  hash: string;
  expected: string;
  ok: boolean;
  pooled: number;
  ms: number;
}

interface Failing {
  step: string;
  after: string;
  ms: number;
  loud: boolean;
}

async function bytes(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(`./${name}`);
  if (!res.ok) throw new Error(`could not load ${name} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

function concat(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.byteLength;
  }
  return all;
}

/** A scene's command lists, one per step (empty for none). */
const lists = (scene: ThreadScene): Uint8Array[] => Array.from({ length: scene.steps }, (_, s) => concat(scene.before(s)));

async function runScene(module: WebAssembly.Module, scene: ThreadScene, steps: Uint8Array[], pool: number, mainThread: boolean): Promise<Run> {
  const sim = await SimClient.start({ wasm: module, pool, simUrl: SIM_URL, poolUrl: POOL_URL, mainThread });
  try {
    const t = performance.now();
    await sim.steps(steps);
    const ms = performance.now() - t;
    const hash = await sim.stateHash();
    const st = await sim.stats();
    if (st.note) log(`  note: ${st.note}`);
    return { scene: scene.name, where: sim.mode, pool, running: st.running, hash: hex(hash), expected: hex(scene.hash), ok: hash === scene.hash, pooled: st.pooled, ms };
  } finally {
    sim.close();
  }
}

interface PairRun {
  where: string;
  pool: number;
  digest: string;
  ok: boolean;
}

/** Phase 8.12a: the craft pair read gathered by a frame call after every step, folded. */
async function pairRun(module: WebAssembly.Module, steps: Uint8Array[], pool: number, mainThread: boolean): Promise<PairRun> {
  const sim = await SimClient.start({ wasm: module, pool, simUrl: SIM_URL, poolUrl: POOL_URL, mainThread });
  try {
    const digest = new PairDigest();
    for (const [s, list] of steps.entries()) {
      const res = await sim.frame({ lists: [list], start: s, after: [['craftPairs']] });
      digest.add(res.after![0] as CraftPairView);
    }
    return { where: sim.mode, pool, digest: hex(digest.value), ok: digest.value === HOPPER_PAIRS_DIGEST };
  } finally {
    sim.close();
  }
}

const said = (e: unknown): string => (e instanceof PoolFailure ? `PoolFailure: ${e.message}` : `other error: ${String(e)}`);

/** Runs `setup`, a few steps, `harm`, then one more step: it must fail with a PoolFailure, and so
 * must the call after it. */
async function failing(module: WebAssembly.Module, setup: Uint8Array, harm: (sim: SimClient) => Promise<unknown>, o: Partial<SimOptions>): Promise<Failing> {
  const sim = await SimClient.start({ wasm: module, pool: 2, simUrl: SIM_URL, poolUrl: POOL_URL, ...o });
  try {
    await sim.apply(setup);
    for (let s = 0; s < 5; s++) await sim.step();
    await harm(sim);
    const t = performance.now();
    const step = await sim.step().then(() => 'stepped (wrong)', said);
    const ms = performance.now() - t;
    const after = await sim.stateHash().then(() => 'answered (wrong)', said);
    return { step, after, ms, loud: step.startsWith('PoolFailure') && after.startsWith('PoolFailure') };
  } finally {
    sim.close();
  }
}


interface ScaleEntry {
  name: string;
  status: string;
  from: number;
  limit: number;
  nodes: number;
  hash: string;
}

/** Plan 015: the scale recordings in a worker with a pool; one row per recording. */
async function scaleMain(): Promise<boolean> {
  try {
    return await scaleRun();
  } catch (e) {
    if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ error: String(e), ok: false }) });
    throw e;
  }
}

async function scaleRun(): Promise<boolean> {
  const module = await WebAssembly.compile(await bytes('beam_core.wasm'));
  const index = ((await (await fetch('./scale/index.json')).json()) as ScaleEntry[]).filter((e) => e.status === 'ok');
  const pick = params.get('scale')!;
  const names = pick === 'all' ? index.map((e) => e.name) : pick.split(',');
  const runs = Number(params.get('runs') ?? '5');
  const pool = Number(params.get('pool') ?? '4');
  const share = (params.get('share') ?? '').split(',');
  const rows: unknown[] = [];
  for (const name of names) {
    const e = index.find((x) => x.name === name);
    if (!e) continue;
    const rec = decodeRecording(await bytes(`scale/${name}.rcrd`));
    const times: number[] = [];
    let ok = true;
    let copy: CopyShare | null = null;
    for (let r = 0; r < runs; r++) {
      const sim = await SimClient.start({ wasm: module, pool, simUrl: SIM_URL, poolUrl: POOL_URL });
      try {
        await sim.apply(rec.lists[0]!);
        const lists = rec.lists.slice(1);
        await sim.steps(lists.slice(0, e.from));
        const t = performance.now();
        await sim.steps(lists.slice(e.from, e.limit));
        times.push((performance.now() - t) / Math.max(e.limit - e.from, 1));
        await sim.steps(lists.slice(e.limit));
        ok = ok && (await sim.stateHash()) === rec.finalHash;
      } finally {
        sim.close();
      }
    }
    if (share.includes(name)) {
      // The copy share needs a pool of 0 (the simulation worker alone), so it gets its own run.
      const solo = await SimClient.start({ wasm: module, pool: 0, simUrl: SIM_URL, poolUrl: POOL_URL });
      try {
        await solo.apply(rec.lists[0]!);
        await solo.steps(rec.lists.slice(1, 1 + e.from));
        copy = await solo.call<CopyShare>('copyShare', 60);
      } finally {
        solo.close();
      }
    }
    times.sort((a, b) => a - b);
    const row = { name, target: 'browser', pool, nodes: e.nodes, median_ms: times[Math.floor(times.length / 2)], fastest_ms: times[0], runs_ms: times, hash_equal: ok, ...(copy ? { copy_share: copy.share } : {}) };
    rows.push(row);
    log(JSON.stringify(row));
    if (params.get('report') === '1') await fetch('/row', { method: 'POST', body: JSON.stringify(row) });
  }
  document.documentElement.dataset['done'] = 'pass';
  summary.textContent = 'Scale sweep done.';
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok: true, rows, hardware: navigator.hardwareConcurrency }) });
  return true;
}

async function main(): Promise<boolean> {
  if (params.get('scale') !== null) return scaleMain();
  const module = await WebAssembly.compile(await bytes('beam_core.wasm'));
  const rigid = await bytes('hard-landing-rigid.rcrd');
  const only = params.get('only');
  const scenes = [
    hopperThreadScene(rigid),
    joinThreadScene(),
    recordingThreadScene('collide-hopper.rcrd', await bytes('collide-hopper.rcrd')),
    recordingThreadScene('collide-head-on.rcrd', await bytes('collide-head-on.rcrd')),
  ].filter((s) => only === null || s.name.includes(only));
  const report: { runs: Run[]; pairs: PairRun[]; kill?: Failing; crash?: Failing; fallback?: { where: string; note: string; hash: string; ok: boolean }; b3?: unknown; hardware: number } = {
    runs: [],
    pairs: [],
    hardware: navigator.hardwareConcurrency,
  };
  log(`cores reported: ${navigator.hardwareConcurrency}`);

  for (const scene of scenes) {
    const steps = lists(scene);
    for (const [pool, onMain] of [[0, false], [1, false], [2, false], [4, false], [0, true]] as const) {
      const r = await runScene(module, scene, steps, pool, onMain);
      report.runs.push(r);
      log(`${r.ok ? 'same' : 'DIFFERS'} · ${r.scene} · ${r.where}${r.where === 'worker' ? ` + ${r.running} pool` : ''} · ${r.hash} (native ${r.expected}) · ${r.pooled} islands pooled · ${r.ms.toFixed(0)} ms`);
    }
  }

  // The craft pair read through a frame call, in a worker with a pool and on the page's thread.
  const hopper = scenes.find((s) => s.name === 'collide-hopper.rcrd');
  if (hopper) {
    for (const [pool, onMain] of [[2, false], [0, true]] as const) {
      const r = await pairRun(module, lists(hopper), pool, onMain);
      report.pairs.push(r);
      log(`${r.ok ? 'same' : 'DIFFERS'} · craft pairs · ${r.where} + ${r.pool} pool · ${r.digest} (native ${hex(HOPPER_PAIRS_DIGEST)})`);
    }
  }

  // The fallback without asking: a simulation worker that cannot load runs on this thread.
  const first = scenes[0];
  if (first) {
    const sim = await SimClient.start({ wasm: module, pool: 2, simUrl: new URL('./no-such-worker.js', import.meta.url), poolUrl: POOL_URL, startMs: 5000 });
    await sim.steps(lists(first));
    const hash = await sim.stateHash();
    report.fallback = { where: sim.mode, note: sim.note, hash: hex(hash), ok: sim.mode === 'main' && hash === first.hash };
    log(`fallback · ${sim.mode} (${sim.note}) · ${hex(hash)} ${hash === first.hash ? 'same' : 'DIFFERS'}`);
    sim.close();
  }

  // A pool worker ended behind its lane's back: the step must fail on the reply timeout.
  const setup = concat(hopperThreadScene(rigid).before(0));
  report.kill = await failing(module, setup, (sim) => sim.call('killPool', 0), { timeoutMs: 1000 });
  log(`killed pool worker · ${JSON.stringify(report.kill)}`);
  // A pool worker that throws uncaught: its error event fails the step at once.
  report.crash = await failing(module, setup, (sim) => sim.call('crashPool', 1), {});
  log(`crashed pool worker · ${JSON.stringify(report.crash)}`);

  // B3: wall time per step for each pool size, and the copy share measured on one thread.
  const b3Steps = Number(params.get('b3') ?? '240');
  if (b3Steps > 0) {
    const b3 = b3ThreadScene(rigid, b3Steps);
    const steps = lists(b3);
    const warm = 60;
    const timing: { pool: number; msPerStep: number; phases?: Record<string, number> }[] = [];
    let share: CopyShare | null = null;
    for (const pool of [0, 1, 2, 4]) {
      const sim = await SimClient.start({ wasm: module, pool, simUrl: SIM_URL, poolUrl: POOL_URL });
      await sim.steps(steps.slice(0, warm));
      const t = performance.now();
      await sim.steps(steps.slice(warm));
      const msPerStep = (performance.now() - t) / (b3Steps - warm);
      // Each part of a pooled step in ms per step, over the warm-up and timed steps alike.
      const st = await sim.stats();
      const phases = st.ms ? Object.fromEntries(Object.entries(st.ms).map(([k, v]) => [k, v / st.steps])) : undefined;
      timing.push({ pool, msPerStep, ...(phases ? { phases } : {}) });
      if (phases) log(`B3 · ${pool} pool workers · parts ${Object.entries(phases).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')} ms/step`);
      if (pool === 0) share = await sim.call<CopyShare>('copyShare', 60);
      sim.close();
      log(`B3 · ${pool} pool workers · ${msPerStep.toFixed(2)} ms/step`);
    }
    report.b3 = { steps: b3Steps - warm, timing, share };
    if (share) log(`B3 copy share · ${(100 * share.share).toFixed(1)}% · pack ${share.packMs.toFixed(1)} ms, run ${share.runMs.toFixed(1)}, solve ${share.solveMs.toFixed(1)}, unpack ${share.unpackMs.toFixed(1)} over ${share.steps} steps, ${share.islands} islands`);
  }

  const ok = report.runs.every((r) => r.ok) && report.pairs.every((r) => r.ok) && report.kill.loud && report.crash.loud && (report.fallback?.ok ?? true);
  log(ok ? 'ALL SAME' : 'SOMETHING DIFFERS');
  document.documentElement.dataset['done'] = ok ? 'pass' : 'fail';
  summary.textContent = ok ? 'Pass: every run ended on the same result.' : 'Fail: some runs differ; the lines below say which.';
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok, ...report }) });
  return ok;
}

/** Runs the checks once, from the button or at once for the headless test. */
async function begin(): Promise<void> {
  if (startButton) {
    startButton.disabled = true;
    startButton.textContent = 'Running…';
  }
  summary.textContent = 'Running…';
  try {
    await main();
  } catch (e: unknown) {
    log(`error: ${e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e)}`);
    summary.textContent = 'Fail: the check stopped with an error; the lines below say why.';
    document.documentElement.dataset['done'] = 'error';
    if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok: false, error: String(e) }) });
  }
}

if (params.get('report') === '1' || params.get('start') === '1') void begin();
else startButton?.addEventListener('click', () => void begin());
