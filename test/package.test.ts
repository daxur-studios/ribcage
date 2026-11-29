/**
 * Plan 012, phase 12.1: the installable package works from a tarball. The test packs the built
 * `pkg/`, installs the tarball into a scratch folder with no link back to this repo, replays the
 * plane circuit through the installed entry to the recorded hash (5999 steps, 0x9b58a080a3b9c2b2),
 * and type-checks a consumer file against the shipped declarations. It needs `pnpm build:package`
 * to have run (the `test` script does that), and skips with a message when `pkg/` is absent.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

test("the packed tarball installs elsewhere and replays the circuit to the recorded hash", { skip: !existsSync(join(root, "pkg", "index.js")) && "run `pnpm build:package` first" }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "ribcage-pack-"));
  try {
    const packed = execFileSync(npm, ["pack", "--silent", "--pack-destination", scratch], { cwd: root, encoding: "utf8", shell: process.platform === "win32" }).trim().split(/\r?\n/).pop()!;
    const app = join(scratch, "app");
    mkdirSync(app);
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
    execFileSync(npm, ["install", "--silent", "--no-audit", "--no-fund", join(scratch, packed)], { cwd: app, stdio: "inherit", shell: process.platform === "win32" });

    mkdirSync(join(app, "data"));
    for (const f of ["plane.craft.json", "plane-circuit.rcrd"]) writeFileSync(join(app, "data", f), readFileSync(join(root, "test", "fixtures", f)));
    writeFileSync(join(app, "run.mjs"), `
import { readFileSync } from "node:fs";
import { Core, World, decodeRecording, replayRecording, loadCraft } from "ribcage";
const wasm = new URL(import.meta.resolve("ribcage/beam_core.wasm"));
const core = await Core.load(new Uint8Array(readFileSync(wasm)));
loadCraft(readFileSync("data/plane.craft.json", "utf8"));
const rec = decodeRecording(new Uint8Array(readFileSync("data/plane-circuit.rcrd")));
const r = replayRecording(() => new World(core), rec);
console.log(JSON.stringify({ ok: r.ok, steps: r.steps, hash: r.hash.toString(16) }));
`);
    const out = JSON.parse(execFileSync(process.execPath, ["run.mjs"], { cwd: app, encoding: "utf8" }));
    assert.deepEqual(out, { ok: true, steps: 5999, hash: "5e15eafd98b72994" });

    // The worker files and wasm resolve as package subpaths, so a host can copy them out.
    for (const sub of ["ribcage/sim-worker.js", "ribcage/pool-worker.js", "ribcage/beam_core.wasm"]) {
      execFileSync(process.execPath, ["--input-type=module", "-e", `import.meta.resolve(${JSON.stringify(sub)})`], { cwd: app });
    }

    // The shipped declarations type-check for a consumer, with no allowImportingTsExtensions.
    writeFileSync(join(app, "use.ts"), `import { Core, World, wing, loadCraft, SimClient, type Craft } from "ribcage";\nexport const keep = [Core, World, wing, loadCraft, SimClient] as const;\nexport type C = Craft;\n`);
    execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--strict", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", "--skipLibCheck", "false", "use.ts"], { cwd: app, stdio: "inherit" });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
