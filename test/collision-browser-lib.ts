/**
 * Shared by collision-browser*.test.ts, split in two so the scenes run side by side (Plan 027, 23.5).
 * Purpose: plan 008, phase 8.12: the craft page runs the hopper-on-rover and head-on rover scenes in a
 * real (headless) browser, on the main thread (`?jump=1`), and ends on the hashes Node's recordings
 * pin, with the contact pair count and the simulation's setup on the status line and nothing erroring.
 * Skips when there is no browser or no built page (`pnpm build:web`).
 * Value: the page and the core agree on the collision scenes through the page's own frame path.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodeRecording } from "../src/recording.ts";
import { browserPath, pageDom as loadPage } from "./browser-page.ts";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
const browser = browserPath;
const skip = browser === undefined || !existsSync(join(DIST, "web", "craft.html")) ? "no browser or no built page (pnpm build:web)" : false;
const hex = (h: bigint): string => `0x${h.toString(16).padStart(16, "0")}`;
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

async function pageDom(scene: string, steps: number, extra = ""): Promise<string> {
  return loadPage(`scene=${scene}&steps=${steps}&stopat=${steps}&jump=1${extra}`);
}

const CASES = [
  ["collide", "collide-hopper.rcrd"],
  ["headon", "collide-head-on.rcrd"],
] as const;

export function collisionBrowserTests(part: number, parts: number): void {
  CASES.forEach(([scene, file], i) => {
    if (i % parts !== part) return;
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
  });
}
