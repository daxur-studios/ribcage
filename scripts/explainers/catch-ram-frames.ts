/**
 * Purpose: dump the catch tower ram scenes' real motion (front view: x and y of every node, plus every
 * beam's strain in yield units and its yielded or broken flag) for web/explainers/catch-ram.html, so the
 * clip draws the engine's own numbers: a stock booster bouncing off the stock tower, a stock booster
 * crushed against it, a full-scale 200 t booster breaking tower members, the same hit with a booster
 * already caught on the arms, and a 60 m/s hit that brings the tower down.
 * Value: the explainer is the simulation, replayed; no hand-made animation. Runs are the ones the tests pin.
 * Usage: node scripts/explainers/catch-ram-frames.ts   (writes dist/web/explainers/catch-ram-frames.json)
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { catchScene, FULL, STOCK, type CatchSpec, type Ram } from '../../src/catch-scenes.ts';
import { measureCatch } from '../../src/catch-measure.ts';
import { runScene } from '../../src/collision-scenes.ts';
import { BEAM_BROKEN, BEAM_YIELDED, Core } from '../../src/core.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const r2 = (v: number) => Math.round(v * 100) / 100;

function dump(spec: CatchSpec, steps: number, ram: Ram, every: number) {
  const cs = catchScene(spec, 0, steps, { ram });
  const spans = cs.scene.spans;
  const n0 = spans[0]!.node0;
  const last = spans[spans.length - 1]!;
  const nodes = last.node0 + last.nodes - n0;
  const ends = Array.from(cs.scene.ends, (v) => v - n0);
  // Which part each node belongs to: 0 tower and arms, 1 caught booster, 2 rammer.
  const part = new Array<number>(nodes).fill(0);
  for (const s of spans) for (let i = 0; i < s.nodes; i++) part[s.node0 + i - n0] = s.name === 'booster' ? 1 : s.name === 'rammer' ? 2 : 0;
  const frames: number[][] = [];
  const ratio: number[][] = [];
  const flag: number[][] = [];
  runScene(core, cs.scene, (w, step) => {
    if (step % every !== 0) return;
    const p = w.positions();
    const bm = w.snapshot().beams;
    const f: number[] = [];
    for (let i = 0; i < nodes; i++) f.push(r2(p[3 * (n0 + i)]!), r2(p[3 * (n0 + i) + 1]!));
    frames.push(f);
    ratio.push(Array.from(bm.ratio, (v) => Math.round(Math.max(-9.9, Math.min(9.9, v)) * 100) / 100));
    flag.push(Array.from(bm.flags, (v) => ((v & BEAM_BROKEN) !== 0 ? 2 : (v & BEAM_YIELDED) !== 0 ? 1 : 0)));
  });
  const m = measureCatch(core, catchScene(spec, 0, steps, { ram }));
  return {
    nodes, ends, part, every, frames, ratio, flag, ram, steps,
    by: m.by, first: m.first, hash: m.hash.toString(), drift: r2(m.towerDrift), headShift: r2(m.headShift), headDrop: r2(m.headDrop),
    boosterY: r2(m.boosterY), boosterHeight: r2(m.boosterHeight), impact: m.ram,
  };
}

// The same runs the tests in test/catch-tower.test.ts pin (5 m/s stock, 60 m/s stock, 30 and 60 m/s full, 30 m/s full with a caught booster).
const out = {
  slow: dump(STOCK, 180, { at: 30, speed: 5, height: 18, alone: true }, 2),
  crush: dump(STOCK, 200, { at: 30, speed: 60, height: 18, alone: true }, 2),
  break: dump(FULL, 300, { at: 30, speed: 30, height: 20, alone: true }, 3),
  caught: dump(FULL, 1020, { at: 420, speed: 30, height: 20 }, 6),
  fall: dump(FULL, 600, { at: 30, speed: 60, height: 20, alone: true }, 4),
};
mkdirSync(new URL('../../dist/web/explainers/', import.meta.url), { recursive: true });
writeFileSync(new URL('../../dist/web/explainers/catch-ram-frames.json', import.meta.url), JSON.stringify(out));
for (const [k, v] of Object.entries(out)) console.log(k, 'frames', v.frames.length, 'hash', v.hash, 'by', JSON.stringify(v.by), 'drift', v.drift, 'headDrop', v.headDrop, 'boosterY', v.boosterY);
