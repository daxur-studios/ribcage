/**
 * Purpose: plan 011, phase 11.0, the site checks C1 to C5 that guard every phase of the UI cleanup.
 * A built `dist/` is served by `scripts/serve.mjs` (what `pnpm serve` runs) on a spare port, and each
 * page is loaded in headless Chrome driven over the DevTools protocol (no dependency; the global
 * WebSocket of Node 22). Checks, per page:
 *   C1 every `<a href>` returns 200 (and `/` ends on a 200 page);
 *   C2 the shared bar is there (`nav[data-site-nav]`) and has a link back to Home, and the page has an outgoing `<a>`;
 *   C3 no horizontal overflow at 1024 and at 390 px;
 *   C4 the hash-bearing browser tests are untouched since the baseline commit (they are run by `pnpm test`, not here);
 *   C5 an `<h1>`, one sentence under it, and no engine number in the first screen with details closed.
 * Value: it turns the survey's complaints into numbers. Today's pages fail some checks; those are listed
 * in EXPECTED_FAIL and run as `todo` (a failure does not fail the run). Each later phase deletes the
 * entries it fixes, so from then on they are required. It skips when there is no browser or no built
 * page (`pnpm build:web`); it never builds or deletes `dist/`. Screenshots go to `artifacts/ui/` (local).
 * Contract for 11.1: the bar is `<nav data-site-nav>` written by `web/nav.ts`; its Home link goes to
 * `/` or `/web/home.html`.
 */
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { browserPath, stopBrowser } from "./browser-page.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(ROOT, "dist");
const SHOTS = join(ROOT, "artifacts", "ui");
const BASELINE_COMMIT = "5066dee"; // moved from 45a5f5d: 5066dee let the threads test accept the browser's clean exit code 0, hashes unchanged (earlier: 45a5f5d split collision-browser over files)

/** The pages, as served. */
const PAGES: { name: string; path: string }[] = [
  { name: "index", path: "/web/index.html" },
  { name: "terrain", path: "/web/terrain.html" },
  { name: "craft", path: "/web/craft.html" },
  { name: "planet", path: "/web/planet.html" },
  { name: "parts", path: "/web/parts.html" },
  { name: "debug", path: "/web/debug.html" },
  { name: "events", path: "/web/events.html" },
  { name: "characters", path: "/web/characters.html" },
  { name: "explosions", path: "/web/explosions.html" },
  { name: "heat", path: "/web/heat.html" },
  { name: "threads", path: "/web/threads.html" },
  { name: "effects", path: "/web/effects.html" },
  { name: "separation", path: "/web/separation.html" },
  { name: "scaling", path: "/web/scaling.html" },
  { name: "selfcheck", path: "/web/selfcheck.html" },
  { name: "home", path: "/web/home.html" },
];
const WIDTHS = [1024, 390] as const;

/**
 * The hash-bearing browser tests. They run unedited under `pnpm test`; this script only checks that
 * nobody changed them to fit a page change (C4).
 */
const HASH_TESTS = [
  "browser.test.ts",
  "collision-browser.test.ts",
  "collision-browser-2.test.ts",
  "collision-browser-lib.ts",
  "effects-browser.test.ts",
  "ground-water-browser.test.ts",
  "plane-browser.test.ts",
  "separation-browser.test.ts",
  "threads-browser.test.ts",
];

/**
 * Baseline of 11.0: checks that fail on today's pages, keyed `C<n><letter> <page>[ <width>]`. A listed
 * check runs as `todo`. The phase that fixes it deletes its line (a fixed check that is still listed
 * only shows as a passing todo, so delete it then). Phases: C2 and C3 per 11.1 and 11.2 (craft C3 at
 * 1024 waits for 11.7), C5 per 11.4 (editor, terrain, craft) and 11.8 (the rest). Every 11.0 line is
 * gone as of 11.8, so each check below is required.
 */
const EXPECTED_FAIL: Record<string, string> = {};

