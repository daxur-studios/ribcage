/**
 * A headless page worth reading, waited for instead of guessed at.
 *
 * The old harness launched Chrome with `--virtual-time-budget` and `--dump-dom`: Chrome dumps the DOM
 * when 6 s of *virtual* time have passed, whatever the page is doing. Page start-up is asynchronous
 * (wasm compile, scene setup), and virtual time races through it, so the dump often caught the page
 * still saying "loading...". The test then threw the browser away and launched another one, up to
 * eight times. Measured on 2026-11-28: the raft scene takes 1.5 s of Node/WASM work, but five page
 * launches took 1.7 s, 16.1 s, 1.8 s, 303.7 s and 7.3 s, and only one of the five printed the hash.
 *
 * Here Chrome is launched once with remote debugging, and the test asks the page (over the DevTools
 * protocol) whether its status line holds a hash or a start error. That is a real-time wait with no
 * retries; the DOM is read once, after two frames have settled. A page that never gets there fails
 * once, with its own last status line in the message.
 *
 * Local test helper only: this never runs in the library or on a page.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

const BROWSERS = [
  process.env["BROWSER_PATH"] ?? "",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];

/** The first browser on this machine, or `undefined` when the tests should skip. */
export const browserPath: string | undefined = BROWSERS.find((p) => p !== "" && existsSync(p));

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm", ".rcrd": "application/octet-stream" };

/** What the page says about itself: the status line, its whole text, and whether it has got somewhere. */
interface PageState {
  plain: string;
  text: string;
  hash: boolean;
  bad: boolean;
  errors: string | null;
}

const READ_STATE = `(() => {
  const plain = document.querySelector('#plain')?.textContent ?? '';
  // The short status is the visible line; the engine numbers (and the hash) sit in a closed details.
  // textContent reads them either way, innerText would not.
  const status = document.querySelector('#status')?.textContent ?? '';
  return {
    plain,
    text: plain + '\\n' + status,
    hash: /hash 0x[0-9a-f]{16}/.test(status),
    bad: /could not start/i.test(plain + '\\n' + status),
    errors: document.documentElement.dataset.errors ?? null,
  };
})()`;

/** A minimal DevTools-protocol client: one request at a time is all the tests need. */
interface Cdp {
  call(method: string, params?: unknown): Promise<unknown>;
  close(): void;
}

async function connect(wsUrl: string): Promise<Cdp> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((ok, bad) => {
    ws.addEventListener("open", () => ok(), { once: true });
    ws.addEventListener("error", () => bad(new Error("could not connect to the DevTools socket")), { once: true });
  });
  let next = 0;
  const waiting = new Map<number, { ok: (v: unknown) => void; bad: (e: Error) => void; timer: NodeJS.Timeout }>();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String((event as MessageEvent).data)) as { id?: number; result?: unknown; error?: { message?: string } };
    if (msg.id === undefined) return;
    const w = waiting.get(msg.id);
    if (w === undefined) return;
    waiting.delete(msg.id);
    clearTimeout(w.timer);
    if (msg.error) w.bad(new Error(`${msg.error.message ?? "DevTools error"}`));
    else w.ok(msg.result);
  });
  // A browser that dies mid-run must fail the call, not leave the test waiting for its own timeout.
  ws.addEventListener("close", () => {
    for (const w of waiting.values()) {
      clearTimeout(w.timer);
      w.bad(new Error("the DevTools socket closed"));
    }
    waiting.clear();
  });
  return {
    call(method, params) {
      const id = ++next;
      return new Promise((ok, bad) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          bad(new Error(`${method} did not answer within 15 s`));
        }, 15_000);
        waiting.set(id, { ok, bad, timer });
        ws.send(JSON.stringify({ id, method, params: params ?? {} }));
      });
    },
    close: () => ws.close(),
  };
}

/** The port Chrome writes into `DevToolsActivePort`, once it is up. */
async function waitForPort(userData: string, child: ChildProcess, timeoutMs: number): Promise<number> {
  const file = join(userData, "DevToolsActivePort");
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(file)) {
      const first = readFileSync(file, "utf8").split(/\r?\n/, 1)[0];
      if (first !== undefined && /^\d+$/.test(first)) return Number(first);
    }
    if (child.exitCode !== null) throw new Error(`Chrome exited before it opened its debugging port (code ${child.exitCode})`);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Chrome did not open its debugging port within ${timeoutMs / 1000} s`);
}

interface Target {
  type?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

/** The page target for `base`, retried until Chrome has made it. */
async function waitForTarget(port: number, base: string, timeoutMs: number): Promise<Target> {
  const end = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < end) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = (await res.json()) as Target[];
      const page = list.find((t) => t.type === "page" && (t.url ?? "").startsWith(base) && t.webSocketDebuggerUrl !== undefined);
      if (page !== undefined) return page;
      last = list.map((t) => `${t.type}:${t.url ?? ""}`).join(", ");
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Chrome did not open a page target for ${base} within ${timeoutMs / 1000} s (${last})`);
}

/** Kills Chrome and every child it made; Windows needs `taskkill /T` for the renderer processes. */
function killTree(child: ChildProcess): void {
  if (process.platform === "win32" && child.pid !== undefined) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // Already gone.
    }
    return;
  }
  child.kill("SIGKILL");
}

/**
 * Loads `web/craft.html?<query>&webgl=1`, waits until the page prints a hash or says it could not
 * start, and returns the DOM. The page is asked over DevTools, so the dump never catches it
 * mid-start; one launch, no retries. `timeoutMs` is real time, and its message carries the page's
 * last status line so a failure says what the page was still doing.
 */
export async function pageDom(query: string, opts: { timeoutMs?: number } = {}): Promise<string> {
  if (browserPath === undefined) throw new Error("no browser found for the page tests");
  const timeoutMs = opts.timeoutMs ?? 120_000;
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
  const base = `http://127.0.0.1:${port}/web/craft.html`;
  const url = `${base}?${query}&webgl=1`;
  const userData = mkdtempSync(join(tmpdir(), "ribcage-cdp-"));
  let cdp: Cdp | null = null;
  const child = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      "--remote-allow-origins=*",
      `--user-data-dir=${userData}`,
      url,
    ],
    { stdio: "ignore" },
  );
  try {
    const devtools = await waitForPort(userData, child, 20_000);
    const target = await waitForTarget(devtools, base, 20_000);
    cdp = await connect(target.webSocketDebuggerUrl!);
    const end = Date.now() + timeoutMs;
    let last: PageState = { plain: "", text: "", hash: false, bad: false, errors: null };
    for (;;) {
      const res = (await cdp.call("Runtime.evaluate", { expression: READ_STATE, returnByValue: true })) as { result?: { value?: PageState } };
      last = res.result?.value ?? last;
      if (last.hash || last.bad) break;
      if (Date.now() > end) {
        throw new Error(`the page did not print a hash or an error within ${timeoutMs / 1000} s; it still says "${last.plain.slice(0, 120)}"`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    // Two frames let a late error or a last status write land before the DOM is copied.
    await cdp.call("Runtime.evaluate", {
      expression: "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))",
      awaitPromise: true,
      returnByValue: true,
    });
    const dom = (await cdp.call("Runtime.evaluate", { expression: "document.documentElement.outerHTML", returnByValue: true })) as { result?: { value?: string } };
    return dom.result?.value ?? "";
  } finally {
    cdp?.close();
    killTree(child);
    // Windows can still hold the profile for a moment after taskkill; the directory is throwaway either way.
    await new Promise((r) => setTimeout(r, 200));
    try {
      rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // A leftover temp profile is not a test result.
    }
    server.close();
  }
}

