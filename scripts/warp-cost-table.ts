// Purpose: Plan 029, 29.1: the cost-sweep table from the logs scripts/run-29-1-cost.sh leaves: one
// step's cost per scene natively (1 and 4 threads, core/examples/m8_bench.rs) and in WebAssembly in a
// browser (scripts/scale-browser.mjs), and how many steps fit the frame budget (src/physics-warp.ts).
// Value: each scene's warp ceiling, from the median of the measured runs.
// Usage: node --experimental-strip-types scripts/warp-cost-table.ts [dir]   (default artifacts/29-1; writes <dir>/table.md)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FRAME_BUDGET_MS, stepsInBudget } from '../src/physics-warp.ts';

interface Entry { name: string; label: string; nodes: number; from: number; limit: number }
interface Cell { ms: number; ok: boolean }

const dir = process.argv[2] ?? join('artifacts', '29-1');
const index = JSON.parse(readFileSync(join(dir, 'rcrd', 'index.json'), 'utf8')) as Entry[];
const read = (f: string): string => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');

/** m8_bench prints a row per file (name first, hash last), then its median line. */
function native(log: string): Map<string, Cell> {
  const out = new Map<string, Cell>();
  let last: string | null = null;
  let ok = false;
  for (const line of read(log).split(/\r?\n/)) {
    const t = line.trim().split(/\s+/);
    if (index.some((e) => e.name === t[0])) {
      last = t[0]!;
      ok = t[t.length - 1] === 'equal';
      continue;
    }
    const m = /^median ms ([\d.]+)/.exec(line.trim());
    if (m && last) {
      out.set(last, { ms: Number(m[1]), ok });
      last = null;
    }
  }
  return out;
}

function browser(): Map<string, Cell> {
  const out = new Map<string, Cell>();
  for (const line of read('rows.jsonl').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const r = JSON.parse(line) as { name: string; median_ms: number; hash_equal: boolean };
    out.set(r.name, { ms: r.median_ms, ok: r.hash_equal });
  }
  return out;
}

const cols: [string, Map<string, Cell>][] = [
  ['Native, 1 thread', native('native-1.log')],
  ['Native, 4 threads', native('native-4.log')],
  ['WebAssembly, browser, pool 4', browser()],
];
const cell = (c: Cell | undefined): string => (c ? `${c.ms.toFixed(3)}${c.ok ? '' : ' (hash DIFFERS)'} | ${stepsInBudget(c.ms)}` : '- | -');
const lines = [
  `| Scene | Nodes | Timed steps | ${cols.map(([n]) => `${n}: ms per step | steps per ${FRAME_BUDGET_MS} ms`).join(' | ')} |`,
  `|---|--:|--:|${cols.map(() => '--:|--:').join('|')}|`,
  ...index.map((e) => `| ${e.label} | ${e.nodes} | ${e.from}-${e.limit} | ${cols.map(([, m]) => cell(m.get(e.name))).join(' | ')} |`),
];
writeFileSync(join(dir, 'table.md'), lines.join('\n') + '\n');
console.log(lines.join('\n'));
