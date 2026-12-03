/**
 * Purpose: plan 015, phase 15.10: draws the sweep's rows (phase 15.1, one JSON object per line) as
 * median step time against node count, one curve per target and thread count, with the table under it.
 * Value: the scaling curves can be read without opening the rows by hand.
 * Notes: local only. The rows are measured on one machine and are not committed; the build copies
 * them beside the page when they exist, and the page also takes a file.
 */

interface Row {
  name: string;
  scene: string;
  point: number;
  variant: string;
  target: string;
  threads: number;
  nodes: number;
  median_ms: number;
}

/** The latest row of each name, target and thread count; hash-check rows hold no timing. */
function latest(text: string): Row[] {
  const rows = new Map<string, Row>();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let r: Row;
    try {
      r = JSON.parse(line) as Row;
    } catch {
      continue;
    }
    if (r.target === 'hash' || typeof r.median_ms !== 'number') continue;
    rows.set(`${r.name}|${r.target}|${r.threads}`, r);
  }
  return [...rows.values()];
}

const COLOURS = ['#6cb6ff', '#f2a65a', '#8bd48b', '#d98cd9', '#e5d35a', '#f27a7a'];
const SVG = 'http://www.w3.org/2000/svg';

function el(tag: string, text = ''): HTMLElement {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
}

function svg(tag: string, attrs: Record<string, string | number>, text = ''): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.textContent = text;
  return e;
}

function chart(series: [string, Row[]][]): SVGElement {
  const all = series.flatMap(([, r]) => r);
  const maxX = Math.max(1, ...all.map((r) => r.nodes));
  const maxY = Math.max(1e-3, ...all.map((r) => r.median_ms));
  const W = 560;
  const H = 200;
  const x = (v: number): number => 48 + (v / maxX) * (W - 60);
  const y = (v: number): number => H - 24 - (v / maxY) * (H - 40);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img' });
  root.append(
    svg('path', { d: `M48 12V${H - 24}H${W - 8}`, stroke: '#556', fill: 'none' }),
    svg('text', { x: 4, y: 12, fill: '#99a', 'font-size': 10 }, `${maxY.toFixed(1)} ms`),
    svg('text', { x: W - 8, y: H - 8, fill: '#99a', 'font-size': 10, 'text-anchor': 'end' }, `${maxX} nodes`),
  );
  series.forEach(([, rows], i) => {
    const colour = COLOURS[i % COLOURS.length]!;
    root.append(svg('polyline', { points: rows.map((r) => `${x(r.nodes)},${y(r.median_ms)}`).join(' '), fill: 'none', stroke: colour }));
    for (const r of rows) root.append(svg('circle', { cx: x(r.nodes), cy: y(r.median_ms), r: 2.5, fill: colour }));
  });
  return root;
}

function draw(text: string): void {
  const rows = latest(text);
  const out = document.getElementById('curves')!;
  out.replaceChildren();
  const scenes = new Map<string, Row[]>();
  for (const r of rows) {
    const key = r.variant ? `${r.scene} ${r.variant}` : r.scene;
    scenes.set(key, [...(scenes.get(key) ?? []), r]);
  }
  for (const [scene, own] of [...scenes].sort(([a], [b]) => a.localeCompare(b))) {
    const by = new Map<string, Row[]>();
    for (const r of own.sort((a, b) => a.point - b.point)) {
      const key = `${r.target}, ${r.threads} thread${r.threads === 1 ? '' : 's'}`;
      by.set(key, [...(by.get(key) ?? []), r]);
    }
    const series = [...by].sort(([a], [b]) => a.localeCompare(b));
    const table = el('table');
    const head = el('tr');
    for (const h of ['target', 'point', 'nodes', 'median ms/step']) head.append(el('th', h));
    table.append(head);
    series.forEach(([name, rs], i) => {
      for (const r of rs) {
        const tr = el('tr');
        const first = el('td', name);
        first.style.color = COLOURS[i % COLOURS.length]!;
        tr.append(first, el('td', String(r.point)), el('td', String(r.nodes)), el('td', r.median_ms.toFixed(2)));
        table.append(tr);
      }
    });
    const wrap = el('div');
    wrap.className = 'scroll';
    wrap.append(table);
    out.append(el('h2', scene), chart(series), wrap);
  }
  document.getElementById('summary')!.textContent = rows.length ? 'Measurements loaded; open the curves below.' : 'That file holds no measurements.';
}

const file = document.getElementById('file') as HTMLInputElement;
file.addEventListener('change', () => void file.files?.[0]?.text().then(draw));

void fetch('./scale-rows.jsonl')
  .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
  .then(draw)
  .catch(() => {
    document.getElementById('summary')!.textContent = 'No measurements here yet: choose a rows file.';
  });