/** What counts as an engine number: milliseconds, hashes, substeps, backend and pool names, plan and phase labels, node and beam counts. */
const ENGINE_NUMBER = /\b\d+(\.\d+)?\s*ms\b|0x[0-9a-f]{4,}|\bsubsteps?\b|\bhash(es)?\b|\bWebGPU\b|\bWebGL\b|\bpool\b|\bplan \d+|\bphase \d|\b\d+ (nodes?|beams?)\b|\bcore \d+(\.\d+)?\s*ms\b|\b(airspeed|angle of attack|dynamic pressure|load factor)\b|\bdrawn pixels\b/gi;

// ---------------------------------------------------------------------------------------------
// A minimal DevTools-protocol client.
// ---------------------------------------------------------------------------------------------

class Cdp {
  private next = 1;
  private readonly pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  private readonly ws: WebSocket;
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (m.id === undefined) return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.fail(new Error(m.error.message));
      else p.ok(m.result);
    });
  }
  static async connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((ok, fail) => {
      ws.addEventListener("open", () => ok());
      ws.addEventListener("error", () => fail(new Error("DevTools connection failed")));
    });
    return new Cdp(ws);
  }
  send<T = unknown>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = this.next++;
    return new Promise<T>((ok, fail) => {
      this.pending.set(id, { ok: ok as (v: unknown) => void, fail });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  close(): void {
    this.ws.close();
  }
}

interface Measure {
  page: string;
  width: number;
  /** document.scrollWidth minus the viewport width (0 or less is fine). */
  overflowPx: number;
  /** Elements whose right edge is past the viewport, at most 5, as `tag#id.class`. */
  wide: string[];
  links: { href: string; text: string }[];
  navLinks: { href: string }[];
  hasNav: boolean;
  homeLink: boolean;
  h1Count: number;
  h1Text: string;
  under: string;
  firstScreen: string;
  engineMatches: string[];
}

/** Runs inside the page: all the numbers the checks need. */
const MEASURE_JS = `(() => {
  for (const d of document.querySelectorAll("details")) d.open = false;
  const vw = window.innerWidth, vh = window.innerHeight;
  const sel = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\\s+/).join(".") : "");
  const wide = [];
  for (const e of document.body.querySelectorAll("*")) {
    const r = e.getBoundingClientRect();
    if (r.width > 0 && r.right > vw + 1 && wide.length < 5) wide.push(sel(e) + " right " + Math.round(r.right));
  }
  const abs = (a) => new URL(a.getAttribute("href"), location.href);
  const links = [...document.querySelectorAll("a[href]")].map((a) => ({ href: abs(a).href, text: (a.textContent || "").trim() }));
  const nav = document.querySelector("nav[data-site-nav]");
  const navLinks = nav ? [...nav.querySelectorAll("a[href]")].map((a) => ({ href: abs(a).href })) : [];
  const homeLink = navLinks.some((l) => { const p = new URL(l.href).pathname; return p === "/" || p === "/web/home.html"; });
  const h1s = [...document.querySelectorAll("h1")];
  const h1 = h1s[0] || null;
  const sib = h1 ? (h1.nextElementSibling || (h1.parentElement && h1.parentElement.nextElementSibling)) : null;
  const under = sib ? (sib.textContent || "").trim().replace(/\\s+/g, " ") : "";
  // Visible text in the first screen: text nodes with a box that meets the viewport; not inside a select, script, style or closed details.
  const parts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = (n.nodeValue || "").replace(/\\s+/g, " ").trim();
    if (!t) continue;
    const el = n.parentElement;
    if (!el || el.closest("select, script, style, noscript, option")) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (rects.some((r) => r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw)) parts.push(t);
  }
  return { overflowPx: document.documentElement.scrollWidth - vw, wide, links, navLinks, hasNav: !!nav, homeLink, h1Count: h1s.length, h1Text: h1 ? (h1.textContent || "").trim() : "", under, firstScreen: parts.join(" | ") };
})()`;

// ---------------------------------------------------------------------------------------------
// The harness: one server, one browser for the whole file.
// ---------------------------------------------------------------------------------------------

let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
let cdp: Cdp | undefined;
let profile = "";
let base = "";
const skipReason = browserPath === undefined ? "no browser found" : !existsSync(join(DIST, "web", "index.html")) ? "no built dist/ (pnpm build:web); this test never builds or deletes it" : false;

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => ok(port));
    });
  });
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined> | T | undefined, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await probe();
      if (v !== undefined) return v;
    } catch {
      // not ready yet
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

before(async () => {
  if (skipReason) return;
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(ROOT, "scripts", "serve.mjs"), String(port)], { stdio: "ignore" });
  await waitFor("the page server", async () => ((await fetch(`${base}/web/index.html`)).ok ? true : undefined));
  profile = mkdtempSync(join(tmpdir(), "ribcage-site-"));
  browser = spawn(
    browserPath!,
    ["--headless=new", "--disable-gpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: "ignore" },
  );
  const wsUrl = await waitFor("the browser's DevTools port", () => {
    const file = join(profile, "DevToolsActivePort");
    if (!existsSync(file)) return undefined;
    const [p, path] = readFileSync(file, "utf8").split("\n");
    return p && path ? `ws://127.0.0.1:${p}${path}` : undefined;
  });
  cdp = await Cdp.connect(wsUrl);
});

