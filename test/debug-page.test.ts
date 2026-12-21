/**
 * Purpose: plan 026, phase 26.4: the "Debug view" page (`web/debug.html`) plays each scene in a real (headless) browser with every
 * debug category on and the debug view written after every step, and ends on the hash Node gets for the same scene
 * (`openDebugScene`, the code the page runs, with no debug view). Then it measures, in the same browser, what drawing the debug
 * view costs per frame: the write alone, and the whole draw with it on against the same frame with it off (which holds the GPU
 * upload). Skips when there is no browser or no built page (`pnpm build:web`); the sixteen-craft scene is local (its recording is
 * not committed), so it is measured and compared only where it is here.
 * Value: debug output is proven not to change the simulation in the page's own code path, and the per-frame cost is a number from a
 * real browser, held against the plan's budget of 2 ms on the busiest scene.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { DEBUG_SCENES, openDebugScene, type DebugFiles, type DebugSceneInfo } from '../src/debug-scenes.ts';
import { loadCore } from './stability-support.ts';
import { browserPath, stopBrowser } from './browser-page.ts';
import { Checkpoints } from './progress.ts';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip' };
const B3 = fileURLToPath(new URL('../artifacts/timing-m8/b3.rcrd', import.meta.url));
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;
const built = existsSync(join(DIST, 'web', 'debug.html'));
const skipAll = browserPath === undefined || !built ? 'no browser or no built page (pnpm build:web)' : false;
const core = await loadCore();

/** The bytes of a scene file: a committed fixture, the planet tape un-gzipped, or the local sixteen-craft recording. */
function fileBytes(name: string): Uint8Array | null {
  if (name === 'debug-b3.rcrd') return existsSync(B3) ? new Uint8Array(readFileSync(B3)) : null;
  if (name === 'planet-parked.rcrd') return new Uint8Array(gunzipSync(readFileSync(new URL('./fixtures/planet-parked.rcrd.gz', import.meta.url))));
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}

function filesOf(s: DebugSceneInfo): DebugFiles | null {
  const out: Record<string, Uint8Array> = {};
  for (const n of s.files) {
    const b = fileBytes(n);
    if (b === null) return null;
    out[n] = b;
  }
  return out;
}

const SCENES = DEBUG_SCENES.filter((s) => filesOf(s) !== null);
/** Where each scene's cost run starts (steps played undrawn first) and how many frames it draws. */
const COST: Record<string, { skip: number; frames: number }> = {
  hopper: { skip: 0, frames: 150 },
  headon: { skip: 0, frames: 150 },
  rover: { skip: 400, frames: 150 },
  raft: { skip: 600, frames: 150 },
  planet: { skip: 4300, frames: 150 },
  b3: { skip: 100, frames: 150 },
};
const cp = new Checkpoints(SCENES.length * 5, 'debug page');

interface Stats {
  mean: number;
  p50: number;
  p95: number;
  max: number;
}
interface Report {
  ok: boolean;
  error?: string;
  scene: string;
  steps: number;
  hash: string;
  segments: number;
  spheres: number;
  backend: string;
  cost?: { frames: number; write: Stats; drawOn: Stats; drawOff: Stats; net: Stats; submit: Stats; segments: number; spheres: number; nodes: number; beams: number };
}

async function runPage(query: string, timeoutMs: number, gpu = false): Promise<Report> {
  let got: (r: Report) => void = () => {};
  const result = new Promise<Report>((ok) => (got = ok));
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/result') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        res.end();
        got(JSON.parse(body) as Report);
      });
      return;
    }
    const path = normalize(join(DIST, decodeURIComponent((req.url ?? '/').split('?')[0]!)));
    if (!path.startsWith(DIST) || !existsSync(path)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('content-type', MIME[extname(path)] ?? 'application/octet-stream');
    res.end(readFileSync(path));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as { port: number }).port;
  const profile = mkdtempSync(join(tmpdir(), 'ribcage-debug-'));
  const url = `http://127.0.0.1:${port}/web/debug.html?${query}&report=1`;
  const child = spawn(browserPath!, ["--headless=new", ...(gpu ? ['--enable-gpu', '--ignore-gpu-blocklist'] : ['--disable-gpu']), '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`${query}: the page did not report in ${timeoutMs / 1000} s`)), timeoutMs))),
      // Edge's launcher hands off to a child and exits 0, so only another code is a failure.
      new Promise<never>((_, fail) => child.on('exit', (code) => code !== 0 && fail(new Error(`the browser exited (${code}) before the page reported`)))),
    ]);
  } finally {
    clearTimeout(timer);
    await stopBrowser(child, profile);
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // The browser may hold its profile for a moment; it is a temp folder.
    }
  }
}

const ms = (x: number): string => x.toFixed(3);
const nodeCounts = new Map<string, number>();
const costs = new Map<string, NonNullable<Report['cost']>>();
const gpuBackends = new Map<string, string>();

