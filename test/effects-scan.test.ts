/**
 * Purpose: plan 009, phase 9.0, the static check of the wall. Nothing under `src/effects/` may
 * import a command builder, a `World` or `Core` value, the simulation host or client, or the
 * recording player, and none may name a core write call. The scan runs on the tree (must pass) and
 * on planted sources (must fail).
 * Value: an effect that "improves" itself by reaching for a writer is caught before it runs.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const EFFECTS = fileURLToPath(new URL("../src/effects/", import.meta.url));

/** Modules an effect must never import, by file name. `core.ts` is allowed for types only. */
const FORBIDDEN_FILES = new Set([
  "commands", "world", "world-view", "sim-client", "sim-host", "sim-worker", "pool-worker", "worker-lane",
  "recording", "flight", "landing", "assembly-panel", "design", "bridge", "plane-flight", "sim-page",
]);
/** Names that only a writer has. */
const FORBIDDEN_NAMES = /\b(?:CommandBatch|applyCommands|hostNew|hostFree|rc_[a-z_]*(?:set|apply|step|free|new|write)[a-z_]*|new\s+World|new\s+Core|Core\.load)\b/;

/** Problems found in one source file (empty when clean). */
export function scan(file: string, source: string): string[] {
  const problems: string[] = [];
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  // import and export-from statements, dynamic imports and require.
  const spec = /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of code.matchAll(spec)) {
    const path = m[2] ?? m[3] ?? m[4]!;
    const typeOnly = m[1] !== undefined;
    const base = (path.split("/").pop() ?? path).replace(/\.(?:ts|js)$/, "");
    if (!path.startsWith(".")) problems.push(`${file}: imports the package ${path}`);
    else if (base === "core") {
      if (!typeOnly) problems.push(`${file}: value import of the core module (${path}); type imports only`);
    } else if (FORBIDDEN_FILES.has(base)) problems.push(`${file}: imports ${path}`);
  }
  const name = code.match(FORBIDDEN_NAMES);
  if (name) problems.push(`${file}: names ${name[0]}`);
  return problems;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? sources(join(dir, d.name)) : d.name.endsWith(".ts") ? [join(dir, d.name)] : []));
}

test("the scan passes on every file under src/effects", () => {
  const files = sources(EFFECTS);
  assert.ok(files.length >= 4, `scanned ${files.length} files`);
  const problems = files.flatMap((f) => scan(f.slice(EFFECTS.length), readFileSync(f, "utf8")));
  assert.deepEqual(problems, []);
});

test("the scan fails on a planted command import, writer import and core write call", () => {
  const plants: [string, string][] = [
    ["a command builder", "import { CommandBatch } from '../commands.ts';\nexport const x = 1;"],
    ["a world value", 'import { World } from "../world.ts";'],
    ["a core value", "import { Core } from '../core.ts';"],
    ["the sim client", "import { SimClient } from '../sim-client.ts'"],
    ["a re-export", "export { Player } from '../recording.ts';"],
    ["a dynamic import", "const m = await import('../commands.ts');"],
    ["a writer name", "const b = new CommandBatch();"],
    ["a core export", "x.rc_apply_commands(h);"],
    ["a package", "import fs from 'fs';"],
  ];
  for (const [what, src] of plants) assert.notDeepEqual(scan("plant.ts", src), [], `the scan missed ${what}`);
});

test("the scan allows type-only imports of the core's data shapes and sibling effect files", () => {
  assert.deepEqual(scan("ok.ts", "import type { CoreEvent } from '../core.ts';\nimport { frameInput } from './frame-input.ts';\n// import { World } from '../world.ts' is only a comment"), []);
});
