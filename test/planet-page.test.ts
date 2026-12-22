/**
 * Purpose: plan 020, phase 20.8: the "Tiny planet" page (`web/planet.html`) plays each scene in a real (headless) browser and
 * ends on the hash Node gets for the same scene (`runTour`, the code the page runs), which for a played tape is also the
 * hash the Rust test recorded. Skips when there is no browser or no built page (`pnpm build:web`); the rover lap is local
 * (its tape is too big to commit), so its case skips when the tape is not recorded here.
 * Value: the page's own code path (tape read in the browser, wasm, the knock programme) agrees with the core and Node.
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
import { readTape, runTour, type TourKind } from '../src/planet-tour.ts';
import { loadCore } from './stability-support.ts';
import { browserPath, stopBrowser } from './browser-page.ts';
import { Checkpoints } from './progress.ts';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip' };
const TAPES = process.env['RC_TAPE_DIR'] ?? fileURLToPath(new URL('../artifacts/planet-r9/', import.meta.url));
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;
const built = existsSync(join(DIST, 'web', 'planet.html'));
const skipAll = browserPath === undefined || !built ? 'no browser or no built page (pnpm build:web)' : false;
const core = await loadCore();

interface Scene {
  id: string;
  kind: TourKind;
  /** The tape's bytes, or null when it is not here. */
  bytes: () => Uint8Array | null;
  /** The page's copy of the tape. */
  served: string;
}

const fixture = (name: string): (() => Uint8Array | null) => () => new Uint8Array(gunzipSync(readFileSync(new URL(`./fixtures/${name}.rcrd.gz`, import.meta.url))));
const SCENES: Scene[] = [
  { id: 'raft', kind: 'tape', bytes: fixture('planet-raft'), served: 'planet-raft.rcrd.gz' },
  { id: 'parked', kind: 'parked', bytes: fixture('planet-parked'), served: 'planet-parked.rcrd.gz' },
  { id: 'hop', kind: 'tape', bytes: fixture('planet-hop-vacuum'), served: 'planet-hop-vacuum.rcrd.gz' },
  { id: 'coast-land', kind: 'tape', bytes: fixture('planet-coast-land'), served: 'planet-coast-land.rcrd.gz' },
  { id: 'coast-hit', kind: 'tape', bytes: fixture('planet-coast-hit'), served: 'planet-coast-hit.rcrd.gz' },
  { id: 'lap', kind: 'tape', bytes: () => (existsSync(join(TAPES, 'drive-lap-250.rcrd')) ? new Uint8Array(readFileSync(join(TAPES, 'drive-lap-250.rcrd'))) : null), served: 'planet-lap.rcrd.gz' },
];
const cp = new Checkpoints(SCENES.length * 2, 'planet page');

interface Report {
  ok: boolean;
  error?: string;
  scene: string;
  steps: number;
  hash: string;
  tapeHash: string;
  tapeOk: boolean | null;
}

async function runPage(scene: string): Promise<Report> {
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
  const profile = mkdtempSync(join(tmpdir(), 'ribcage-planet-'));
  const url = `http://127.0.0.1:${port}/web/planet.html?scene=${scene}&auto=1&report=1`;
  const child = spawn(browserPath!, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`${scene}: the page did not report in 330 s`)), 330_000))),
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

for (const s of SCENES) {
  const bytes = s.bytes();
  const skip = skipAll || (bytes === null ? 'this tape is not recorded here (RC_TAPE_DIR=<dir> cargo test --release --test planet_drive)' : !existsSync(join(DIST, 'web', s.served)) ? `${s.served} is not in the built page (pnpm build:web)` : false);
  test(`the tiny planet page's ${s.id} scene ends on Node's hash`, { skip, timeout: 420_000 }, async () => {
    const tape = readTape(bytes!);
    const node = runTour(core, tape, s.kind);
    cp.next(`${s.id} in Node`);
    if (s.kind === 'tape') assert.equal(node.tapeOk, true, `${s.id}: Node's replay left the recording`);
    const r = await runPage(s.id);
    cp.next(`${s.id} in the page`);
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.ok, true);
    assert.equal(r.steps, node.steps, `${s.id} steps`);
    assert.equal(r.hash, hex(node.hash), `${s.id} hash`);
    if (s.kind === 'tape') {
      assert.equal(r.tapeOk, true, `${s.id}: the page's replay left the recording`);
      assert.equal(r.hash, r.tapeHash, `${s.id}: the page's hash is the recording's`);
    }
  });
}
