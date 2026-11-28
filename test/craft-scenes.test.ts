/**
 * Plan 011, phase 11.6 (check C4 for the craft page): every scene the scene list offers starts from its
 * `?scene=<name>` address in a real (headless) browser. For each name the page must leave "loading"
 * (the plain line says what is happening), show that name in the list (`data-picked` on `#scene`), and
 * raise no error. For the scenes whose hash is recorded elsewhere (the scripted hop, the rover on mud,
 * the raft, the circuit, the hard pull with and without the visual layer, the two collisions) the run
 * goes to the recorded step and the hash on the page must be that hash.
 * Value: the picker and the address are the one way into every scene; this says none of them is dead and
 * that choosing a scene by name changes no result. Skips when there is no browser or no built page
 * (`pnpm build:web`); it never builds or deletes `dist/`.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CommandBatch } from "../src/commands.ts";
import { decodeRecording } from "../src/recording.ts";
import { Core } from "../src/core.ts";
import { CIRCUIT_STEPS, PULL_STEPS, scenarioFor, type ScenarioKind } from "../src/craft-page.ts";
import { ROVER_DRIVE_STEPS, ROVER_REST_STEPS, ROVER_SETTLE_STEPS, runRover } from "../src/ground-scenes.ts";
import { HOP_STEPS } from "../src/landing.ts";
import { MUD } from "../src/surface.ts";
import { RECORDED_BREACH_STEP, RECORDED_STEPS, recordRaft } from "../src/water-scenes.ts";
import { World } from "../src/world.ts";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixtureText = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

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

async function pageDom(query: string): Promise<string> {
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
    const url = `http://127.0.0.1:${port}/web/craft.html?${query}&webgl=1`;
    let dom = "";
    // Software rendering in a headless browser now and then stalls; a stalled run is killed and tried again.
    for (let attempt = 0; attempt < 8 && !dom.includes("hash 0x"); attempt++) {
      dom = await new Promise<string>((done) => {
        const child = execFile(
          browser!,
          ["--headless=new", "--disable-gpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox", "--virtual-time-budget=6000", "--dump-dom", url],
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

/** The hash Node gets from the same scenario run for `steps` steps (what the browser tests compare to). */
async function nodeHash(core: Core, kind: ScenarioKind, craft: string, steps: number, opts: { sleeping?: boolean } = {}): Promise<string> {
  const sc = scenarioFor(kind, craft, { sleeping: opts.sleeping ?? false });
  const world = new World(core);
  world.apply(sc.flight.setup);
  sc.bind?.(world);
  for (let s = 0; s < steps; s++) {
    const b = new CommandBatch();
    sc.script!(b, s);
    if (b.count > 0) world.apply(b);
    world.step();
  }
  const hash = world.stateHash;
  world.free();
  return hex(hash);
}

/** What the page shows once a scene is up: the list's value, the plain line, the hash, and the error count. */
function read(dom: string): { picked: string; plain: string; hash: string | null; errors: string | null } {
  return {
    picked: /id="scene"[^>]*data-picked="([^"]*)"/.exec(dom)?.[1] ?? /data-picked="([^"]*)"[^>]*id="scene"/.exec(dom)?.[1] ?? "(none)",
    plain: (/id="plain">([\s\S]*?)<\/div>/.exec(dom)?.[1] ?? "").replace(/<[^>]*>/g, ""),
    hash: /hash (0x[0-9a-f]{16})/.exec(dom)?.[1] ?? null,
    errors: /data-errors="(\d+)"/.exec(dom)?.[1] ?? null,
  };
}

function assertStarted(name: string, query: string, dom: string): ReturnType<typeof read> {
  const got = read(dom);
  assert.ok(got.hash !== null, `${name}: the page did not print a hash: ${dom.slice(0, 300)}`);
  assert.doesNotMatch(got.plain, /loading|could not start/, `${name}: the plain line still says "${got.plain}"`);
  assert.notEqual(got.plain, "", `${name}: the plain line is empty (${query})`);
  assert.equal(got.picked, name, `${name}: the scene list shows "${got.picked}"`);
  assert.equal(got.errors, "0", `${name}: ${got.errors} errors on the page`);
  return got;
}

