// Plan 022, phase 22.2b: the blast front's arrival time and positive-phase duration curves.
//
// Source: the Kingery-Bulmash arrival time t_a and positive-phase duration t_d for a hemispherical
// surface burst of TNT, in the piecewise form of Swisdak (1994), "Simplified Kingery Airblast
// Calculations", metric units: ln(t / W^(1/3)) = A + B L + C L^2 + D L^3 + E L^4 + F L^5 with
// L = ln Z, Z = r / W^(1/3) in m/kg^(1/3), t in ms, W in kg of TNT. The same table as the impulse
// pieces in scripts/fit-blast-law.mjs.
//
// The core uses these pieces as they are (core/src/blast.rs, `TA_PIECES` and `TD_PIECES`), so its
// curves have no fit error; what they carry is the source's own small jumps at its piece joins,
// printed here. Below Z 0.06 the core takes t_a in a straight line to zero at Z = 0; below the
// impulse floor (Z 0.96) it holds t_d, as it holds the impulse.
//
// This script also fits one polynomial in L to each ln t (least squares on 801 points spaced
// evenly in L, as phase 22.0 did for the impulse) to show why the pieces were kept: a single
// degree-7 polynomial misses t_d by about 6%. It checks that t_a rises everywhere (the front never
// runs backwards, so its radius can be found by bisection) and that its far slope nears 1 / the
// speed of sound, an independent check on the coefficients. Writes a plot to
// artifacts/blast-law/times.svg (kept local).
//
//   node scripts/fit-blast-times.mjs [degree]   (default 7)

import { mkdirSync, writeFileSync } from 'node:fs';

const TA = [
  // [Z from, Z to, A, B, C, D, E, F]
  [0.06, 1.5, -0.7604, 1.8058, 0.1257, -0.0437, -0.031, -0.00669],
  [1.5, 40, -0.7137, 1.5732, 0.5561, -0.4213, 0.1054, -0.00929],
];
const TD = [
  [0.2, 1.02, 0.5426, 3.2299, -1.5931, -5.9667, -4.0815, -0.9149],
  [1.02, 2.8, 0.544, 2.7082, -9.7354, 14.3425, -9.7791, 2.8535],
  [2.8, 40, -2.4608, 7.1639, -5.6215, 2.2711, -0.44994, 0.03486],
];

const piece = (p, z) => {
  const l = Math.log(z);
  const [, , a, b, c, d, e, f] = p;
  return Math.exp(a + l * (b + l * (c + l * (d + l * (e + l * f)))));
};
const source = (t, z) => piece(z < t[0][0] ? t[0] : (t.find((q) => z >= q[0] && z < q[1]) ?? t[t.length - 1]), z);

const degree = Number(process.argv[2] ?? 7);
const Z_MAX = 40;
const N = 801;

/** Least squares by Householder QR on the Vandermonde matrix of L; returns the coefficients. */
function fit(t, zMin) {
  const L = [];
  const b = [];
  for (let k = 0; k < N; k++) {
    const l = Math.log(zMin) + ((Math.log(Z_MAX) - Math.log(zMin)) * k) / (N - 1);
    L.push(l);
    b.push(Math.log(source(t, Math.exp(l))));
  }
  const n = degree + 1;
  const A = L.map((l) => Array.from({ length: n }, (_, j) => l ** j));
  for (let j = 0; j < n; j++) {
    let norm = 0;
    for (let i = j; i < N; i++) norm += A[i][j] * A[i][j];
    norm = Math.sqrt(norm);
    const alpha = A[j][j] > 0 ? -norm : norm;
    const v = new Array(N).fill(0);
    for (let i = j; i < N; i++) v[i] = A[i][j];
    v[j] -= alpha;
    let vv = 0;
    for (let i = j; i < N; i++) vv += v[i] * v[i];
    if (vv === 0) continue;
    for (let c = j; c < n; c++) {
      let s = 0;
      for (let i = j; i < N; i++) s += v[i] * A[i][c];
      s = (2 * s) / vv;
      for (let i = j; i < N; i++) A[i][c] -= s * v[i];
    }
    let s = 0;
    for (let i = j; i < N; i++) s += v[i] * b[i];
    s = (2 * s) / vv;
    for (let i = j; i < N; i++) b[i] -= s * v[i];
  }
  const coef = new Array(n).fill(0);
  for (let j = n - 1; j >= 0; j--) {
    let s = b[j];
    for (let c = j + 1; c < n; c++) s -= A[j][c] * coef[c];
    coef[j] = s / A[j][j];
  }
  return coef;
}

const curve = (coef) => (z) => {
  const l = Math.log(z);
  let p = 0;
  for (let j = coef.length - 1; j >= 0; j--) p = p * l + coef[j];
  return Math.exp(p);
};

/** Largest relative error of `f` against the source on a grid finer than the fit's. */
function worst(t, f, zMin) {
  let w = 0;
  let at = 0;
  for (let k = 0; k <= 4000; k++) {
    const z = Math.exp(Math.log(zMin) + ((Math.log(Z_MAX) - Math.log(zMin)) * k) / 4000) * (1 - 1e-12);
    const e = Math.abs(f(z) / source(t, z) - 1);
    if (e > w) [w, at] = [e, z];
  }
  return { w, at };
}

const jumps = (t) => t.slice(1).map((p, k) => ({ z: p[0], jump: Math.abs(piece(p, p[0]) / piece(t[k], p[0]) - 1) }));