for (const s of SCENES) {
  const skip = skipAll || (!existsSync(join(DIST, 'web', s.id === 'planet' ? 'planet-parked.rcrd.gz' : s.files[0] ?? 'beam_core.wasm')) ? 'a file of this scene is not in the built page (pnpm build:web)' : false);
  test(`the debug page's ${s.id} scene ends on Node's hash with every category on`, { skip, timeout: 420_000 }, async () => {
    const run = openDebugScene(core, s.id, filesOf(s)!);
    while (!run.done) run.advance();
    const steps = run.step;
    const hash = run.world.stateHash;
    nodeCounts.set(s.id, run.world.nodeCount);
    run.free();
    cp.next(`${s.id} in Node`);
    const r = await runPage(`scene=${s.id}&auto=1&mask=all`, 330_000);
    cp.next(`${s.id} in the page`);
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.ok, true);
    assert.equal(r.steps, steps, `${s.id} steps`);
    assert.equal(r.hash, hex(hash), `${s.id} hash`);
    console.log(`debug page ${s.id}: ${steps} steps, hash ${r.hash} equals Node's; last frame ${r.segments} lines, ${r.spheres} spheres (${r.backend})`);
  });
}

for (const s of SCENES) {
  const skip = skipAll || (!existsSync(join(DIST, 'web', s.id === 'planet' ? 'planet-parked.rcrd.gz' : s.files[0] ?? 'beam_core.wasm')) ? 'a file of this scene is not in the built page (pnpm build:web)' : false);
  test(`the debug page's ${s.id} scene: cost per frame with every category on`, { skip, timeout: 700_000 }, async () => {
    const c = COST[s.id] ?? { skip: 0, frames: 150 };
    const q = `scene=${s.id}&cost=1&mask=all&skip=${c.skip}&frames=${c.frames}`;
    const line = (label: string, r: Report): string => {
      const k = r.cost!;
      return (
        `debug cost ${s.id} ${label} (${k.nodes} nodes, ${k.beams} beams, ${k.segments} lines, ${k.spheres} spheres, ${k.frames} frames, ${r.backend}): ` +
        `write mean ${ms(k.write.mean)} p95 ${ms(k.write.p95)} max ${ms(k.write.max)} ms; ` +
        `handing the frame to GL, debug on minus off (write + upload + draw calls): mean ${ms(k.submit.mean)} p95 ${ms(k.submit.p95)} max ${ms(k.submit.max)} ms; ` +
        `drawn to the end (GL finished, software rasteriser included), on ${ms(k.drawOn.mean)} off ${ms(k.drawOff.mean)} ms, share mean ${ms(k.net.mean)} p95 ${ms(k.net.p95)} ms`
      );
    };
    // The headless browser's software renderer fills every line and sphere on the CPU, so this one is an upper bound, logged only.
    const soft = await runPage(`${q}&frames=100`, 420_000);
    cp.next(`${s.id} cost, software renderer`);
    assert.equal(soft.error, undefined, soft.error);
    assert.equal(soft.ok, true);
    console.log(line('software renderer', soft));
    // With the machine's GPU on (the page gets WebGPU where the browser has it), the page's time is the write, the upload and the draw calls.
    const gpu = await runPage(q, 420_000, true);
    cp.next(`${s.id} cost, GPU`);
    assert.equal(gpu.error, undefined, gpu.error);
    assert.equal(gpu.ok, true);
    console.log(line('GPU', gpu));
    if (gpu.backend !== 'no drawing') costs.set(s.id, gpu.cost!);
    gpuBackends.set(s.id, gpu.backend);
    assert.ok(gpu.cost!.write.mean > 0, 'the write was timed');
  });
}

test('the debug view costs under 2 ms a frame (write plus upload) on the busiest scene measured', { skip: skipAll }, (t) => {
  if (costs.size === 0) return t.skip('no scene was measured');
  // The busiest is the sixteen-craft scene where it is here, else the scene with the most nodes.
  const busiest = costs.has('b3') ? 'b3' : [...costs.keys()].sort((a, b) => (nodeCounts.get(b) ?? 0) - (nodeCounts.get(a) ?? 0))[0]!;
  const k = costs.get(busiest)!;
  // What the page itself spends handing the frame to GL with the view on, less the same frame with it off: the write, the upload and the draw calls
  // (the GPU's own work runs beside the page; the headless browser's software rasteriser does it on the CPU, so that part is logged, not held to the budget).
  const total = k.submit.mean;
  console.log(`debug cost budget: busiest measured scene is ${busiest} (${k.nodes} nodes): ${ms(total)} ms a frame on average, budget 2 ms, measured with the GPU on (${gpuBackends.get(busiest) ?? "?"})${busiest === 'b3' ? '' : ' (the sixteen-craft scene is not recorded here)'}`);
  assert.ok(total < 2, `${busiest}: the debug view's write plus upload is ${ms(total)} ms, over the 2 ms budget`);
});
