/**
 * Purpose: plan 009, phase 9.0, the headless frame-cost harness in a real (headless) browser:
 * web/effects.html replays three committed recordings with the simulation in a worker and 4 pool
 * workers, once with the layer off and once with a stub effect on, and reports the effect's
 * milliseconds per frame. Both runs of every recording must end on its recorded hash.
 * Value: a per-frame effect cost measured outside the hidden, throttled in-app pane, plus the wall
 * checked with real threads. Copies the pattern of test/threads-browser.test.ts. It skips when
 * there is no browser or no built page (`pnpm build:web`). Timed: run through the machine's test queue.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const BROWSERS = [
  process.env["BROWSER_PATH"] ?? "",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];
const browser = BROWSERS.find((p) => p !== "" && existsSync(p));
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm", ".rcrd": "application/octet-stream" };

interface Stats {
  mean: number;
  median: number;
  p95: number;
  max: number;
}

interface Report {
  ok: boolean;
  error?: string;
  runs?: { recording: string; layer: "off" | "on"; pool: number; running: number; frames: number; ok: boolean; hash: string; expected: string; wallMsPerFrame: number; effect: Stats | null; input: Stats | null; effectFrames: number; digest: number }[];
}

const skip = browser === undefined || !existsSync(join(DIST, "web", "effects.html")) ? "no browser or no built page (pnpm build:web)" : false;

test("a stub effect's frame cost is measured headless and the hashes equal the recorded ones with the layer off and on", { skip, timeout: 600_000 }, async () => {
  let got: (r: Report) => void = () => {};
  const result = new Promise<Report>((ok) => (got = ok));
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/result") {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString("utf8")));
      req.on("end", () => {
        res.end();
        got(JSON.parse(body) as Report);
      });
      return;
    }
    const path = normalize(join(DIST, decodeURIComponent((req.url ?? "/").split("?")[0]!)));
    if (!path.startsWith(DIST) || !existsSync(path)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("content-type", MIME[extname(path)] ?? "application/octet-stream");
    res.end(readFileSync(path));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  const profile = mkdtempSync(join(tmpdir(), "ribcage-effects-"));
  const child = spawn(browser!, ["--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/web/effects.html?report=1&pool=4`], { stdio: "ignore" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const report = await Promise.race([
      result,
      new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("the page did not report in 540 s")), 540_000))),
      new Promise<never>((_, fail) => child.on("exit", (code) => fail(new Error(`the browser exited (${code}) before the page reported`)))),
    ]);
    assert.equal(report.error, undefined, report.error);
    const runs = report.runs!;
    assert.equal(runs.length, 6, "three recordings, each with the layer off and on");
    for (const r of runs) {
      assert.ok(r.ok, `${r.recording} with the layer ${r.layer} ended on ${r.hash}, recorded ${r.expected}`);
      assert.equal(r.running, 4, `${r.recording}: ${r.running} of 4 pool workers started`);
      if (r.layer === "on") {
        assert.equal(r.effectFrames, r.frames, `${r.recording}: the stub saw every frame`);
        assert.ok(r.effect !== null && r.effect.mean >= 0 && Number.isFinite(r.effect.mean), "an effect time was measured");
        console.log(`${r.recording}: stub effect ${r.effect!.mean.toFixed(4)} ms/frame mean, median ${r.effect!.median.toFixed(4)}, p95 ${r.effect!.p95.toFixed(4)}, max ${r.effect!.max.toFixed(3)}; input build ${r.input!.mean.toFixed(4)} ms; wall ${r.wallMsPerFrame.toFixed(2)} ms/frame`);
      } else {
        assert.equal(r.effect, null);
        assert.equal(r.effectFrames, 0, `${r.recording}: the layer off ran no effect`);
        console.log(`${r.recording}: layer off, wall ${r.wallMsPerFrame.toFixed(2)} ms/frame`);
      }
    }
    // The same recording gives the same stub fold on and off the pool's thread timing: a fold of the frame inputs only.
    assert.ok(report.ok);
  } finally {
    clearTimeout(timer);
    child.kill();
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // The browser may still hold its profile for a moment; it is a temp folder.
    }
  }
});
