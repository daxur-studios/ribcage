/**
 * Purpose: the plan 014 (14.8) catch tower test matrix, run and printed with measured numbers: the
 * stock booster held 60 s, the full-scale booster, an overloaded drop, a lateral miss and a hard
 * shove on the tower.
 * Value: every outcome, failures included, comes from one command: `node scripts/catch-matrix.ts`.
 */
import { readFileSync } from 'node:fs';
import { catchScene, FULL, STOCK, type CatchSpec, type Hit } from '../src/catch-scenes.ts';
import { measureCatch } from '../src/catch-measure.ts';
import { Core } from '../src/core.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

interface Case { name: string; spec: CatchSpec; x?: number; steps: number; hit?: Hit }
const only = process.argv[2];
const shove = (spec: CatchSpec, name: string, mn: number, at: number): Case => ({ name, spec, steps: at + 500, hit: { at, steps: 30, force: [mn * 1e6, 0, 0], above: 15 } });
const cases: Case[] = [
  { name: 'stock 1.5 t, held 60 s', spec: STOCK, steps: 3600 },
  { name: 'full-scale 200 t, held 60 s', spec: FULL, steps: 3600 },
  { name: 'overload: 1.5 t arms, 15 t booster', spec: { ...STOCK, boosterMass: 15000 }, steps: 1500 },
  { name: 'overload: 1.5 t arms, 15 t booster, dropped 6 m', spec: { ...STOCK, boosterMass: 15000, dropHeight: 6 }, steps: 1500 },
  { name: 'overload: 1.5 t arms, 15 t booster, dropped 12 m', spec: { ...STOCK, boosterMass: 15000, dropHeight: 12 }, steps: 1500 },
  { name: 'overload: full-scale 200 t booster, dropped 8 m', spec: { ...FULL, dropHeight: 8 }, steps: 1500 },
  { name: 'overload: full-scale arms, 800 t booster', spec: { ...FULL, boosterMass: 800000 }, steps: 1500 },
  { name: 'lateral miss, stock, 6 m off', spec: STOCK, x: 6, steps: 900 },
  { name: 'lateral miss, full-scale, 9 m off', spec: FULL, x: 9, steps: 900 },
  ...[1, 2, 4, 8, 12, 16, 24].map((mn) => shove(STOCK, `tower shove, stock, ${mn} MN for 0.5 s`, mn, 400)),
  ...[20, 50, 100, 200].map((mn) => shove(FULL, `tower shove, full-scale, ${mn} MN for 0.5 s`, mn, 600)),
];
for (const c of cases) {
  if (only && !new RegExp(only).test(c.name)) continue;
  const cs = catchScene(c.spec, c.x ?? 0, c.steps, c.hit ? { hit: c.hit } : {});
  const m = measureCatch(core, cs);
  const f = (v: number, d = 3) => v.toFixed(d);
  console.log(`\n== ${c.name}`);
  console.log(`  by part (yields/breaks): ${(Object.keys(m.by) as (keyof typeof m.by)[]).map((k) => `${k} ${m.by[k].yields}/${m.by[k].breaks}`).join(', ')}`);
  console.log(`  yields ${m.yields} breaks ${m.breaks} jointBroken ${m.jointBroken}  first: ${m.first ? `${m.first.kind} step ${m.first.step} ${m.first.part} beam ${m.first.beam} strain ${f(m.first.strain, 4)}` : 'none'}`);
  console.log(`  max strain tower ${f(m.maxStrain.tower, 4)} armL ${f(m.maxStrain.armL, 4)} armR ${f(m.maxStrain.armR, 4)} booster ${f(m.maxStrain.booster, 4)}  (steel yields at 0.0175)`);
  console.log(`  booster mean y ${f(m.boosterY, 2)} ${f(m.boosterWidth, 1)} wide ${f(m.boosterHeight, 1)} tall, last-second move ${f(m.boosterSpeed)} m; tower drift ${f(m.towerDrift)} m base ${f(m.baseDrift, 6)} m; arm angles ${m.angles.map((a) => f(a)).join(',')}`);
  console.log(`  contactStep ${m.contactStep} hash ${m.hash} ${f(m.ms, 2)} ms/step`);
}
