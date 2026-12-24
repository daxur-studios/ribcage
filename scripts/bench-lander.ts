/**
 * CLI for the Lander Drop design-and-build benchmark (Plan 042, phase 42.2).
 *
 * Usage:
 *   node --experimental-strip-types scripts/bench-lander.ts <craft.json> [options]
 *
 * Options:
 *   --speed <m/s>           Touchdown speed (default 5)
 *   --max-mass <kg>         Mass budget in kg (default 6000)
 *   --min-pod-mass <kg>     Required pod payload mass in kg (default 1200; 0 disables)
 *   --max-tilt <deg>        Maximum allowed final tilt (default 20)
 *   --spots <set>           pad | default | all (default: pad + 2 rough spots)
 *   --describe-parts [list] Print compact part parameter schemas (default: pod,tank,engine,leg,truss) and exit
 *   --json                  Output JSON instead of Markdown
 *   --save-rcrd <dir>       Write one `.rcrd` replay per spot into <dir>
 *   --wasm <path>           Explicit path to beam_core.wasm
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describePartTypes } from '../src/agent-report.ts';
import { Core } from '../src/core.ts';
import { PAD, ROUGH_SPOTS, type Spot } from '../src/landing.ts';
import type { CraftPartType } from '../src/parts/craft-file.ts';
import { formatLanderBenchmarkMarkdown, runLanderDrop } from '../src/benchmarks/lander-drop.ts';

function usage(): never {
  console.error('Usage: node --experimental-strip-types scripts/bench-lander.ts <craft.json> [--speed 5] [--max-mass 6000] [--min-pod-mass 1200] [--spots pad|default|all] [--describe-parts [types]] [--json] [--save-rcrd <dir>] [--wasm <path>]');
  process.exit(2);
}

function findWasm(explicit?: string): string {
  if (explicit) return resolve(explicit);
  const candidates = [
    new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url).pathname,
    new URL('../pkg/beam_core.wasm', import.meta.url).pathname,
  ].map((p) => (process.platform === 'win32' && p.startsWith('/') ? p.slice(1) : p));
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error('Could not find beam_core.wasm. Build it with `pnpm build:wasm` or pass --wasm <path>.');
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes('--help') || args.includes('-h')) usage();

let craftPath = '';
let speed = 5;
let maxMassKg = 6000;
let minPodMassKg = 1200;
let maxTiltDeg = 20;
let spotSet = 'default';
let asJson = false;
let saveRcrdDir: string | undefined;
let wasmArg: string | undefined;
let describeList: string | null = null;

for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--speed') speed = Number(args[++i]);
  else if (a === '--max-mass') maxMassKg = Number(args[++i]);
  else if (a === '--min-pod-mass') minPodMassKg = Number(args[++i]);
  else if (a === '--max-tilt') maxTiltDeg = Number(args[++i]);
  else if (a === '--spots') spotSet = args[++i] ?? 'default';
  else if (a === '--describe-parts') {
    const next = args[i + 1];
    if (next && !next.startsWith('-')) {
      describeList = args[++i]!;
    } else {
      describeList = '';
    }
  }
  else if (a === '--json') asJson = true;
  else if (a === '--save-rcrd') saveRcrdDir = args[++i];
  else if (a === '--wasm') wasmArg = args[++i];
  else if (!a.startsWith('-') && !craftPath) craftPath = a;
  else usage();
}

if (describeList !== null) {
  const types = describeList
    ? (describeList.split(',').map((s) => s.trim()).filter(Boolean) as CraftPartType[])
    : undefined;
  console.log(describePartTypes(types));
  process.exit(0);
}

if (!craftPath) usage();

const spots: readonly Spot[] =
  spotSet === 'pad' ? [PAD] :
  spotSet === 'all' ? [PAD, ...ROUGH_SPOTS] :
  [PAD, ROUGH_SPOTS[0]!, ROUGH_SPOTS[1]!];

const wasmBytes = new Uint8Array(readFileSync(findWasm(wasmArg)));
const core = await Core.load(wasmBytes);
const craftText = readFileSync(resolve(craftPath), 'utf8');

const result = runLanderDrop(core, craftText, {
  speed,
  maxMassKg,
  requiredParts: minPodMassKg > 0 ? [{ type: 'pod', minMassKg: minPodMassKg, minCount: 1 }] : [],
  maxTiltDeg,
  spots,
  record: Boolean(saveRcrdDir),
});

if (saveRcrdDir) {
  const outDir = resolve(saveRcrdDir);
  mkdirSync(outDir, { recursive: true });
  for (const s of result.spots) {
    if (s.recording) {
      writeFileSync(join(outDir, `lander-${s.spot}.rcrd`), s.recording);
    }
  }
}

if (asJson) {
  const printable = {
    ...result,
    preflight: result.preflight.ok
      ? {
          ok: true,
          massKg: result.preflight.massKg,
          partCount: result.preflight.partCount,
          nodeCount: result.preflight.nodeCount,
          beamCount: result.preflight.beamCount,
          budget: result.preflight.budget,
          pose: result.preflight.pose,
          stanceOk: result.preflight.stanceOk,
        }
      : result.preflight,
    spots: result.spots.map(({ recording: _rec, ...rest }) => rest),
  };
  console.log(JSON.stringify(printable, null, 2));
} else {
  console.log(formatLanderBenchmarkMarkdown(result));
}

process.exit(result.passed ? 0 : 1);
