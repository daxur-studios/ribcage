/**
 * Purpose: dump the catch tower scene's real motion (front view, x and y of every node) for the
 * explainer page web/explainers/catch.html, so the clip draws the engine's own numbers.
 * Value: the explainer is the simulation, replayed; no hand-made animation.
 * Usage: node scripts/explainers/catch-frames.ts   (writes dist/web/explainers/catch-frames.json)
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { catchScene, STOCK } from '../../src/catch-scenes.ts';
import { runScene } from '../../src/collision-scenes.ts';
import { Core } from '../../src/core.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const STEPS = 720;
const EVERY = 4;

function dump(x: number) {
  const cs = catchScene(STOCK, x, STEPS);
  const t = cs.scene.spans[0]!;
  const b = cs.scene.spans[1]!;
  const frames: number[][] = [];
  const angle: number[] = [];
  runScene(core, cs.scene, (w, step) => {
    if (step % EVERY !== 0) return;
    const p = w.positions();
    const f: number[] = [];
    for (let i = 0; i < t.nodes + b.nodes; i++) {
      const n = t.node0 + i;
      f.push(Math.round(p[3 * n]! * 100) / 100, Math.round(p[3 * n + 1]! * 100) / 100);
    }
    frames.push(f);
    angle.push(Math.round(w.joints().angle[0]! * 1000) / 1000);
  });
  return {
    towerNodes: t.nodes,
    boosterNodes: b.nodes,
    towerBeams: cs.tower.beams.map((e) => [e.a, e.b]),
    boosterBeams: cs.booster.beams.map((e) => [e.a, e.b]),
    closeAt: cs.closeAt,
    lockAt: cs.lockAt,
    every: EVERY,
    frames,
    angle,
  };
}

mkdirSync(new URL('../../dist/web/explainers/', import.meta.url), { recursive: true });
writeFileSync(new URL('../../dist/web/explainers/catch-frames.json', import.meta.url), JSON.stringify({ stock: dump(0), miss: dump(6) }));
console.log('wrote catch-frames.json');
