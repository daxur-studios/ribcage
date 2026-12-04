/**
 * Purpose: the developer check page for plan 016's acceptance L3 ("seams at rest"). Every catalogue craft stands 600 steps on
 * rock with self-collision off and on, in the browser, and the page prints the largest self impulse against ε, the new yields
 * and breaks, and the final hash of each run.
 * Value: the hashes are Node's (test/self-check-browser.test.ts holds them against its own run), and the verdicts are L3's.
 * Query: `?only=<craft name part>` runs one craft; `?steps=<n>` shortens the stand; `?start=1` (or `?report=1`) starts at once;
 * `?report=1` also posts the rows as JSON to `POST /result`.
 */

import { Core } from '../src/core.ts';
import { compactHopperText } from '../src/mech-scenes.ts';
import { epsilon, readStand, SELF_ON, stand, STAND_STEPS } from '../src/self-check.ts';

const out = document.getElementById('out')!;
const summary = document.getElementById('summary')!;
const startButton = document.getElementById('start') as HTMLButtonElement;
const params = new URLSearchParams(location.search);
const lines: string[] = [];
const log = (s: string): void => {
  lines.push(s);
  out.textContent = lines.join('\n');
};
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;

const CRAFTS: [string, string, (t: string) => string][] = [
  ['hopper', 'hopper.craft.json', (t) => t],
  ['hopper-compact', 'hopper.craft.json', compactHopperText],
  ['plane', 'plane.craft.json', (t) => t],
  ['plane-thin', 'plane-thin.craft.json', (t) => t],
  ['raft', 'raft.craft.json', (t) => t],
  ['rover', 'rover.craft.json', (t) => t],
  ['tall-rocket', 'tall-rocket.craft.json', (t) => t],
];

interface Row {
  craft: string;
  nodes: number;
  maxImpulse: number;
  eps: number;
  newYields: number;
  newBreaks: number;
  maxActive: number;
  maxPairs: number;
  offHash: string;
  onHash: string;
  ok: boolean;
}

async function main(): Promise<boolean> {
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
  const core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  const only = params.get('only');
  const steps = Number(params.get('steps') ?? STAND_STEPS);
  const rows: Row[] = [];
  for (const [name, file, prep] of CRAFTS) {
    if (only !== null && !name.includes(only)) continue;
    const fetched = await fetch(`./${file}`);
    if (!fetched.ok) throw new Error(`could not load ${file} (${fetched.status})`);
    const text = prep(await fetched.text());
    const off = stand(core, text, null, steps);
    const on = stand(core, text, SELF_ON, steps);
    const read = readStand(off, on);
    const row: Row = { craft: name, nodes: on.nodes, maxImpulse: on.maxImpulse, eps: epsilon(on.mass), newYields: read.newYields, newBreaks: read.newBreaks, maxActive: on.maxActive, maxPairs: on.maxPairs, offHash: hex(off.hash), onHash: hex(on.hash), ok: read.ok };
    rows.push(row);
    log(`${row.ok ? 'pass' : 'MISS'} · ${name} · ${row.nodes} nodes · self impulse ${row.maxImpulse.toExponential(2)} N s (ε ${row.eps.toExponential(2)}) · new yields ${row.newYields}, breaks ${row.newBreaks} · active ${row.maxActive}, pairs ${row.maxPairs} · off ${row.offHash} · on ${row.onHash}`);
  }
  const ok = rows.length > 0 && rows.every((r) => r.ok);
  log(ok ? 'L3 PASS' : 'L3 MISS');
  document.documentElement.dataset['done'] = ok ? 'pass' : 'fail';
  summary.textContent = ok ? `Pass: ${rows.length} craft stand ${steps} steps with no self push over ε and nothing new yielding or breaking.` : 'Miss: a craft pushes itself at rest or loses a part; the lines below say which.';
  if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok, steps, rows }) });
  return ok;
}

let running = false;
async function start(): Promise<void> {
  if (running) return;
  running = true;
  startButton.disabled = true;
  summary.textContent = 'Running…';
  try {
    await main();
  } catch (e) {
    log(`error: ${(e as Error).message}`);
    summary.textContent = 'Error: the check did not run.';
    document.documentElement.dataset['done'] = 'error';
    if (params.get('report') === '1') await fetch('/result', { method: 'POST', body: JSON.stringify({ ok: false, error: (e as Error).message, rows: [] }) });
  } finally {
    running = false;
    startButton.disabled = false;
  }
}

startButton.addEventListener('click', () => void start());
if (params.get('start') === '1' || params.get('report') === '1') void start();
