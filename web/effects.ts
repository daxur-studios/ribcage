/**
 * Purpose: the headless frame-cost harness of plan 009, phase 9.0. It replays committed recordings
 * through `SimClient` (simulation in a worker, `?pool=` pool workers, default 4), once with the
 * layer off and once with a stub effect on, builds the frame input from the frame call's reads each
 * step, and times the effect's update. Results go into the page and, with `?report=1`, as JSON to
 * `POST /result` for test/effects-browser.test.ts.
 * Value: a per-frame effect time measured in a headless browser, outside the hidden and throttled
 * in-app pane, and the wall checked there too: both runs must end on the recorded hash.
 * Query: `?pool=<k>` pool workers (default 4); `?only=<recording name part>`; `?start=1` (or
 * `?report=1`, which the headless test sends) starts at once instead of waiting for the button.
 */

import { SimClient } from '../src/sim-client.ts';
import { recordingThreadScene } from '../src/thread-scenes.ts';
import { EffectLayer, frameInput, StubEffect } from '../src/effects/index.ts';
import type { CoreEvent, CraftPairView, VesselView } from '../src/core.ts';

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
const RECORDINGS = ['collide-hopper.rcrd', 'collide-head-on.rcrd', 'hard-landing-rigid.rcrd'];

interface Stats {
  mean: number;
  median: number;
  p95: number;
  max: number;
}

interface Run {
  recording: string;
  layer: 'off' | 'on';
  pool: number;
  running: number;
  frames: number;
  hash: string;
  expected: string;
  ok: boolean;
  wallMsPerFrame: number;
  /** The effect's update per frame (null with the layer off), and the building of its input. */
  effect: Stats | null;
  input: Stats | null;
  effectFrames: number;
  digest: number;
}

function stats(xs: number[]): Stats {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number): number => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  return { mean: xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length), median: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? 0 };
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

async function run(module: WebAssembly.Module, name: string, data: Uint8Array, pool: number, on: boolean): Promise<Run> {
  const scene = recordingThreadScene(name, data);
  const sim = await SimClient.start({ wasm: module, pool, simUrl: SIM_URL, poolUrl: POOL_URL });
  const stub = new StubEffect();
  const layer = new EffectLayer([stub]);
  layer.enabled = on;
  const effectMs: number[] = [];
  const inputMs: number[] = [];
  try {
    const t0 = performance.now();
    let last: bigint | null = null;
    for (let s = 0; s < scene.steps; s++) {
      // The same reads with the layer off and on: the only difference is the layer call.
      const res = await sim.frame({ lists: [concat(scene.before(s))], start: s, events: true, after: [['positions'], ['vessels'], ['craftPairs']] });
      last = res.hash;
      if (!on) continue;
      const a = performance.now();
      const input = frameInput(s + 1, res.after![0] as Float64Array, res.events as CoreEvent[], res.after![1] as VesselView, res.after![2] as CraftPairView);
      const b = performance.now();
      layer.frame(input);
      const c = performance.now();
      inputMs.push(b - a);
      effectMs.push(c - b);
    }
    const wall = performance.now() - t0;
    const st = await sim.stats();
    return {
      recording: name, layer: on ? 'on' : 'off', pool, running: st.running, frames: scene.steps, hash: hex(last), expected: hex(scene.hash), ok: last === scene.hash,
      wallMsPerFrame: wall / scene.steps, effect: on ? stats(effectMs) : null, input: on ? stats(inputMs) : null, effectFrames: stub.frames, digest: stub.digest,
    };
  } finally {
    sim.close();
  }
}

async function main(): Promise<boolean> {
  const pool = Number(params.get('pool') ?? '4');
  const only = params.get('only');
  const module = await WebAssembly.compile(await bytes('beam_core.wasm'));
  const runs: Run[] = [];
  log(`cores reported: ${navigator.hardwareConcurrency}; pool asked: ${pool}`);
  for (const name of RECORDINGS.filter((n) => only === null || n.includes(only))) {
    const data = await bytes(name);
    for (const on of [false, true]) {
      const r = await run(module, name, data, pool, on);
      runs.push(r);
      const eff = r.effect ? ` · effect mean ${r.effect.mean.toFixed(4)} ms, median ${r.effect.median.toFixed(4)}, p95 ${r.effect.p95.toFixed(4)}, max ${r.effect.max.toFixed(3)}; input ${r.input!.mean.toFixed(4)} ms` : '';
      log(`${r.ok ? 'same' : 'DIFFERS'} · ${name} · layer ${r.layer} · ${r.running} pool · ${r.hash} (recorded ${r.expected}) · ${r.wallMsPerFrame.toFixed(2)} ms/frame wall${eff}`);
    }
  }
  const ok = runs.every((r) => r.ok) && runs.filter((r) => r.layer === 'on').every((r) => r.effectFrames === r.frames);
  log(ok ? 'ALL SAME' : 'SOMETHING DIFFERS');
  document.documentElement.dataset['done'] = ok ? 'pass' : 'fail';
  summary.textContent = ok ? 'Pass: the layer changed no result, and every frame ran its effect.' : 'Fail: some runs differ; the lines below say which.';
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok, runs, hardware: navigator.hardwareConcurrency }) });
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
