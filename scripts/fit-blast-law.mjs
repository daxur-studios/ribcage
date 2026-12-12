// Plan 022, phase 22.0: fit the blast law's scaled impulse curve and print the frozen coefficients.
//
// Source: the Kingery-Bulmash positive-phase scaled impulse for a hemispherical surface burst of
// TNT, in the piecewise form of Swisdak (1994), "Simplified Kingery Airblast Calculations", metric
// units: ln(i / W^(1/3)) = A + B L + C L^2 + D L^3 + E L^4 with L = ln Z, Z = r / W^(1/3) in
// m/kg^(1/3), i in kPa·ms (= Pa·s), W in kg of TNT.
//
// The fit: one polynomial in L for ln(i_s), least squares on 801 points spaced evenly in L over
// Z from 0.96 (the floor) to 40 (relative error is what matters, so the fit is on the log). Prints the
// coefficients (to paste into core/src/blast.rs), the fit's largest relative error against the
// source, and writes a plot to artifacts/blast-law/fit.svg (kept local).
//
//   node scripts/fit-blast-law.mjs [degree] [z floor]   (defaults 7 and 0.96: the frozen fit)

import { mkdirSync, writeFileSync } from 'node:fs';

const PIECES = [
  // [Z from, Z to, A, B, C, D, E]
  [0.2, 0.96, 5.522, 1.117, 0.6, -0.292, -0.087],
  [0.96, 2.38, 5.465, -0.308, -1.464, 1.362, -0.432],
  [2.38, 33.7, 5.2749, -0.4677, -0.2499, 0.0588, -0.00554],
  [33.7, 158.3, 5.9825, -1.062, 0, 0, 0],
];

/** Source scaled impulse, Pa·s per kg^(1/3), at scaled distance z. */
function source(z) {
  const p = PIECES.find((q) => z >= q[0] && z < q[1]) ?? PIECES[PIECES.length - 1];
  const l = Math.log(z);
  const [, , a, b, c, d, e] = p;
  return Math.exp(a + l * (b + l * (c + l * (d + l * e))));
}

// The floor: the source peaks at Z 0.96 and dips below it (a near-field hump); the law holds its
// value there for every closer node, so a nearer node never takes less.
const Z_MIN = Number(process.argv[3] ?? 0.96);
const Z_MAX = 40;
const degree = Number(process.argv[2] ?? 7);
const N = 801;

// Points evenly spaced in L.
const L = [];
const Y = [];
for (let k = 0; k < N; k++) {
  const l = Math.log(Z_MIN) + ((Math.log(Z_MAX) - Math.log(Z_MIN)) * k) / (N - 1);
  L.push(l);
  Y.push(Math.log(source(Math.exp(l))));
}

// Least squares by Householder QR on the Vandermonde matrix (columns 1, L, L^2, ...).
const m = N;
const n = degree + 1;
const A = L.map((l) => Array.from({ length: n }, (_, j) => l ** j));
const b = Y.slice();
for (let j = 0; j < n; j++) {
  let norm = 0;
  for (let i = j; i < m; i++) norm += A[i][j] * A[i][j];
  norm = Math.sqrt(norm);
  const alpha = A[j][j] > 0 ? -norm : norm;
  const v = new Array(m).fill(0);
  for (let i = j; i < m; i++) v[i] = A[i][j];
  v[j] -= alpha;
  let vv = 0;
  for (let i = j; i < m; i++) vv += v[i] * v[i];
  if (vv === 0) continue;
  for (let c = j; c < n; c++) {
    let s = 0;
    for (let i = j; i < m; i++) s += v[i] * A[i][c];
    s = (2 * s) / vv;
    for (let i = j; i < m; i++) A[i][c] -= s * v[i];
  }
  let s = 0;
  for (let i = j; i < m; i++) s += v[i] * b[i];
  s = (2 * s) / vv;
  for (let i = j; i < m; i++) b[i] -= s * v[i];
}
const coef = new Array(n).fill(0);
for (let j = n - 1; j >= 0; j--) {
  let s = b[j];
  for (let c = j + 1; c < n; c++) s -= A[j][c] * coef[c];
  coef[j] = s / A[j][j];
}

/** The fitted curve. */
function fitted(z) {
  const l = Math.log(z);
  let p = 0;
  for (let j = n - 1; j >= 0; j--) p = p * l + coef[j];
  return Math.exp(p);
}

