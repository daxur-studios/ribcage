/**
 * Purpose: plan 018. Loads the "Parts" page (`web/parts.html`) in a headless browser with `?report=1` and returns what it
 * posts to `/result`; the parts page tests share it.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserPath, stopBrowser } from './browser-page.ts';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css', '.png': 'image/png' };
export const partsPageSkip: string | false = browserPath === undefined || !existsSync(join(DIST, 'web', 'parts.html')) ? 'no browser or no built page (pnpm build:web)' : false;

/** Loads the page with `query&report=1` and returns what it posts to `/result`. */
export async function partsPageReport<T>(query: string, timeoutMs = 120_000): Promise<T> {
  let got: (r: T) => void = () => {};
  const result = new Promise<T>((ok) => (got = ok));
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/result') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        res.end();
        got(JSON.parse(body) as T);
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
  const profile = mkdtempSync(join(tmpdir(), 'ribcage-parts-'));
  const url = `http://127.0.0.1:${port}/web/parts.html?${query}&report=1&webgl=1`;
  const child = spawn(browserPath!, ['--headless=new', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`the parts page (${query}) did not report in ${timeoutMs / 1000} s`)), timeoutMs))),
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

