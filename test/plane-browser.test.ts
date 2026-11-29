/**
 * Plan 006, phase 6.12: the craft page flies the scripted circuit and the hard pull in a real
 * (headless) browser and ends on the hash Node gets from the same scenario, which is the hash the
 * recorded fixtures commit to; the page's status line shows the plane's numbers, and nothing errors.
 * Skips when there is no browser or no built page (`pnpm build:web`).
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { CIRCUIT_STEPS, PULL_STEPS, scenarioFor, type ScenarioKind } from "../src/craft-page.ts";
import { World } from "../src/world.ts";
import { browserPath, pageDom as loadPage } from "./browser-page.ts";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");

const browser = browserPath;
const skip = browser === undefined || !existsSync(join(DIST, "web", "plane.craft.json")) ? "no browser or no built page (pnpm build:web)" : false;

/** The scenario run as the page runs it: bind the world, then script and step. */
async function nodeHash(kind: ScenarioKind, steps: number): Promise<string> {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const sc = scenarioFor(kind, PLANE, { sleeping: true });
  const world = new World(core);
  world.apply(sc.flight.setup);
  sc.bind!(world);
  for (let s = 0; s < steps; s++) {
    const b = new CommandBatch();
    sc.script!(b, s);
    if (b.count > 0) world.apply(b);
    world.step();
  }
  const hash = world.stateHash;
  world.free();
  return `0x${hash.toString(16).padStart(16, "0")}`;
}

async function pageDom(scene: string, steps: number, extra = ""): Promise<string> {
  return loadPage(`scene=${scene}&steps=${steps}&stopat=${steps}&jump=1${extra}`);
}

test("the page's scripted circuit ends on the committed circuit's hash, with the plane's numbers on the status line and no errors", { skip, timeout: 300_000 }, async () => {
  const dom = await pageDom("circuit", CIRCUIT_STEPS, "&arrows=1");
  const m = /hash (0x[0-9a-f]{16})/.exec(dom);
  assert.ok(m, `the page did not print a hash: ${dom.slice(0, 300)}`);
  assert.equal(m![1], "0x9b58a080a3b9c2b2", "the page's circuit is not the committed circuit");
  assert.equal(m![1], await nodeHash("circuit", CIRCUIT_STEPS));
  assert.match(dom, /airspeed \d+\.\d m\/s · angle of attack/);
  assert.match(dom, /dynamic pressure \d+ Pa · load [\d.]+ g · in flight/);
  assert.match(dom, /data-errors="0"/);
});

test("the page's hard pull ends on the wing-snap hash with the wing a vessel of its own, and no errors", { skip, timeout: 300_000 }, async () => {
  const dom = await pageDom("pull", PULL_STEPS);
  const m = /hash (0x[0-9a-f]{16})/.exec(dom);
  assert.ok(m, `the page did not print a hash: ${dom.slice(0, 300)}`);
  assert.equal(m![1], "0xddc88c6abe37a1a7", "the page's hard pull is not the committed one");
  assert.equal(m![1], await nodeHash("pull", PULL_STEPS));
  assert.match(dom, /\d+ vessels/);
  // The visual layer runs on this page by default (the hash above is with it on); its mean cost is on the status line.
  const fx = /effects ([\d.]+) ms\/frame \((\d+) frames\)/.exec(dom);
  assert.ok(fx, "the status line shows the effects' cost");
  console.log(`  page effects: ${fx![1]} ms per frame over ${fx![2]} frames (headless, software GL)`);
  assert.ok(Number(fx![1]) < 2, `the layer took ${fx![1]} ms per frame`);
  assert.match(dom, /data-errors="0"/);
});
