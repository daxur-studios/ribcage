// Purpose: plan 015, phases 15.0 and 15.1: the sweep driver. For every recorded scale point it runs
// the chosen target and appends one JSON row (counts, runs, median, fastest, hash check, the CPU
// busy share measured just before) to <dir>/../rows.jsonl. Raw rows stay local (gitignored artifacts/).
// Usage (wrap in `daxur queue run --label "ribcage scale sweep" --`):
//   node scripts/scale-sweep.mjs <rcrdDir> native <threads> <runs> [names|all]
//   node scripts/scale-sweep.mjs <rcrdDir> wasm 1 <runs> [names|all]
//   node scripts/scale-sweep.mjs <rcrdDir> hash 0 1 [names|all]   (native 1, 2, 8 threads: one hash each; WebAssembly's hash is checked by the wasm rows)
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [dir, target, threads, runs, which = 'all'] = process.argv.slice(2);
const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')).filter((e) => e.status === 'ok');
const names = which === 'all' ? index.map((e) => e.name) : which.split(',');
const rows = join(dir, '..', 'rows.jsonl');
const exe = join(root, 'target', 'release', 'examples', process.platform === 'win32' ? 'm12_scale.exe' : 'm12_scale');

/** Whole-machine busy share (percent) over about one second. */
async function busy() {
  const snap = () => cpus().reduce((a, c) => [a[0] + c.times.idle, a[1] + Object.values(c.times).reduce((x, y) => x + y, 0)], [0, 0]);
  const a = snap();
  await new Promise((r) => setTimeout(r, 1000));
  const b = snap();
  return +(100 * (1 - (b[0] - a[0]) / (b[1] - a[1]))).toFixed(1);
}

function emit(rec) {
  console.log(JSON.stringify(rec));
  appendFileSync(rows, JSON.stringify(rec) + '\n');
}

const native = (e, t, r) => {
  const res = spawnSync(exe, ['--threads', String(t), '--runs', String(r), '--from', String(e.from), join(dir, `${e.name}.rcrd`)], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (res.status !== 0) throw new Error(`m12_scale failed on ${e.name}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim().split('\n').pop());
};

// Resume: a point already measured for this target and thread count is skipped (RESUME=0 forces a rerun).
// Yield: if `<rows dir>/yield` exists, stop between points (never mid-point); rerun the same command later.
const done = new Set();
if (process.env.RESUME !== '0' && existsSync(rows)) {
  for (const l of readFileSync(rows, 'utf8').split(String.fromCharCode(10))) {
    if (!l) continue;
    const r = JSON.parse(l);
    if (r.target === target && (target !== 'native' || r.threads === Number(threads))) done.add(r.name);
  }
}
const yieldFile = join(dir, '..', 'yield');

for (const name of names) {
  if (existsSync(yieldFile)) {
    console.log(`yielding before ${name}; rerun the same command to resume`);
    process.exit(0);
  }
  if (done.has(name)) continue;
  const e = index.find((x) => x.name === name);
  if (!e) continue;
  const meta = { scene: e.id, point: e.point, variant: e.variant, craft: e.craft, joints: e.joints, wheels: e.wheels, cpu_busy_pct: await busy() };
  if (target === 'native') emit({ ...meta, ...native(e, Number(threads), Number(runs)) });
  else if (target === 'wasm') {
    const res = spawnSync(process.execPath, ['--experimental-strip-types', join(root, 'scripts', 'scale-wasm.mjs'), dir, name, runs], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (res.status !== 0) throw new Error(`wasm runner failed on ${name}: ${res.stderr}`);
    emit({ ...meta, ...JSON.parse(res.stdout.trim().split('\n').pop()) });
  } else if (target === 'hash') {
    const hs = [1, 2, 8].map((t) => native(e, t, 1));
    const all = [...hs.map((h) => h.hash), e.hash];
    const same = all.every((h) => h === all[0]) && hs.every((h) => h.hash_equal);
    emit({ name, scene: e.id, target: 'hash', recorded: e.hash, native1: hs[0].hash, native2: hs[1].hash, native8: hs[2].hash, same });
  }
}
