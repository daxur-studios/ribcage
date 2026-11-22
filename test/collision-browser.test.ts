/**
 * Purpose: plan 008, phase 8.12: the craft page runs the hopper-on-rover and head-on rover scenes in a
 * real (headless) browser, on the main thread (`?jump=1`), and ends on the hashes Node's recordings
 * pin, with the contact pair count and the simulation's setup on the status line and nothing erroring.
 * Skips when there is no browser or no built page (`pnpm build:web`).
 * Value: the page and the core agree on the collision scenes through the page's own frame path.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodeRecording } from "../src/recording.ts";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const BROWSERS = [
  process.env["BROWSER_PATH"] ?? "",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];
const browser = BROWSERS.find((p) => p !== "" && existsSync(p));
const skip = browser === undefined || !existsSync(join(DIST, "web", "craft.html")) ? "no browser or no built page (pnpm build:web)" : false;
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm", ".rcrd": "application/octet-stream" };
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, "0")}`;
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

async function pageDom(scene: string, steps: number, extra = ""): Promise<string> {
  const server = createServer((req, res) => {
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
  try {
    const url = `http://127.0.0.1:${port}/web/craft.html?scene=${scene}&steps=${steps}&stopat=${steps}&jump=1&webgl=1${extra}`;
    let dom = "";
    // Software rendering in a headless browser now and then stalls; a stalled run is killed and tried again.
    for (let attempt = 0; attempt < 5 && !dom.includes("hash 0x"); attempt++) {
      dom = await new Promise<string>((done) => {
        const child = execFile(
          browser!,
          ["--headless=new", "--disable-gpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox", "--virtual-time-budget=3000", "--dump-dom", url],
          { encoding: "utf8", timeout: 60_000, maxBuffer: 1 << 26 },
          (_e, out) => done(out ?? ""),
        );
        child.on("error", () => done(""));
      });
    }
    return dom;
  } finally {
    server.close();
  }
}

for (const [scene, file] of [
  ["collide", "collide-hopper.rcrd"],
  ["headon", "collide-head-on.rcrd"],
] as const) {
  test(`the page's ${scene} scene ends on the recorded hash with contact pairs on the status line and no errors`, { skip, timeout: 300_000 }, async () => {
    const rec = decodeRecording(fixture(file));
    const dom = await pageDom(scene, rec.steps);
    const m = /hash (0x[0-9a-f]{16})/.exec(dom);
    assert.ok(m, `the page did not print a hash: ${dom.slice(0, 300)}`);
    assert.equal(m[1], hex(rec.finalHash));
    assert.match(dom, new RegExp(`step ${rec.steps} `));
    assert.match(dom, /\d+ contact pairs/);
    assert.match(dom, /simulation on the main thread/);
    assert.match(dom, /data-errors="0"/);
  });
}