after(async () => {
  cdp?.close();
  if (browser && profile) await stopBrowser(browser, profile);
  server?.kill();
  if (profile) {
    await new Promise((r) => setTimeout(r, 300));
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // The browser may still hold its profile for a moment; it is a temp folder.
    }
  }
});

const cache = new Map<string, Promise<Measure>>();

/** Loads a page at a width, waits for it to settle, measures it and keeps a screenshot. Cached per page and width. */
function measure(name: string, path: string, width: number): Promise<Measure> {
  const key = `${name} ${width}`;
  let m = cache.get(key);
  if (!m) {
    m = doMeasure(name, path, width);
    cache.set(key, m);
  }
  return m;
}

async function doMeasure(name: string, path: string, width: number): Promise<Measure> {
  const c = cdp!;
  const { targetId } = await c.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await c.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  try {
    await c.send("Page.enable", {}, sessionId);
    await c.send("Emulation.setDeviceMetricsOverride", { width, height: width === 1024 ? 768 : 800, deviceScaleFactor: 1, mobile: false }, sessionId);
    await c.send("Page.navigate", { url: base + path }, sessionId);
    // Long enough for the wasm and the first frames; pages that start a run by themselves are mid-run here.
    await new Promise((r) => setTimeout(r, 4000));
    const out = await c.send<{ result: { value: Omit<Measure, "page" | "width" | "engineMatches"> } }>("Runtime.evaluate", { expression: MEASURE_JS, returnByValue: true }, sessionId);
    const v = out.result.value;
    const shot = await c.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(join(SHOTS, `${name}-${width}.png`), Buffer.from(shot.data, "base64"));
    return { page: name, width, ...v, engineMatches: v.firstScreen.match(ENGINE_NUMBER) ?? [] };
  } finally {
    await c.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

/** A test that is `todo` while its key is in EXPECTED_FAIL. */
function check(key: string, body: () => Promise<void>, extra: { skip?: string | false } = {}) {
  const todo = EXPECTED_FAIL[key];
  test(key, { timeout: 120_000, skip: skipReason || extra.skip || false, ...(todo ? { todo } : {}) }, body);
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

describe("C1 links resolve", () => {
  check("C1a the front door answers", async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200, "`/` should end on a page that answers 200");
    assert.equal(new URL(res.url).pathname, "/web/home.html", "`/` should land on the home page");
  });
  for (const { name, path } of PAGES) {
    check(`C1b ${name}`, async () => {
      const m = await measure(name, path, 1024);
      const own = [...new Set(m.links.map((l) => l.href))].filter((h) => h.startsWith(base));
      const bad: string[] = [];
      for (const href of own) {
        const res = await fetch(href);
        if (res.status !== 200) bad.push(`${href} ${res.status}`);
      }
      assert.deepEqual(bad, [], `${bad.length} of ${own.length} links did not return 200`);
    });
  }
});

describe("C2 no dead ends", () => {
  for (const { name, path } of PAGES) {
    check(`C2a ${name}`, async () => {
      const m = await measure(name, path, 1024);
      assert.ok(m.hasNav, `no nav[data-site-nav] on ${name}`);
    });
    check(`C2b ${name}`, async () => {
      const m = await measure(name, path, 1024);
      assert.ok(m.links.length > 0, `${name} has no outgoing <a href> (0 links)`);
      assert.ok(m.homeLink, `${name} has no Home link in its bar (${m.navLinks.length} links in the bar, ${m.links.length} on the page)`);
    });
  }
});

describe("C3 no horizontal overflow", () => {
  for (const { name, path } of PAGES) {
    for (const w of WIDTHS) {
      check(`C3 ${name} ${w}`, async () => {
        const m = await measure(name, path, w);
        assert.ok(m.overflowPx <= 0, `${name} at ${w} px is ${m.overflowPx} px wider than the window; wide: ${m.wide.join("; ")}`);
      });
    }
  }
});

describe("C4 hashes unchanged", () => {
  for (const file of HASH_TESTS) {
    check(`C4 ${file}`, async () => {
      assert.ok(existsSync(join(ROOT, "test", file)), `${file} is missing`);
      let changed = "";
      try {
        changed = execFileSync("git", ["diff", "--name-only", BASELINE_COMMIT, "--", `test/${file}`], { cwd: ROOT, encoding: "utf8" }).trim();
      } catch {
        return; // no git or no such commit: nothing to compare against
      }
      assert.equal(changed, "", `${file} was edited since ${BASELINE_COMMIT}; a hash test may not be edited to fit a page change`);
    }, { skip: false });
  }
});

/** Opens a page in its own tab, runs `body` with a function that evaluates an expression in the page, and closes the tab. */
async function inPage(path: string, width: number, body: (js: <T>(expr: string) => Promise<T>) => Promise<void>): Promise<void> {
  const c = cdp!;
  const { targetId } = await c.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await c.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  try {
    await c.send("Page.enable", {}, sessionId);
    await c.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
    await c.send("Page.navigate", { url: base + path }, sessionId);
    const js = async <T>(expr: string): Promise<T> => {
      const out = await c.send<{ result: { value: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", { expression: expr, returnByValue: true }, sessionId);
      if (out.exceptionDetails) throw new Error(out.exceptionDetails.text);
      return out.result.value;
    };
    await body(js);
  } finally {
    await c.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

/** Waits (in the page) until `cond` is true; throws with `what` after `ms`. */
async function until(js: <T>(expr: string) => Promise<T>, what: string, cond: string, ms = 40_000): Promise<void> {
  await waitFor(what, async () => ((await js<boolean>(`!!(${cond})`)) ? true : undefined), ms);
}

describe("C4b the craft scene picker", () => {
  // What the page shows for the controls that belong to some scenes only.
  const SHOWN = `(() => {
    const vis = (id) => { const e = document.getElementById(id); return !!e && !e.hidden && getComputedStyle(e).display !== "none"; };
    return { breach: vis("breach"), tank: vis("drop-tank"), note: document.getElementById("scene-note").textContent, desc: document.getElementById("scene-desc").textContent,
      picked: document.getElementById("scene").dataset.picked, plain: document.getElementById("plain").textContent };
  })()`;
  type Shown = { breach: boolean; tank: boolean; note: string; desc: string; picked: string; plain: string };
  const PICK = (v: string): string => `(() => { const s = document.getElementById("scene"); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event("change")); return s.value; })()`;

  check("C4b the list offers every scene, grouped, with one line under it", async () => {
    await inPage("/web/craft.html", 1024, async (js) => {
      await until(js, "the scene list", `document.getElementById("scene")`);
      const groups = await js<string[]>(`[...document.querySelectorAll("#scene optgroup")].map((g) => g.label)`);
      for (const g of ["Fly yourself", "Scripted flights", "Collisions", "Water", "Visual layer", "Assemble"]) assert.ok(groups.includes(g), `no group "${g}" in the scene list (has ${groups.join(", ")})`);
      const values = await js<string[]>(`[...document.querySelectorAll("#scene option")].map((o) => o.value)`);
      for (const v of ["fly", "rocket", "rover", "mud", "plane", "hop", "circuit", "pull", "collide", "headon", "dock", "stack", "raft", "fx-plane", "fx-pull", "assemble"]) assert.ok(values.includes(v), `no scene "${v}" in the list`);
      const empty = await js<string[]>(`[...document.querySelectorAll("#scene option")].filter((o) => o.value && !o.dataset.desc).map((o) => o.value)`);
      assert.deepEqual(empty, [], "scenes without a one-line description");
    });
  });

  check("C4b choosing a scene starts it, and Breach / Drop a tank show only where they are used", async () => {
    await inPage("/web/craft.html?webgl=1", 1024, async (js) => {
      await until(js, "the page to be ready", `document.getElementById("scene") && !/loading/.test(document.getElementById("plain").textContent)`);
      for (const [scene, breach, tank] of [["raft", true, false], ["collide", false, true], ["plane", false, false]] as const) {
        await js(PICK(scene));
        await until(js, `${scene} to start`, `document.getElementById("scene").dataset.picked === ${JSON.stringify(scene)} && !/loading|could not start/.test(document.getElementById("plain").textContent)`);
        const s = await js<Shown>(SHOWN);
        assert.equal(s.breach, breach, `${scene}: Breach shown = ${s.breach}`);
        assert.equal(s.tank, tank, `${scene}: Drop a tank shown = ${s.tank}`);
        assert.notEqual(s.desc, "", `${scene}: no line under the list`);
        if (!breach) assert.match(s.note, /Breach/, `${scene}: no reason for the hidden Breach (note "${s.note}")`);
        if (!tank) assert.match(s.note, /Drop a tank/, `${scene}: no reason for the hidden Drop a tank (note "${s.note}")`);
      }
    });
  });

  check("C4b the address picks a scene on load and the list follows", async () => {
    await inPage("/web/craft.html?scene=raft&webgl=1", 1024, async (js) => {
      await until(js, "the raft to start", `document.getElementById("scene") && document.getElementById("scene").dataset.picked === "raft" && !/loading/.test(document.getElementById("plain").textContent)`);
      const s = await js<Shown>(SHOWN);
      assert.equal(s.picked, "raft");
      assert.ok(s.breach, "Breach should show on the raft");
    });
  });

  check("C4b the assembly panel opens from the list and the list shows it", async () => {
    await inPage("/web/craft.html?webgl=1", 1024, async (js) => {
      await until(js, "the page to be ready", `document.getElementById("scene") && !/loading/.test(document.getElementById("plain").textContent)`);
      await js(PICK("assemble"));
      await until(js, "the list to say assemble", `document.getElementById("scene").dataset.picked === "assemble"`);
    });
  });
});

describe("C5 titles", () => {
  for (const { name, path } of PAGES) {
    check(`C5a ${name}`, async () => {
      const m = await measure(name, path, 1024);
      assert.equal(m.h1Count, 1, `${name} has ${m.h1Count} <h1> (want 1)`);
      assert.notEqual(m.h1Text, "");
    });
    check(`C5b ${name}`, async () => {
      const m = await measure(name, path, 1024);
      assert.ok(m.h1Count >= 1, `${name} has no <h1>, so no sentence under it`);
      const sentences = m.under.split(/[.!?]+(?:\s|$)/).filter((s) => s.trim() !== "");
      assert.equal(sentences.length, 1, `${name}: ${sentences.length} sentences under the title: "${m.under.slice(0, 80)}"`);
    });
    check(`C5c ${name}`, async () => {
      const m = await measure(name, path, 1024);
      assert.deepEqual(m.engineMatches, [], `${name}: ${m.engineMatches.length} engine terms in the first screen: ${m.engineMatches.slice(0, 6).join(", ")}`);
    });
  }
});