// Scenes with a recorded hash: run to the recorded step, compare the hash.
test("?scene=hop starts the scripted hop and ends on Node's hash", { skip, timeout: 300_000 }, async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const q = `scene=hop&steps=${HOP_STEPS}&stopat=${HOP_STEPS}&jump=1&sleep=1`;
  const got = assertStarted("hop", q, await pageDom(q));
  assert.equal(got.hash, await nodeHash(core, "hop", fixtureText("hopper.craft.json"), HOP_STEPS, { sleeping: true }));
});

test("?scene=mud starts the rover on mud and ends on runRover's hash", { skip, timeout: 300_000 }, async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const steps = ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS + ROVER_REST_STEPS;
  const q = `scene=mud&steps=${steps}&stopat=${steps}&jump=1`;
  const got = assertStarted("mud", q, await pageDom(q));
  assert.equal(got.hash, hex(runRover(core, { name: "mud", material: MUD }).hash));
});

test("?scene=raft starts the raft and ends on the recorded breached hash", { skip, timeout: 300_000 }, async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const q = `scene=raft&steps=${RECORDED_STEPS}&stopat=${RECORDED_STEPS}&jump=1&breachat=${RECORDED_BREACH_STEP}`;
  const got = assertStarted("raft", q, await pageDom(q));
  assert.equal(got.hash, hex(recordRaft(core, fixtureText("raft.craft.json")).finalHash));
});

test("?scene=circuit starts the scripted circuit and ends on the committed hash", { skip, timeout: 300_000 }, async () => {
  const q = `scene=circuit&steps=${CIRCUIT_STEPS}&stopat=${CIRCUIT_STEPS}&jump=1`;
  const got = assertStarted("circuit", q, await pageDom(q));
  assert.equal(got.hash, "0x5e15eafd98b72994");
});

for (const name of ["pull", "fx-pull"] as const) {
  test(`?scene=${name} starts the hard pull and ends on the wing-snap hash (the visual layer changes no hash)`, { skip, timeout: 300_000 }, async () => {
    const q = `scene=${name}&steps=${PULL_STEPS}&stopat=${PULL_STEPS}&jump=1`;
    const got = assertStarted(name, q, await pageDom(q));
    assert.equal(got.hash, "0x645739d6c2a83d17");
  });
}

for (const [name, file] of [
  ["collide", "collide-hopper.rcrd"],
  ["headon", "collide-head-on.rcrd"],
] as const) {
  test(`?scene=${name} starts the collision and ends on the recorded hash`, { skip, timeout: 300_000 }, async () => {
    const rec = decodeRecording(fixture(file));
    const q = `scene=${name}&steps=${rec.steps}&stopat=${rec.steps}&jump=1`;
    const got = assertStarted(name, q, await pageDom(q));
    assert.equal(got.hash, hex(rec.finalHash));
  });
}

// The rest start and say so; they have no recorded hash to compare with. The scene `assemble` (no run, so no hash) is in site.test.ts.
test("the other scene names start and show in the list", { skip, timeout: 600_000 }, async () => {
  const names = ["fly", "rocket", "rover", "plane", "dock", "stack", "fx-plane", "drop5", "part"];
  const failed: string[] = [];
  for (const name of names) {
    // One step with `jump=1` makes the page write its status once (a dumped page has no animation frames); the assembly panel is checked in site.test.ts.
    const q = `scene=${name}&steps=1&stopat=1&jump=1`;
    try {
      assertStarted(name, q, await pageDom(q));
    } catch (e) {
      failed.push(e instanceof Error ? e.message : String(e));
    }
  }
  assert.deepEqual(failed, [], `${failed.length} of ${names.length} scene names did not start`);
});
