/**
 * Purpose: plan 010, phase 10.5. The page scenes of the separation family in a real (headless) browser: S1, S3 and S5 are
 * stepped by `web/separation.html`, drawn by the page's own skinning shader, and the pixels in the projected gap box are
 * counted against the background. With the layer on the box must be empty; with the layer off (the uncut binding) the
 * stretched faces fill it; S5 (bent, never cut) draws the same picture with and without the layer.
 * Value: the live shader path, which the Node tests (f32 mirror of the shader) and the software rasteriser cannot cover.
 * The pictures are written to `artifacts/separation/page/` (gitignored) for the owner to look at. It skips when there is
 * no browser or no built page (`pnpm build:web`); software GL, so slow and timing-sensitive: run alone under load.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const OUT = fileURLToPath(new URL('../artifacts/separation/page/', import.meta.url));
const BROWSERS = [
  process.env['BROWSER_PATH'] ?? '',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];
const browser = BROWSERS.find((p) => p !== '' && existsSync(p));
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const skip = browser === undefined || !existsSync(join(DIST, 'web', 'separation.html')) ? 'no browser or no built page (pnpm build:web)' : false;

interface Shot {
  step: number;
  drawn: number;
  gapPixels: number;
  box: [number, number, number, number] | null;
  png: string;
}
interface Report {
  ok: boolean;
  error?: string;
  scene: string;
  layer: 'on' | 'off';
  backend: string;
  hidden: number;
  shots: Shot[];
}

/** Opens the scene in a fresh headless browser and waits for the page's report. */
async function runScene(scene: string, layer: 'on' | 'off', steps: readonly number[]): Promise<Report> {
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
  const profile = mkdtempSync(join(tmpdir(), 'ribcage-separation-'));
  const url = `http://127.0.0.1:${port}/web/separation.html?scene=${scene}&layer=${layer}&steps=${steps.join(',')}&report=1&webgl=1`;
  const child = spawn(browser!, ['--headless=new', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--no-first-run', `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`${scene} ${layer}: the page did not report in 150 s`)), 150_000))),
      new Promise<never>((_, fail) => child.on('exit', (code) => fail(new Error(`the browser exited (${code}) before the page reported`)))),
    ]);
  } finally {
    clearTimeout(timer);
    child.kill();
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // The browser may hold its profile for a moment; it is a temp folder.
    }
  }
}

/** One scene run, retried once: software GL in a headless browser now and then stalls under load. */
async function scene(id: string, layer: 'on' | 'off', steps: readonly number[]): Promise<Report> {
  let r: Report;
  try {
    r = await runScene(id, layer, steps);
  } catch {
    r = await runScene(id, layer, steps);
  }
  assert.equal(r.error, undefined, r.error);
  assert.ok(r.ok, `${id} ${layer}: the page did not finish`);
  assert.equal(r.shots.length, steps.length);
  mkdirSync(OUT, { recursive: true });
  for (const s of r.shots) writeFileSync(join(OUT, `${id}-${s.step}-${layer}.png`), Buffer.from(s.png, 'base64'));
  return r;
}

const STEPS = [120, 180, 300];

for (const id of ['S1', 'S3']) {
  test(`${id} on the page: nothing is drawn in the gap with the layer on, and the uncut binding fills it`, { skip, timeout: 400_000 }, async () => {
    const on = await scene(id, 'on', STEPS);
    const off = await scene(id, 'off', STEPS);
    console.log(`  ${id} (${on.backend}): ${on.shots.map((s, i) => `step ${s.step}: ${s.gapPixels} px in the gap on, ${off.shots[i]!.gapPixels} off (box ${s.box ? `${s.box[2] - s.box[0]} x ${s.box[3] - s.box[1]}` : 'none'})`).join('; ')}`);
    for (let i = 0; i < STEPS.length; i++) {
      const a = on.shots[i]!;
      const b = off.shots[i]!;
      assert.ok(a.box !== null && a.box[2] - a.box[0] > 8, `${id} step ${a.step}: the gap box is on screen (${JSON.stringify(a.box)})`);
      assert.ok(a.drawn > 500, `${id} step ${a.step}: the pieces are drawn (${a.drawn} px)`);
      assert.equal(a.gapPixels, 0, `${id} step ${a.step}: layer on draws ${a.gapPixels} px in the gap`);
      assert.ok(b.gapPixels > 100, `${id} step ${a.step}: layer off draws only ${b.gapPixels} px in the gap, so the check cannot see the bug`);
    }
  });
}

test('S5 on the page: the bent bar is drawn the same with and without the layer', { skip, timeout: 400_000 }, async () => {
  const on = await scene('S5', 'on', [120, 300]);
  const off = await scene('S5', 'off', [120, 300]);
  assert.equal(on.hidden, 0, 'the layer hides nothing of a bar that is not cut');
  for (let i = 0; i < on.shots.length; i++) {
    const a = on.shots[i]!;
    assert.equal(a.box, null, 'one piece, no gap box');
    assert.ok(a.drawn > 500, `S5 step ${a.step}: the bar is drawn (${a.drawn} px)`);
    assert.equal(a.drawn, off.shots[i]!.drawn, `S5 step ${a.step}: the layer changes no pixel of a bar that is not cut`);
  }
});
