// Purpose: plan 015, phase 15.1: the browser target of the scale sweep. Serves dist/ (pnpm build:web)
// plus the local recordings at /web/scale/, opens web/threads.html?scale=... in a headless browser
// (simulation worker plus `pool` pool workers) and appends the rows it posts to <rcrdDir>/../rows.jsonl.
// Usage (wrap in `daxur queue run --label "ribcage scale browser" --`):
//   node --experimental-strip-types scripts/scale-browser.mjs <rcrdDir> <names|all> [runs] [pool] [shareNames]
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { browserPath, stopBrowser } = await import(pathToFileURL(join(root, 'test', 'browser-page.ts')).href);
const [dir, names = 'all', runs = '5', pool = '4', share = ''] = process.argv.slice(2);
const dist = join(root, 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.rcrd': 'application/octet-stream' };
if (!browserPath) throw new Error('no browser found');
let got;
const result = new Promise((ok) => (got = ok));
const server = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/row') {
    let body = '';
    req.on('data', (c) => (body += c.toString('utf8')));
    req.on('end', () => {
      res.end();
      const row = { ...JSON.parse(body), threads: Number(pool) };
      console.log(JSON.stringify(row));
      appendFileSync(join(dir, '..', 'rows.jsonl'), JSON.stringify(row) + String.fromCharCode(10));
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/result') {
    let body = '';
    req.on('data', (c) => (body += c.toString('utf8')));
    req.on('end', () => {
      res.end();
      got(JSON.parse(body));
    });
    return;
  }
  const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const path = url.startsWith('/web/scale/') ? join(dir, url.slice('/web/scale/'.length)) : normalize(join(dist, url));
  if (!existsSync(path)) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader('content-type', MIME[extname(path)] ?? 'application/octet-stream');
  res.end(readFileSync(path));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const port = server.address().port;
const profile = mkdtempSync(join(tmpdir(), 'ribcage-scale-'));
const q = `scale=${encodeURIComponent(names)}&runs=${runs}&pool=${pool}&share=${encodeURIComponent(share)}&report=1`;
const child = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/web/threads.html?${q}`], { stdio: 'ignore' });
let timer;
try {
  const report = await Promise.race([
    result,
    new Promise((_, fail) => (timer = setTimeout(() => fail(new Error('the page did not report in 1800 s')), 1_800_000))),
    new Promise((_, fail) => child.on('exit', (code) => fail(new Error(`the browser exited (${code}) before the page reported`)))),
  ]);
  if (report.error) throw new Error(report.error);
  console.log(JSON.stringify({ done: true, hardware: report.hardware, rows: report.rows.length }));
} finally {
  clearTimeout(timer);
  await stopBrowser(child, profile);
  server.close();
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
}