// Error on a finer grid than the fit's.
let worst = 0;
let worstZ = 0;
for (let k = 0; k <= 4000; k++) {
  const z = Math.exp(Math.log(Z_MIN) + ((Math.log(Z_MAX) - Math.log(Z_MIN)) * k) / 4000);
  const e = Math.abs(fitted(z) / source(z) - 1);
  if (e > worst) {
    worst = e;
    worstZ = z;
  }
}
// The source's own jumps at its piece boundaries, for scale.
const jumps = [0.96, 2.38, 33.7].map((z) => {
  const below = PIECES.find((q) => z > q[0] && z <= q[1]);
  const l = Math.log(z);
  const [, , a, bb, c, d, e] = below;
  const lo = Math.exp(a + l * (bb + l * (c + l * (d + l * e))));
  return { z, jump: Math.abs(source(z) / lo - 1) };
});

console.log(`degree ${degree}, ${N} points, Z ${Z_MIN} to ${Z_MAX}`);
console.log(`coefficients (ln i_s = sum c_j (ln Z)^j, i_s in Pa·s/kg^(1/3)):`);
coef.forEach((c, j) => console.log(`  c${j} = ${c.toPrecision(17)}`));
console.log(`largest relative error against the source: ${(worst * 100).toFixed(3)}% at Z = ${worstZ.toFixed(3)}`);
console.log(`source's own jumps at its piece boundaries: ${jumps.map((j) => `Z ${j.z}: ${(j.jump * 100).toFixed(2)}%`).join(', ')}`);
for (const z of [0.96, 1, 2, 5, 10, 20, 40]) {
  console.log(`  Z ${String(z).padStart(4)}: source ${source(z).toFixed(3)}, fit ${fitted(z).toFixed(3)} Pa·s/kg^(1/3)`);
}

// Plot: log-log, source and fit, and the relative error underneath.
const W = 720;
const H = 520;
const top = { x0: 60, y0: 20, w: 640, h: 300 };
const bot = { x0: 60, y0: 360, w: 640, h: 130 };
const lx = (z) => top.x0 + ((Math.log(z) - Math.log(Z_MIN)) / (Math.log(Z_MAX) - Math.log(Z_MIN))) * top.w;
const iMin = Math.log(fitted(Z_MAX) * 0.8);
const iMax = Math.log(fitted(Z_MIN) * 1.25);
const ly = (i) => top.y0 + top.h - ((Math.log(i) - iMin) / (iMax - iMin)) * top.h;
const ey = (e) => bot.y0 + bot.h / 2 - (e / 0.03) * (bot.h / 2);
const path = (f, yf) => {
  const pts = [];
  for (let k = 0; k <= 400; k++) {
    const z = Math.exp(Math.log(Z_MIN) + ((Math.log(Z_MAX) - Math.log(Z_MIN)) * k) / 400);
    pts.push(`${lx(z).toFixed(1)},${yf(f(z)).toFixed(1)}`);
  }
  return `M${pts.join('L')}`;
};
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="sans-serif" font-size="12">
<rect width="${W}" height="${H}" fill="white"/>
<text x="${top.x0}" y="14">Scaled impulse i_s (Pa·s/kg^(1/3)) against Z (m/kg^(1/3)), log-log: source grey, fit blue</text>
<rect x="${top.x0}" y="${top.y0}" width="${top.w}" height="${top.h}" fill="none" stroke="#ccc"/>
<path d="${path(source, ly)}" fill="none" stroke="#999" stroke-width="4"/>
<path d="${path(fitted, ly)}" fill="none" stroke="#2563eb" stroke-width="1.5"/>
${[1, 2, 5, 10, 20, 40].map((z) => `<text x="${lx(z) - 8}" y="${top.y0 + top.h + 14}">${z}</text>`).join('')}
<text x="${bot.x0}" y="${bot.y0 - 6}">Relative error of the fit, ±3% full scale (largest ${(worst * 100).toFixed(2)}%)</text>
<rect x="${bot.x0}" y="${bot.y0}" width="${bot.w}" height="${bot.h}" fill="none" stroke="#ccc"/>
<line x1="${bot.x0}" x2="${bot.x0 + bot.w}" y1="${ey(0)}" y2="${ey(0)}" stroke="#ccc"/>
<path d="${path((z) => fitted(z) / source(z) - 1, ey)}" fill="none" stroke="#dc2626" stroke-width="1.5"/>
</svg>`;
mkdirSync('artifacts/blast-law', { recursive: true });
writeFileSync('artifacts/blast-law/fit.svg', svg);
console.log('plot: artifacts/blast-law/fit.svg');
