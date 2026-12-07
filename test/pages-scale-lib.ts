/**
 * Shared by pages-scale-browser*.test.ts, which split the cases over three files so they run side by side (Plan 027, 23.5).
 * Purpose: plan 015, phase 15.10: every new craft-page scene (Scale, Far, the teleport buttons) runs
 * in a real headless browser, on the main thread (`?jump=1`), and ends on the hash Node computes from
 * the same scenario, with nothing erroring. A button is pressed with `?press=<id>@<step>`.
 * Skips when there is no browser or no built page (`pnpm build:web`).
 * Value: the page's frame path sends exactly the scene's commands, teleports included.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { concatBytes } from "../src/collision-page.ts";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { SCALE_PAGE_KINDS, scalePageScenario, type PageScaleKind } from "../src/scale-page.ts";
import { World } from "../src/world.ts";
import { browserPath, pageDom as loadPage } from "./browser-page.ts";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const skip = browserPath === undefined || !existsSync(join(DIST, "web", "craft.html")) ? "no browser or no built page (pnpm build:web)" : false;
const hopper = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
const STEPS = 150;
const PRESS_AT = 60;

async function nodeHash(kind: PageScaleKind, press?: string): Promise<string> {
  const core = await Core.load(new Uint8Array(readFileSync(new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url))));
  const world = new World(core);
  const s = scalePageScenario(kind, hopper);
  assert.equal(world.apply(s.flight.setup).rejected, 0);
  s.bind?.(world);
  for (let step = 0; step < STEPS; step++) {
    const batch = new CommandBatch();
    if (press && step === PRESS_AT) s.mech!.press(batch, press, step);
    let bytes = batch.bytes.slice();
    const raw = s.raw?.(step);
    if (raw) bytes = concatBytes(bytes, raw);
    assert.equal(world.apply(CommandBatch.fromBytes(bytes)).rejected, 0, `${kind}: step ${step} refused commands`);
    world.step();
  }
  const hash = `0x${world.stateHash.toString(16).padStart(16, "0")}`;
  world.free();
  return hash;
}

export async function check(kind: PageScaleKind, press?: string): Promise<void> {
  const want = await nodeHash(kind, press);
  const extra = press ? `&press=${press}@${PRESS_AT}` : "";
  const dom = await loadPage(`scene=${kind}&steps=${STEPS}&stopat=${STEPS}&jump=1${extra}`, { timeoutMs: 280_000 });
  assert.equal(/hash (0x[0-9a-f]{16})/.exec(dom)?.[1], want);
  assert.match(dom, new RegExp(`step ${STEPS} `));
  assert.match(dom, /simulation on the main thread/);
  assert.match(dom, /data-errors="0"/);
  if (press) assert.match(dom, /teleports 1/);
}

const PRESSES = [
  ["far-0", "nearby"],
  ["far-0", "far"],
  ["far-10", "back"],
  ["far-1000", "nearby"],
  ["tp-tower", "tower"],
] as const;

type Case = { name: string; run: () => Promise<void> };
const CASES: Case[] = [
  ...SCALE_PAGE_KINDS.map((kind) => ({ name: `the page's ${kind} scene ends on Node's hash with no errors`, run: () => check(kind) })),
  ...PRESSES.map(([kind, press]) => ({ name: `the page's ${press} button on ${kind} ends on Node's hash with no errors`, run: () => check(kind, press) })),
];

/** Registers case `i` of every `parts` (dealt round-robin), so each file holds a share and together they hold all. */
export function pageScaleTests(part: number, parts: number): void {
  CASES.forEach((c, i) => {
    if (i % parts === part) test(c.name, { skip, timeout: 300_000 }, c.run);
  });
}
