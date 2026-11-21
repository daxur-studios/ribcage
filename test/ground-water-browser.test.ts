/**
 * Plan 007, phase 7.10: the craft page runs the rover on mud and the breached raft in a real
 * (headless) browser and ends on the hash Node gets from the same scenes, with the flooded fractions
 * on the status line and nothing erroring. Skips when there is no browser or no built page (`pnpm build:web`).
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { ROVER_DRIVE_STEPS, ROVER_REST_STEPS, ROVER_SETTLE_STEPS, runRover } from "../src/ground-scenes.ts";
import { MUD } from "../src/surface.ts";
import { RECORDED_BREACH_STEP, RECORDED_STEPS, recordRaft } from "../src/water-scenes.ts";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const RAFT = readFileSync(new URL("./fixtures/raft.craft.json", import.meta.url), "utf8");

const BROWSERS = [
  process.env["BROWSER_PATH"] ?? "",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];
const browser = BROWSERS.find((p) => p !== "" && existsSync(p));
const skip = browser === undefined || !existsSync(join(DIST, "web", "raft.craft.json")) ? "no browser or no built page (pnpm build:web)" : false;
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm", ".rcrd": "application/octet-stream" };

const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, "0")}`;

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

test("the page's rover on mud ends on the hash Node's runRover ends on, with no errors", { skip, timeout: 300_000 }, async () => {
  const steps = ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS + ROVER_REST_STEPS;
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const expected = hex(runRover(core, { name: "mud", material: MUD }).hash);
  const dom = await pageDom("mud", steps);
  const m = /hash (0x[0-9a-f]{16})/.exec(dom);
  assert.ok(m, `the page did not print a hash: ${dom.slice(0, 300)}`);
  assert.equal(m[1], expected);
  assert.match(dom, new RegExp(`step ${steps} `));
  assert.match(dom, /data-errors="0"/);
});

test("the page's raft, holed at the recorded step, ends on the recorded hash with a flooded tank and no errors", { skip, timeout: 300_000 }, async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const expected = hex(recordRaft(core, RAFT).finalHash);
  const dom = await pageDom("raft", RECORDED_STEPS, `&breachat=${RECORDED_BREACH_STEP}`);
  const m = /hash (0x[0-9a-f]{16})/.exec(dom);
  assert.ok(m, `the page did not print a hash: ${dom.slice(0, 300)}`);
  assert.equal(m[1], expected);
  const f = /flooded ((?:\d+% ?)+)/.exec(dom);
  assert.ok(f, "the status line shows the flooded fractions");
  const fractions = f[1]!.trim().split(" ").map((x) => parseInt(x, 10));
  assert.ok(fractions[3]! >= 90, `the holed tank is full (${fractions.join(" ")})`);
  assert.match(dom, /drag capped \d+/);
  assert.match(dom, /data-errors="0"/);
});
