// Purpose: what the busy scene (src/busy-scene.ts, Plan 038, phase 38.1) costs a step, all together
// and with one feature left out at a time, in WebAssembly on one thread. Under Node by default;
// --browser runs the same code in a headless browser on the page's main thread (needs
// `pnpm build:web`); with --pool it times the whole scene instead with the simulation in a worker and
// 0, 1, 3 and 5 pool workers beside it (`SimClient`), message round trip included, and says how the run with 3 stands against the budget. --record writes the run to artifacts/busy-field/busy-scene.rcrd for the native
// timing (core/examples/busy_scene_native.rs). --look prints what happened instead of leaving
// features out. With --pool, --compare times 3 pool workers only, twice
// each in turn: loose pieces resting by the rules craft do (as before 38.6), then by the scene's own.
// Usage: ae queue run --exclusive --label "ribcage busy scene cost" -- node --experimental-strip-types scripts/busy-scene-cost.mjs [--browser [--pool [--compare]]] [--look] [--record] [--blocks 900]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const flag = (name) => process.argv.includes(`--${name}`);
const at = process.argv.indexOf('--blocks');
const blocks = at > 0 ? Number(process.argv[at + 1]) : 900;
const fixture = (name) => readFileSync(join(root, 'test', 'fixtures', `${name}.craft.json`), 'utf8');
const crafts = { plane: fixture('plane'), raft: fixture('raft'), hopper: fixture('hopper') };
const RUNS = [[], ['plane'], ['raft'], ['crash'], ['blast'], ['plane', 'raft', 'crash', 'blast']];
/** The frame budget (Plan 038), ms a step in the browser with the simulation in a worker and 3 pool
 * workers: the mean in each window, and one 60 Hz frame for the worst step. */
const BUDGET = { mean: 10, worst: 1000 / 60 };
const progress = (done, total, message) => console.log(JSON.stringify({ type: 'progress', done, total, unit: 'runs', message }));

/** One run, timed. Sent to the browser as text too, so it uses only its arguments. */
function timeScene(mods, core, crafts, blocks, without, keep) {
  const { World, CommandBatch, busyScene, BUSY_STEPS } = mods;
  const scene = busyScene(crafts, blocks, without);
  const w = new World(core);
  const { rejected } = w.apply(scene.setup);
  if (rejected !== 0) throw new Error(`the core refused ${rejected} setup records`);
  const ms = new Float64Array(BUSY_STEPS);
  const batch = new CommandBatch();
  for (let s = 0; s < BUSY_STEPS; s++) {
    batch.clear();
    scene.script(s, batch);
    const t = performance.now();
    if (batch.count > 0 && w.apply(batch).rejected !== 0) throw new Error(`the core refused a record of step ${s}`);
    w.step();
    ms[s] = performance.now() - t;
    if (keep) keep(w, s, scene, batch);
  }
  const hash = w.stateHash.toString(16).padStart(16, '0');
  w.free();
  return summary(mods, { without, nodes: scene.nodes, beams: scene.beams, hash }, ms);
}

/** The run's row: mean, p95 and worst in each window, and the steps longer than a 60 Hz frame. */
function summary({ BUSY_WINDOWS }, about, ms) {
  const row = { ...about, over: 0, windows: {} };
  for (const { name, from, to } of BUSY_WINDOWS) {
    const v = [...ms.slice(from, to)].sort((a, b) => a - b);
    row.windows[name] = { mean: v.reduce((a, b) => a + b, 0) / v.length, p95: v[Math.floor(v.length * 0.95)], worst: v[v.length - 1] };
  }
  for (const x of ms.slice(BUSY_WINDOWS[0].from)) if (x > 1000 / 60) row.over++;
  return row;
}

