/**
 * Plan 013, phase 13.5: the pinned wing at the default structural damping, through the generator and
 * the assembler (`compileCraft` sends `STRUCT_DAMP_DEFAULT` for every craft node).
 *
 * E2: tip plucked 10 cm (or as far as the force cap allows) and released; half peak-to-peak of the
 * pluck response under 1.0 cm in the 1 s window ending at 3 s and under 0.2 cm in the one ending at 6 s,
 * and at least 3 crossings in the first 2 s when the first mode is above 1 Hz. One row per wing
 * (the owner's spars and the generator default) and material; the table is printed and written to
 * `artifacts/stability/wing-ring.tsv` (local).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRUCT_DAMP_DEFAULT } from '../src/parts/part.ts';
import { DT, loadCore, OWNER_SPAR, type WingOptions } from './stability-support.ts';
import { pluckedRing } from './stability-wing-support.ts';

const core = await loadCore();
const STEPS = 600;

/** Seconds until the response's 1 s half peak-to-peak first drops below `level` metres and stays there. */
function settleTime(r: Float64Array, level: number): number {
  let last = 0;
  for (let end = 60; end <= r.length; end += 6) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = end - 60; i < end; i++) {
      lo = Math.min(lo, r[i]!);
      hi = Math.max(hi, r[i]!);
    }
    if (0.5 * (hi - lo) >= level) last = end;
  }
  return last * DT;
}

test(`pinned wings at the default rate (${STRUCT_DAMP_DEFAULT} /s) settle like metal (E2)`, () => {
  const rows = ['wing\tmaterial\tpeak_cm\tf_Hz\ta1_cm\ta3_cm\ta6_cm\tcross_2s\tto_1cm_s\tto_2mm_s\tto_1mm_s'];
  const failures: string[] = [];
  for (const [wing, spar] of [['owner', OWNER_SPAR], ['default', undefined]] as const) {
    for (const material of ['aluminium', 'steel', 'carbon'] as const) {
      const o: WingOptions = { material, sparArea: spar };
      const { ring } = pluckedRing(core, o, STEPS, 0.1);
      const row = [wing, material, ring.peak * 100, ring.freq, ring.a1 * 100, ring.a3 * 100, ring.a6 * 100, ring.crossings2s, settleTime(ring.r, 0.01), settleTime(ring.r, 0.002), settleTime(ring.r, 0.001)];
      rows.push(row.map((v) => (typeof v === 'number' ? +v.toPrecision(3) : v)).join('\t'));
      if (!(ring.a3 < 0.01)) failures.push(`${wing} ${material}: a3 ${(ring.a3 * 100).toFixed(3)} cm`);
      if (!(ring.a6 < 0.002)) failures.push(`${wing} ${material}: a6 ${(ring.a6 * 100).toFixed(3)} cm`);
      if (ring.freq > 1 && ring.crossings2s < 3) failures.push(`${wing} ${material}: ${ring.crossings2s} crossings in 2 s at ${ring.freq.toFixed(2)} Hz`);
    }
  }
  mkdirSync(new URL('../artifacts/stability/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../artifacts/stability/wing-ring.tsv', import.meta.url), rows.join('\n') + '\n');
  console.log(rows.join('\n'));
  assert.deepEqual(failures, []);
});
