/**
 * Purpose: plan 016, phase 16.7: the developer check page for L3 (`web/selfcheck.html`) runs the stand of a catalogue craft in a
 * real (headless) browser and ends on the hashes Node's `stand` gets, with no page error. Skips when there is no browser or no
 * built page (`pnpm build:web`). The full ten seconds of every craft is the Node test's (`self-collision-l3.test.ts`); this
 * holds the page to Node on a shortened stand of two crafts.
 * Value: the page and the core agree on the seam stand through the page's own code path.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compactHopperText } from '../src/mech-scenes.ts';
import { SELF_ON, stand } from '../src/self-check.ts';
import { loadCore } from './stability-support.ts';
import { browserPath, stopBrowser } from './browser-page.ts';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const skip = browserPath === undefined || !existsSync(join(DIST, 'web', 'selfcheck.html')) ? 'no browser or no built page (pnpm build:web)' : false;
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, '0')}`;
const core = await loadCore();
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}.craft.json`, import.meta.url), 'utf8');
const STEPS = 150;

interface Report {
  ok: boolean;
  error?: string;
  rows: { craft: string; offHash: string; onHash: string; maxActive: number; ok: boolean }[];
}

async function runPage(only: string): Promise<Report> {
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
  const profile = mkdtempSync(join(tmpdir(), 'ribcage-selfcheck-'));
  const url = `http://127.0.0.1:${port}/web/selfcheck.html?only=${only}&steps=${STEPS}&report=1`;
  const child = spawn(browserPath!, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`${only}: the page did not report in 150 s`)), 150_000))),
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

for (const [name, text] of [
  ['hopper-compact', compactHopperText(fixture('hopper'))],
  ['plane-thin', fixture('plane-thin')],
] as const) {
  test(`the self-collision check page's ${name} stand ends on Node's hashes with no page error`, { skip, timeout: 400_000 }, async () => {
    const r = await runPage(name);
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.rows.length, 1, `the page ran ${r.rows.length} crafts for ${name}`);
    const row = r.rows[0]!;
    assert.equal(row.craft, name);
    assert.equal(row.offHash, hex(stand(core, text, null, STEPS).hash), `${name} off`);
    assert.equal(row.onHash, hex(stand(core, text, SELF_ON, STEPS).hash), `${name} on`);
    assert.equal(row.maxActive, 0, 'an intact craft at rest has no active part');
  });
}
