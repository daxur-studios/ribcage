// Purpose: plan 015, phase 15.1: turn the local sweep rows (artifacts/scale/rows.jsonl, b.jsonl) into the
// tables of the engineering record. The latest row per point and target wins (a re-measure replaces a loaded run).
// Usage: node scripts/scale-report.mjs [artifacts/scale]
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'artifacts/scale';
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split(String.fromCharCode(10)).filter(Boolean).map((l) => JSON.parse(l)) : []);
const all = lines(join(dir, 'rows.jsonl'));
const index = JSON.parse(readFileSync(join(dir, 'rcrd', 'index.json'), 'utf8')).filter((e) => e.status === 'ok');
const get = new Map();
for (const r of all) if (r.target !== 'hash') get.set(`${r.name}|${r.target}|${r.target === 'wasm' ? 1 : r.threads}`, r);
const at = (name, target, th) => get.get(`${name}|${target}|${th}`);
const f = (v, d = 2) => (v === undefined || v === null ? '-' : Number(v).toFixed(d));
const out = [];
const p = (s = '') => out.push(s);

p('## Scaling (median ms per step over the timed window; n1 = native 1 thread, n4 = native 4, w = WebAssembly in Node 1, b = browser sim worker + 4 pool)');
for (const sc of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8']) {
  p();
  p(`### ${sc}`);
  p('| point | craft | nodes | joints | wheels | pairs | n1 | n4 | speed-up | w | b | b/n4 | us/node (n1) | max load % |');
  p('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const e of index.filter((x) => x.id === sc)) {
    const a = at(e.name, 'native', 1), b = at(e.name, 'native', 4), w = at(e.name, 'wasm', 1), br = at(e.name, 'browser', 4);
    const load = Math.max(a?.cpu_busy_pct ?? 0, b?.cpu_busy_pct ?? 0, w?.cpu_busy_pct ?? 0);
    p(`| ${e.name} | ${e.craft} | ${a?.nodes} | ${e.joints} | ${e.wheels} | ${f(b?.pairs, 0)} | ${f(a?.median_ms)} | ${f(b?.median_ms)} | ${f(a?.median_ms / b?.median_ms, 2)} | ${f(w?.median_ms)} | ${f(br?.median_ms)} | ${f(br?.median_ms / b?.median_ms, 2)} | ${f((a?.median_ms * 1000) / a?.nodes, 2)} | ${f(load, 0)} |`);
  }
}
p();
p('## Time breakdown, ms per step (forces / search / touch / build / tasks / task_sum / task_max / merge / after; WebAssembly has no profile)');
for (const [name, th] of [['S2-64', 1], ['S2-64', 4], ['S3-64', 1], ['S3-64', 4], ['S8-160', 1], ['S8-160', 4]]) {
  const r = at(name, 'native', th);
  if (r) p(`- ${name} native ${th}: ${['forces', 'search', 'touch', 'build', 'tasks', 'task sum', 'task max', 'merge', 'after'].map((k) => f(r.parts[k], 3)).join(' / ')} (median ${f(r.median_ms)}, islands ${f(r.islands, 1)}, pairs ${f(r.pairs, 0)})`);
}
p();
p('## Copy share (browser, simulation worker alone)');
for (const r of all.filter((x) => x.copy_share !== undefined)) p(`- ${r.name}: ${f(r.copy_share * 100, 1)}% of a step`);
p();
p('## B1 to B5');
const b = lines(join(dir, 'b.jsonl'));
for (const r of b) p(`- ${r.tag} ${r.name}: median ${f(r.median_ms, 3)} fastest ${f(r.fastest_ms, 3)} max-step ${f(r.max_step_ms, 2)} search ${f(r.search_ms, 3)} contact ${f(r.contact_ms, 3)} (${r.contact_steps} steps) islands ${f(r.islands, 1)} pairs ${f(r.pairs, 0)} nodes ${r.nodes} hash_equal ${r.hash_equal}`);
console.log(out.join(String.fromCharCode(10)));
