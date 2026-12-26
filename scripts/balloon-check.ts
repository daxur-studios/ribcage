/**
 * What the balloon base does when it is left alone, holed or hit, and what a step costs.
 *   node --experimental-strip-types scripts/balloon-check.ts [seconds] [splits]
 */
import { readFileSync } from 'node:fs';
import { BalloonBase, type BalloonOptions } from '../src/balloon-base.ts';
import { Core } from '../src/core.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const text = readFileSync(new URL('../test/fixtures/plane.craft.json', import.meta.url), 'utf8');
const seconds = Number(process.argv[2] ?? 8), splits = Number(process.argv[3] ?? 1);

const hit = (y: number): BalloonOptions => ({ plane: { text, at: [0, y], rate: 7 } });
const only = process.argv[4];
const trials = ([
  ['left alone', {}, 0],
  ['small hole', {}, 0.5],
  ['plane into cell', hit(17.5), 0],
  ['plane into mount', hit(2.5), 0],
  ['plane into deck', hit(-1.2), 0],
  ['hydrogen on Venus', { ...hit(17.5), gas: 'hydrogen' }, 0],
  ['hydrogen on Earth', { ...hit(17.5), gas: 'hydrogen', place: 'earth' }, 0],
  ['tall cells', { ...hit(17.5), tall: 1.5 }, 0],
] as [string, BalloonOptions, number][]).filter(([name]) => !only || name.includes(only));
for (const [name, options, hole] of trials) {
  const base = new BalloonBase(core, { ...options, splits });
  base.cells[2]!.puncture = hole;
  const times: number[] = [];
  let worst = 0;
  console.log(`\n${name}: ${base.world.nodeCount} nodes, ${base.world.beamCount} beams, ${(base.massKg / 1000).toFixed(1)} t`);
  for (let t = 1; t <= seconds * 60; t++) {
    const start = performance.now();
    base.step();
    const ms = performance.now() - start;
    times.push(ms);
    worst = Math.max(worst, ms);
    if (!Number.isFinite(base.height)) { console.log(`  BLEW UP at step ${t}`); break; }
    if (t % 60 === 0) {
      console.log(`  ${t / 60}s height ${base.height.toFixed(1)} sink ${base.sinking.toFixed(1)} tilt ${base.tilt.toFixed(0)} | lift % ` +
        base.cells.map((c) => `${(600 * c.liftN / base.fullLiftN).toFixed(0)}${base.attached(c) ? '' : '-off'}`).join(' ') +
        ` | torn ${base.cells.map((c) => base.broken(c.fabric)).join(' ')} mounts ${base.cells.map((c) => base.broken(c.mount)).join(' ')} lines ${base.cells.map((c) => base.broken(c.lines)).join(' ')}` +
        ` | plane beams broken ${base.broken(base.planeBeams.map((_, i) => i))}`);
    }
  }
  const sorted = times.slice(10).sort((a, b) => a - b);
  console.log(`  step ms: median ${sorted[sorted.length >> 1]!.toFixed(2)} p95 ${sorted[Math.floor(sorted.length * 0.95)]!.toFixed(2)} worst ${worst.toFixed(1)}`);
  base.free();
}
