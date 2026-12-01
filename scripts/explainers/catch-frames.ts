/**
 * Purpose: dump the catch tower scenes' real motion (front view: x and y of every node, plus every
 * beam's strain in yield units and its yielded or broken flag) for web/explainers/catch.html, so the
 * clip draws the engine's own numbers: the stock catch, the full-scale catch, an overloaded tank
 * crushing on the arms, and a hard shove buckling the tower.
 * Value: the explainer is the simulation, replayed; no hand-made animation.
 * Usage: node scripts/explainers/catch-frames.ts   (writes dist/web/explainers/catch-frames.json)
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { catchScene, FULL, STOCK, type CatchSpec } from '../../src/catch-scenes.ts';
import { measureCatch } from '../../src/catch-measure.ts';
import { runScene } from '../../src/collision-scenes.ts';
import { BEAM_BROKEN, BEAM_YIELDED, Core } from '../../src/core.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const EVERY = 6;
const r2 = (v: number) => Math.round(v * 100) / 100;

function dump(spec: CatchSpec, steps: number, hit?: { at: number; steps: number; force: [number, number, number]; above: number }) {
  const cs = catchScene(spec, 0, steps, hit ? { hit } : {});
  const t = cs.scene.spans[0]!;
  const b = cs.scene.spans[1]!;
  const n0 = t.node0;
  const nodes = b.node0 + b.nodes - n0;
  const ends = Array.from(cs.scene.ends, (v) => v - n0);
  const frames: number[][] = [];
  const ratio: number[][] = [];
  const flag: number[][] = [];
  const angle: number[] = [];
  runScene(core, cs.scene, (w, step) => {
    if (step % EVERY !== 0) return;
    const p = w.positions();
    const bm = w.snapshot().beams;
    const f: number[] = [];
    for (let i = 0; i < nodes; i++) f.push(r2(p[3 * (n0 + i)]!), r2(p[3 * (n0 + i) + 1]!));
    frames.push(f);
    ratio.push(Array.from(bm.ratio, (v) => Math.round(Math.max(-9.9, Math.min(9.9, v)) * 100) / 100));
    flag.push(Array.from(bm.flags, (v) => ((v & BEAM_BROKEN) !== 0 ? 2 : (v & BEAM_YIELDED) !== 0 ? 1 : 0)));
    angle.push(r2(w.joints().angle[0]!));
  });
  // The same run again for its summary numbers (the page prints them).
  const m = measureCatch(core, catchScene(spec, 0, steps, hit ? { hit } : {}));
  return {
    nodes, ends, every: EVERY, towerNodes: t.nodes, frames, ratio, flag, angle,
    drift: r2(m.towerDrift), yields: m.yields, breaks: m.breaks, by: m.by, boosterY: r2(m.boosterY),
    maxStrain: { tower: m.maxStrain.tower, armL: m.maxStrain.armL, boosterH: r2(m.boosterHeight) },
    armStrain: Math.max(m.maxStrain.armL, m.maxStrain.armR),
    towerStrain: m.maxStrain.tower,
    towerYields: m.by.tower.yields + m.by.armL.yields + m.by.armR.yields,
    boosterHits: m.by.booster.yields + m.by.booster.breaks,
  };
}

const out = {
  stock: dump(STOCK, 720),
  full: dump(FULL, 900),
  over: dump({ ...STOCK, boosterMass: 15000, dropHeight: 6 }, 700),
  shove: dump(STOCK, 900, { at: 400, steps: 30, force: [24e6, 0, 0], above: 15 }),
};
mkdirSync(new URL('../../dist/web/explainers/', import.meta.url), { recursive: true });
writeFileSync(new URL('../../dist/web/explainers/catch-frames.json', import.meta.url), JSON.stringify(out));
for (const [k, v] of Object.entries(out)) console.log(k, 'frames', v.frames.length, 'drift', v.drift, 'yields', v.yields, 'breaks', v.breaks, 'armStrain', v.armStrain.toFixed(4), 'towerStrain', v.towerStrain.toFixed(4));
