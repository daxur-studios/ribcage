/**
 * Plan 013, phase 13.0: the pinned-wing ringing, measured. No solver change.
 *
 * Quick mode (default): the owner's wing (span 5 m, aluminium, spar 3e-5 m^2, 600 kg, 5 bays, fuselage truss pinned)
 * at the generators' damping, plus its undamped twin. Structural damping is sent as 0 (13.5 made it the
 * assembler's default), so these runs stay the undamped state 13.0 measured. Long mode (`RIBCAGE_LONG=1`): the full table (both spar sets,
 * three materials, damping 0.05 to 1.0) and the free wing for ten minutes; it is written to `artifacts/stability/`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, DT, LONG, loadCore, OWNER_SPAR, WINDOW_STEPS, type WingOptions } from './stability-support.ts';
import { wingRow, wingRun, type WingRow } from './stability-wing-support.ts';

const core = await loadCore();
const owner = (material: WingOptions['material'], zeta: number): WingOptions => ({ material, sparArea: OWNER_SPAR, zeta, structDamp: 0 });

test('owner wing: the pinned release rings for tens of seconds, as reported', () => {
  const row = wingRow(core, 'owner', owner('aluminium', 0.05), 1800);
  // The owner saw about 3.6 cm of tip movement between 8 s and 25 s; the reproduction must be within 30%.
  assert.ok(row.moving8to25 > 3.6 * 0.7 && row.moving8to25 < 3.6 * 1.3, `moving 8 to 25 s: ${row.moving8to25.toFixed(2)} cm`);
  // Linear pluck response, first mode near 1.4 Hz, decaying.
  assert.ok(row.freq > 1 && row.freq < 2, `first mode ${row.freq} Hz`);
  assert.ok(row.zetaM > 0 && row.zetaM < 0.1, `zeta_m ${row.zetaM}`);
});

test('owner wing: with beam damping off the wing still loses energy, and the beams add the rest', () => {
  const on = wingRow(core, 'owner', owner('aluminium', 0.05), 1800);
  const off = wingRow(core, 'owner', owner('aluminium', 0), 1800);
  assert.ok(off.zetaM > 0, 'the undamped wing decays by itself');
  const added = on.zetaM - off.zetaM;
  // The working explanation (per-beam damping gives zeta * omega_m / omega_b) within a factor of 2 for the part the beams add.
  assert.ok(added > 0.5 * on.predicted && added < 2 * on.predicted, `added ${added.toFixed(4)} vs predicted ${on.predicted.toFixed(4)}`);
});

const header = ['wing', 'material', 'zeta', 'moving_8_25_cm', 'moving_25_50_cm', 'a1_cm', 'a3_cm', 'a6_cm', 'cross_2s', 'f_Hz', 'zeta_m', 'zeta_m_at_zeta0', 'predicted_added', 'predicted_all', 'omega_b'];

test('long: the full wing table', { skip: !LONG }, () => {
  const rows: string[] = [header.join('\t')];
  for (const [wing, spar] of [['owner', OWNER_SPAR], ['default', undefined]] as const) {
    for (const material of ['aluminium', 'steel', 'carbon'] as const) {
      const base: WingRow = wingRow(core, wing, { material, sparArea: spar, zeta: 0, structDamp: 0 }, 3000);
      for (const zeta of [0.05, 0.2, 0.5, 1.0]) {
        const r = wingRow(core, wing, { material, sparArea: spar, zeta, structDamp: 0 }, 3000);
        rows.push([r.wing, r.material, r.zeta, r.moving8to25, r.moving25to50, r.a1, r.a3, r.a6, r.crossings2s, r.freq, r.zetaM, base.zetaM, r.predicted, r.predictedAll, r.omegaB].map((v) => (typeof v === 'number' ? +v.toPrecision(3) : v)).join('\t'));
      }
    }
  }
  mkdirSync(new URL('../artifacts/stability/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../artifacts/stability/wings.tsv', import.meta.url), rows.join('\n') + '\n');
  console.log(rows.join('\n'));
});

test('long: the free wing in free fall, ten minutes', { skip: !LONG }, () => {
  const lines: string[] = [];
  for (const material of ['aluminium', 'steel', 'carbon'] as const) {
    for (const pluck of [0, 3000]) {
      const steps = 36000;
      const run = wingRun(core, owner(material, 0.05), false, steps, pluck);
      const a: number[] = [];
      const K: number[] = [];
      for (let w = 0; w * WINDOW_STEPS < steps; w++) {
        let lo = Infinity;
        let hi = -Infinity;
        let km = 0;
        for (let i = w * WINDOW_STEPS; i < (w + 1) * WINDOW_STEPS; i++) {
          lo = Math.min(lo, run.y[i]!);
          hi = Math.max(hi, run.y[i]!);
          km = Math.max(km, run.k[i]!);
        }
        a.push(0.5 * (hi - lo));
        K.push(km);
      }
      const v = classify(a, K);
      lines.push(`free wing ${material} pluck ${pluck} N: ${v.class} sigma ${v.sigma.toFixed(4)} /s, K slope ${v.sigmaK.toFixed(4)}, a(0..10s) ${a[0]!.toExponential(2)}, a(590..600s) ${a[a.length - 1]!.toExponential(2)}, spin ${run.spin.toExponential(1)} rad/s`);
    }
  }
  void DT;
  writeFileSync(new URL('../artifacts/stability/free-wing.txt', import.meta.url), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
});
