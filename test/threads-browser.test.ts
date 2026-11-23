/**
 * Purpose: plan 008, phase 8.11 in a real (headless) browser: web/threads.html runs the thread
 * scenes with the simulation in a worker and 0, 1, 2 and 4 pool workers and on the page's thread,
 * falls back when the worker cannot load, and fails loudly when a pool worker is killed or crashes.
 * Every run must end on the native hash (the constants in src/thread-scenes.ts). Phase 8.12a: the
 * craft pair read gathered by frame calls in a worker with two pool workers and on the page's thread
 * folds to the native digest (`HOPPER_PAIRS_DIGEST`).
 * Value: proves the copy protocol and the merge with real threads, not just with cores in one
 * thread. The page posts its results to this server; no virtual time, because the lane timeouts
 * need the real clock. It skips when there is no browser or no built page (`pnpm build:web`).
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

interface Report {
  ok: boolean;
  error?: string;
  pairs?: { where: string; pool: number; digest: string; ok: boolean }[];
  runs?: { scene: string; where: string; pool: number; running: number; ok: boolean; hash: string; expected: string; pooled: number }[];
  fallback?: { where: string; ok: boolean };
  kill?: { loud: boolean; step: string; after: string };
  crash?: { loud: boolean; step: string; after: string };
  b3?: { timing: { pool: number; msPerStep: number; phases?: Record<string, number> }[]; share: { share: number } | null };
}

const skip = browser === undefined || !existsSync(join(DIST, "web", "threads.html")) ? "no browser or no built page (pnpm build:web)" : false;

test("islands on worker threads give the native hashes in a browser, fall back, and fail loudly", { skip, timeout: 600_000 }, async () => {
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
  const profile = mkdtempSync(join(tmpdir(), "ribcage-threads-"));
  const child = spawn(browser!, ["--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/web/threads.html?report=1&b3=180`], { stdio: "ignore" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const report = await Promise.race([
      result,
      new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("the page did not report in 540 s")), 540_000))),
      new Promise<never>((_, fail) => child.on("exit", (code) => fail(new Error(`the browser exited (${code}) before the page reported`)))),
    ]);
    assert.equal(report.error, undefined, report.error);
    const runs = report.runs!;
    assert.equal(runs.length, 4 * 5);
    for (const r of runs) {
      assert.ok(r.ok, `${r.scene} on ${r.where} with ${r.pool} pool workers ended on ${r.hash}, native ${r.expected}`);
      if (r.where === "worker") assert.equal(r.running, r.pool, `${r.scene}: ${r.running} of ${r.pool} pool workers started`);
      if (r.where === "worker" && r.pool > 0) assert.ok(r.pooled > 0, `${r.scene}: no island went to the pool`);
    }
    assert.ok(runs.filter((r) => r.where === "main").length === 4, "every scene also ran on the page's thread");
    const pairs = report.pairs!;
    assert.deepEqual(pairs.map((p) => p.where), ["worker", "main"], "the craft pair read ran in a worker and on the page's thread");
    for (const p of pairs) assert.ok(p.ok, `craft pairs on ${p.where} with ${p.pool} pool workers folded to ${p.digest}, not the native digest`);
    assert.ok(report.fallback?.ok, `the fallback: ${JSON.stringify(report.fallback)}`);
    assert.ok(report.kill?.loud, `a killed pool worker: ${JSON.stringify(report.kill)}`);
    assert.ok(report.crash?.loud, `a crashed pool worker: ${JSON.stringify(report.crash)}`);
    console.log(`killed: ${report.kill!.step}; crashed: ${report.crash!.step}`);
    const share = report.b3?.share?.share;
    console.log(`B3 in the browser: ${report.b3?.timing.map((t) => `${t.pool} pool ${t.msPerStep.toFixed(2)} ms/step`).join(", ")}; copy share ${share === undefined ? "?" : (100 * share).toFixed(1)}%`);
    for (const t of report.b3?.timing ?? []) if (t.phases) console.log(`B3 ${t.pool} pool parts: ${Object.entries(t.phases).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")} ms/step`);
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
