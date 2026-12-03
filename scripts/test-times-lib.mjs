// Purpose: keep a local list of how long each test file (TypeScript) and test binary (Rust) takes.
// Value: shows which tests are slow without anyone re-running or timing them by hand; the list
// updates itself whenever the tests run. Output stays local in artifacts/test-times/ (gitignored).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'artifacts', 'test-times');
const jsonPath = join(dir, 'times.json');
const mdPath = join(dir, 'test-times.md');

/** Merge `entries` ({ key: seconds }) of one kind ('ts' | 'rust') into the saved list and rewrite the report. */
export function recordTimes(kind, entries) {
  mkdirSync(dir, { recursive: true });
  const all = existsSync(jsonPath) ? JSON.parse(readFileSync(jsonPath, 'utf8')) : {};
  const at = new Date().toISOString().slice(0, 16).replace('T', ' ');
  for (const [name, seconds] of Object.entries(entries)) {
    const key = `${kind}: ${name}`;
    // A single-file run is not slower than the same file in a full run, but keep the latest either way.
    all[key] = { seconds: Math.round(seconds * 100) / 100, at };
  }
  writeFileSync(jsonPath, JSON.stringify(all, null, 1));
  const rows = Object.entries(all).sort((a, b) => b[1].seconds - a[1].seconds);
  // Entries with " > " are single tests inside a file that is already listed, so leave them out of the total.
  const total = rows.filter(([k]) => !k.includes(' > ')).reduce((n, [, v]) => n + v.seconds, 0);
  const lines = [
    '# Test times (local, regenerated on every run)',
    '',
    `Total of all listed entries: ${Math.round(total)} s across ${rows.length} entries. Slowest first.`,
    '',
    '| seconds | last measured | test |',
    '|---:|---|---|',
    ...rows.slice(0, 60).map(([k, v]) => `| ${v.seconds} | ${v.at} | ${k} |`),
  ];
  writeFileSync(mdPath, lines.join('\n') + '\n');
  return mdPath;
}