const out = [];
for (const [name, t, zMin] of [['t_a', TA, 0.2], ['t_d', TD, 0.96]]) {
  const coef = fit(t, zMin);
  const f = curve(coef);
  const { w, at } = worst(t, f, zMin);
  out.push({ name, t, zMin, f });
  console.log(`${name}: degree ${degree}, ${N} points, Z ${zMin} to ${Z_MAX}`);
  console.log(`  coefficients (ln t = sum c_j (ln Z)^j, t in ms/kg^(1/3)):`);
  coef.forEach((c, j) => console.log(`    c${j} = ${c.toPrecision(17)}`));
  console.log(`  largest relative error against the source: ${(w * 100).toFixed(3)}% at Z = ${at.toFixed(3)}`);
  console.log(`  source's own jumps at its piece joins: ${jumps(t).map((j) => `Z ${j.z}: ${(j.jump * 100).toFixed(2)}%`).join(', ')}`);
  for (const z of [0.2, 0.96, 1.29, 2, 5, 12.9, 20, 40].filter((z) => z >= zMin)) {
    console.log(`    Z ${String(z).padStart(5)}: source ${source(t, z).toFixed(4)}, fit ${f(z).toFixed(4)} ms/kg^(1/3)`);
  }
}

// What the core uses: the pieces. Their arrival time rises with Z everywhere (the join at Z 1.5
// steps up), so the front's radius is one number at each moment.
const rises = (f, lo) => {
  for (let k = 1; k <= 8000; k++) {
    const z0 = lo * (Z_MAX / lo) ** ((k - 1) / 8000) * (1 - 1e-12);
    const z1 = lo * (Z_MAX / lo) ** (k / 8000) * (1 - 1e-12);
    if (!(f(z1) > f(z0))) return false;
  }
  return true;
};
console.log(`the core uses the source pieces: t_a over Z 0.06 to 40, t_d over Z 0.96 to 40, no fit error`);
console.log(`  source t_a rises over the whole range: ${rises((z) => source(TA, z), 0.06)}`);
console.log(`  fitted t_a rises over its range: ${rises(out[0].f, 0.2)}`);
// Far from the charge the front slows to the speed of sound: dt_a/dZ nears 1/c0 (c0 = 340.3 m/s
// at sea level, 2.939 ms per m/kg^(1/3)).
for (const z of [10, 20, 30, 39.9]) {
  const h = 1e-5;
  console.log(`  dt_a/dZ at Z ${z}: source ${((source(TA, z * (1 + h)) - source(TA, z)) / (z * h)).toFixed(3)} ms per m/kg^(1/3) (sound 2.939)`);
}
// The two scenes the phase names.
for (const [w, r] of [[100, 6], [100, 60], [500e3, 1000]]) {
  const w3 = Math.cbrt(w);
  const z = r / w3;
  console.log(`  ${w} kg at ${r} m (Z ${z.toFixed(2)}): t_a ${(source(TA, z) * w3).toFixed(1)} ms, t_d ${(source(TD, Math.max(z, 0.96)) * w3).toFixed(1)} ms`);
}

// Plot: log-log, source and fit for both curves, and the relative errors underneath.
const W = 720;
const H = 520;
const top = { x0: 60, y0: 20, w: 640, h: 300 };
const bot = { x0: 60, y0: 360, w: 640, h: 130 };
const zLo = 0.2;
const lx = (z) => top.x0 + ((Math.log(z) - Math.log(zLo)) / (Math.log(Z_MAX) - Math.log(zLo))) * top.w;
const yLo = Math.log(0.02);
const yHi = Math.log(200);
const ly = (v) => top.y0 + top.h - ((Math.log(v) - yLo) / (yHi - yLo)) * top.h;
const ey = (e) => bot.y0 + bot.h / 2 - (e / 0.05) * (bot.h / 2);
const path = (f, yf, zMin) => {
  const pts = [];
  for (let k = 0; k <= 400; k++) {
    const z = Math.exp(Math.log(zMin) + ((Math.log(Z_MAX) - Math.log(zMin)) * k) / 400);
    pts.push(`${lx(z).toFixed(1)},${yf(f(z)).toFixed(1)}`);
  }
  return `M${pts.join('L')}`;
};
const colours = ['#2563eb', '#16a34a'];
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="sans-serif" font-size="12">
<rect width="${W}" height="${H}" fill="white"/>
<text x="${top.x0}" y="14">Arrival time t_a (blue) and duration t_d (green), ms/kg^(1/3), against Z, log-log; source grey</text>
<rect x="${top.x0}" y="${top.y0}" width="${top.w}" height="${top.h}" fill="none" stroke="#ccc"/>
${out.map((o, k) => `<path d="${path((z) => source(o.t, z), ly, o.zMin)}" fill="none" stroke="#999" stroke-width="4"/><path d="${path(o.f, ly, o.zMin)}" fill="none" stroke="${colours[k]}" stroke-width="1.5"/>`).join('\n')}
${[0.2, 0.5, 1, 2, 5, 10, 20, 40].map((z) => `<text x="${lx(z) - 8}" y="${top.y0 + top.h + 14}">${z}</text>`).join('')}
<text x="${bot.x0}" y="${bot.y0 - 6}">Relative error of each fit, ±5% full scale</text>
<rect x="${bot.x0}" y="${bot.y0}" width="${bot.w}" height="${bot.h}" fill="none" stroke="#ccc"/>
<line x1="${bot.x0}" x2="${bot.x0 + bot.w}" y1="${ey(0)}" y2="${ey(0)}" stroke="#ccc"/>
${out.map((o, k) => `<path d="${path((z) => o.f(z) / source(o.t, z) - 1, ey, o.zMin)}" fill="none" stroke="${colours[k]}" stroke-width="1.5"/>`).join('\n')}
</svg>`;
mkdirSync('artifacts/blast-law', { recursive: true });
writeFileSync('artifacts/blast-law/times.svg', svg);
console.log('plot: artifacts/blast-law/times.svg');