/** The whole scene through `SimClient` with `pool` pool workers. Runs in the browser only. */
async function timePooled(mods, SimClient, wasm, crafts, blocks, pool, usual) {
  const { CommandBatch, busyScene, BUSY_STEPS } = mods;
  const scene = usual ? busyScene(crafts, blocks, [], {}) : busyScene(crafts, blocks);
  const sim = await SimClient.start({ wasm, pool, simUrl: '/src/sim-worker.js', poolUrl: '/src/pool-worker.js' });
  const { running, note } = await sim.stats();
  if (sim.mode !== 'worker' || running !== pool) throw new Error(`asked for ${pool} pool workers, got ${running} (${sim.mode}: ${note || sim.note})`);
  if ((await sim.apply(scene.setup)).rejected !== 0) throw new Error('the core refused a setup record');
  const ms = new Float64Array(BUSY_STEPS);
  for (let s = 0; s < BUSY_STEPS; s++) {
    const batch = new CommandBatch();
    scene.script(s, batch);
    const t = performance.now();
    await sim.steps([batch.bytes.slice()]);
    ms[s] = performance.now() - t;
  }
  const hash = (await sim.stateHash()).toString(16).padStart(16, '0');
  sim.close();
  return summary(mods, { without: [], pool, usual, nodes: scene.nodes, beams: scene.beams, hash }, ms);
}

function print(rows) {
  for (const r of rows) {
    const w = Object.entries(r.windows).map(([k, t]) => `${k} ${t.mean.toFixed(2)}/${t.p95.toFixed(2)}/${t.worst.toFixed(2)}`).join('  ');
    console.log(`${r.without.length ? `without ${r.without.join(',')}` : 'everything'}${r.pool === undefined ? '' : `, worker + ${r.pool} pool${r.usual ? ', usual rest' : ''}`} (${r.nodes} nodes, ${r.beams} beams, hash ${r.hash}, ${r.over} steps over 16.7 ms)\n  mean/p95/worst ms: ${w}`);
  }
  for (const [name, t] of Object.entries(rows.find((r) => r.pool === 3 && !r.usual)?.windows ?? {})) {
    const over = ['mean', 'worst'].filter((k) => t[k] > BUDGET[k]);
    console.log(`budget, ${name}: ${over.length ? `OVER in ${over.map((k) => `${k} (${t[k].toFixed(1)} of ${BUDGET[k].toFixed(1)} ms)`).join(' and ')}` : 'inside'}`);
  }
  console.log(JSON.stringify({ type: 'result', rows }));
}

async function inNode() {
  const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
  const events = await src('events.ts');
  const { Core, ...kinds } = await src('core.ts');
  const { CommandBatch } = await src('commands.ts');
  const mods = { ...(await src('world.ts')), CommandBatch, ...(await src('busy-scene.ts')) };
  const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
  if (flag('record')) {
    const { Recorder, encodeRecording } = await src('recording.ts');
    const scene = mods.busyScene(crafts, blocks);
    const w = new mods.World(core);
    const rec = new Recorder(w);
    rec.setup(scene.setup);
    for (let s = 0; s < mods.BUSY_STEPS; s++) {
      const b = new CommandBatch();
      scene.script(s, b);
      rec.step(b);
    }
    mkdirSync(join(root, 'artifacts', 'busy-field'), { recursive: true });
    writeFileSync(join(root, 'artifacts', 'busy-field', 'busy-scene.rcrd'), encodeRecording(rec.finish()));
    w.free();
    return;
  }
  if (flag('look')) {
    look(mods, core, events, kinds);
    return;
  }
  const rows = [];
  timeScene(mods, core, crafts, Math.min(blocks, 100), []);
  for (const [i, without] of RUNS.entries()) {
    progress(i, RUNS.length, without.length ? `without ${without.join(',')}` : 'everything');
    rows.push(timeScene(mods, core, crafts, blocks, without));
  }
  print(rows);
}

/** What the scene does, once a second: the parked islands, the pieces, what broke, and where things are. */
function look(mods, core, { EventStream }, kinds) {
  const { EVENT_BREAK, EVENT_PARK, EVENT_UNPARK } = kinds;
  let stream;
  let parked = 0;
  let broke = 0;
  const parkedAt = new Map();
  const row = timeScene(mods, core, crafts, blocks, [], (w, s, scene) => {
    if (!stream) {
      stream = EventStream.of(w);
      stream.on(EVENT_BREAK, () => broke++);
      stream.on(EVENT_PARK, (e) => { parked++; parkedAt.set(e.index, s); });
      stream.on(EVENT_UNPARK, (e) => { parked--; parkedAt.delete(e.index); });
    }
    stream.pull();
    if ((s + 1) % 60 !== 0) return;
    const p = w.positions();
    const v = w.vessels();
    const mid = (t) => [0, 1, 2].map((k) => { let a = 0; for (let i = t.node0; i < t.node0 + t.nodes; i++) a += p[3 * i + k]; return (a / t.nodes).toFixed(1); }).join(',');
    const S = scene.spans;
    console.log(`${s + 1}: parked ${parked}, pieces ${new Set(v.nodeVessel).size}, broken ${broke}; plane ${mid(S.plane)} raft ${mid(S.raft)} a ${mid(S.headOn[0])} b ${mid(S.headOn[1])} plough ${mid(S.plough)} deck ${mid(S.deck)} hopper ${mid(S.hopper)}`);
  });
  print([row]);
}

