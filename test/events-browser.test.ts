/**
 * Purpose: plan 024, phase 24.6 in a real (headless) browser: web/events.html replays a crash twice
 * from scratch and posts the digest of each run's event bytes (`?report=1`). The two must match and
 * must equal the native digest of core/tests/event_bytes.rs. It runs from the compiled `src/` and
 * again from the packed package (`?pkg=1`, `dist/pkg/`), so the page is proved on the package alone.
 * Value: the roadmap's "Seen on the Events page replaying a crash twice" and "the Events page runs
 * from the packed package", held by a test. It skips when there is no browser, no built page
 * (`pnpm build:web`) or no packed package (`pnpm build:package`).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { browserPath, stopBrowser } from "./browser-page.ts";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm", ".rcrd": "application/octet-stream" };

interface Report {
  ok: boolean;
  error?: string;
  pkg: boolean;
  scene: string;
  match: boolean;
  nativeMatch: boolean;
  digests: string[];
  native: string;
  events: number[];
  steps: number[];
  ms: number[];
}

const skip =
  browserPath === undefined || !existsSync(join(DIST, "web", "events.html")) || !existsSync(join(DIST, "pkg", "examples", "game-fx.js"))
    ? "no browser, no built page (pnpm build:web) or no packed package (pnpm build:package)"
    : false;

async function run(query: string): Promise<Report> {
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
  const profile = mkdtempSync(join(tmpdir(), "ribcage-events-"));
  const child = spawn(browserPath!, ["--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/web/events.html?report=1&${query}`], { stdio: "ignore" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("the page did not report in 150 s")), 150_000))),
      // Edge's launcher hands off to a child and exits 0, so only another code is a failure.
      new Promise<never>((_, fail) => child.on("exit", (code) => code !== 0 && fail(new Error(`the browser exited (${code}) before the page reported`)))),
    ]);
  } finally {
    clearTimeout(timer);
    await stopBrowser(child, profile);
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // The browser may still hold its profile for a moment; it is a temp folder.
    }
  }
}

for (const [label, query, pkg] of [
  ["the compiled src", "scene=catch-ram-crush", false],
  ["the packed package", "scene=catch-ram-crush&pkg=1", true],
  ["the packed package, a splash scene", "scene=raft-breach&pkg=1", true],
] as const) {
  test(`the Events page replays a crash twice to one digest, from ${label}`, { skip, timeout: 200_000 }, async () => {
    const r = await run(query);
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.pkg, pkg);
    assert.equal(r.digests.length, 2);
    assert.equal(r.digests[0], r.digests[1], "the two runs' event digests");
    assert.equal(r.events[0], r.events[1], "the two runs' event counts");
    assert.ok(r.events[0]! > 0, "the crash made events");
    assert.ok(r.match, "the page says the runs match");
    assert.equal(r.digests[0], r.native, "the digest equals the native one");
    assert.ok(r.nativeMatch && r.ok);
    console.log(`${label}: ${r.scene} ${r.steps[0]} steps, ${r.events[0]} events, digest ${r.digests[0]} (${r.ms.join(" and ")} ms for the two runs)`);
  });
}