async function inBrowser() {
  const { browserPath, stopBrowser } = await import(pathToFileURL(join(root, 'test', 'browser-page.ts')).href);
  if (!browserPath) throw new Error('no browser found');
  const dist = join(root, 'dist');
  const wasm = join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm');
  const page = `<!doctype html><meta charset="utf-8"><script type="module">
    const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) });
    try {
      ${summary.toString()}
      ${timeScene.toString()}
      ${timePooled.toString()}
      const { Core } = await import('/src/core.js');
      const mods = { ...(await import('/src/world.js')), ...(await import('/src/commands.js')), ...(await import('/src/busy-scene.js')) };
      const crafts = await (await fetch('/crafts')).json();
      const wasm = await (await fetch('/core.wasm')).arrayBuffer();
      if (${flag('pool')}) {
        const { SimClient } = await import('/src/sim-client.js');
        const rows = [];
        const pools = ${JSON.stringify(flag('compare') ? [[3, true], [3, false], [3, true], [3, false]] : [[0], [1], [3], [5]])};
        for (const [i, [pool, usual]] of pools.entries()) {
          await post('/progress', { done: i, total: pools.length, message: '' });
          rows.push(await timePooled(mods, SimClient, wasm, crafts, ${blocks}, pool, usual));
        }
        await post('/result', { rows, isolated: crossOriginIsolated });
        throw null;
      }
      const core = await Core.load(wasm);
      timeScene(mods, core, crafts, ${Math.min(blocks, 100)}, []);
      const rows = [];
      const runs = ${JSON.stringify(RUNS)};
      for (const [i, without] of runs.entries()) {
        await post('/progress', { done: i, total: runs.length, message: without.join(',') });
        rows.push(timeScene(mods, core, crafts, ${blocks}, without));
      }
      await post('/result', { rows, isolated: crossOriginIsolated });
    } catch (e) { if (e) await post('/result', { error: String(e.stack ?? e) }); }
  </script>`;
  const MIME = { '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
  let got;
  const result = new Promise((ok) => (got = ok));
  const server = createServer((req, res) => {
    // Cross-origin isolated, so the page's clock reads to 5 µs and not 100.
    res.setHeader('cross-origin-opener-policy', 'same-origin');
    res.setHeader('cross-origin-embedder-policy', 'require-corp');
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.end();
        const v = JSON.parse(body);
        if (req.url === '/result') got(v);
        else progress(v.done, v.total, `browser: ${v.message ? `without ${v.message}` : 'everything'}`);
      });
      return;
    }
    const url = (req.url ?? '/').split('?')[0];
    if (url === '/') return void res.setHeader('content-type', 'text/html').end(page);
    if (url === '/crafts') return void res.setHeader('content-type', 'application/json').end(JSON.stringify(crafts));
    const path = url === '/core.wasm' ? wasm : normalize(join(dist, url));
    if (!path.startsWith(dist) && path !== wasm || !existsSync(path)) return void res.writeHead(404).end();
    res.setHeader('content-type', MIME[extname(path)] ?? 'application/octet-stream').end(readFileSync(path));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const profile = mkdtempSync(join(tmpdir(), 'ribcage-busy-'));
  const child = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  let timer;
  try {
    const report = await Promise.race([result, new Promise((_, fail) => (timer = setTimeout(() => fail(new Error('the page did not report in 600 s')), 600_000)))]);
    if (report.error) throw new Error(report.error);
    console.log(`browser, cross-origin isolated: ${report.isolated}`);
    print(report.rows);
  } finally {
    clearTimeout(timer);
    await stopBrowser(child, profile);
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
}

await (flag('browser') ? inBrowser() : inNode());
