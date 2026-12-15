/**
 * Plan 022, phase 22.2c: sweeps "Blast near a bare tower" over yields, tower distances and member
 * blast widths, and prints, per run and tower, the frame members broken, the roof's largest
 * sideways travel, how far the roof's middle dropped and the hash. Tuning aid; the test pins the
 * chosen numbers. Each run prints a progress line as it starts; the summary also goes to
 * `artifacts/blast-bare/sweep.txt`.
 * Usage: node --experimental-strip-types scripts/blast-bare-sweep.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK } from '../src/core.ts';
import { blastAction, buildBareBlastTowers, MEMBER_BLAST_WIDTH, type BlastTower } from '../src/blast-scenes.ts';
import { STANDARD_TOWER } from '../src/scenes3d.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const SECONDS = 8;
const storeys = STANDARD_TOWER.storeys;
/** [yield kg, near x, far x, member width]. */
const runs: [number, number, number, number][] = [];
for (const y of [100, 400, 1000, 4000]) runs.push([y, 6, -80, MEMBER_BLAST_WIDTH]);
runs.push([400, 6, -80, 0], [1000, 6, -40, MEMBER_BLAST_WIDTH], [4000, 6, -40, MEMBER_BLAST_WIDTH], [4000, 6, -120, MEMBER_BLAST_WIDTH]);
const out: string[] = [];
let done = 0;
for (const [yieldKg, nearX, farX, width] of runs) {
  console.log(JSON.stringify({ type: 'progress', done, total: runs.length, unit: 'runs', message: `runs: W=${yieldKg} near=${nearX} far=${farX} width=${width}` }));
  const w = new World(core);
  const b = new CommandBatch();
  const lay = buildBareBlastTowers(b, { nearX, farX, beamWidth: width });
  if (w.apply(b).rejected !== 0) throw new Error('build rejected');
  const towers: BlastTower[] = [lay.near, lay.far];
  const frame = [0, 0];
  const sway = [0, 0];
  const drop = [0, 0];
  const roof = (t: BlastTower, p: Float64Array): [number, number] => {
    let sx = 0;
    let sy = 0;
    for (let c = 0; c < 4; c++) {
      sx += p[3 * t.node(storeys, c)]!;
      sy += p[3 * t.node(storeys, c) + 1]!;
    }
    return [sx / 4 - t.x, sy / 4];
  };
  const p0 = w.positions();
  const y0 = towers.map((t) => roof(t, p0)[1]);
  for (let s = 0; s < SECONDS * 60; s++) {
    const c = new CommandBatch();
    blastAction(c, s, yieldKg);
    w.apply(c);
    w.step();
    for (const e of w.events()) {
      if (e.kind !== EVENT_BREAK) continue;
      towers.forEach((t, k) => {
        if (e.index >= t.beam0 && e.index < t.beam0 + t.beamCount) frame[k]!++;
      });
    }
    const p = w.positions();
    towers.forEach((t, k) => {
      const [x, y] = roof(t, p);
      sway[k] = Math.max(sway[k]!, Math.abs(x));
      drop[k] = Math.max(drop[k]!, y0[k]! - y);
    });
  }
  const line = towers.map((t, k) => `broken ${frame[k]}/${t.beamCount} sway ${sway[k]!.toFixed(3)} drop ${drop[k]!.toFixed(3)}`);
  const msg = `W=${yieldKg} near=${nearX} far=${farX} width=${width}: NEAR ${line[0]} | FAR ${line[1]} | hash ${w.stateHash.toString(16)}`;
  console.log(msg);
  out.push(msg);
  w.free();
  done++;
}
mkdirSync(new URL('../artifacts/blast-bare/', import.meta.url), { recursive: true });
writeFileSync(new URL('../artifacts/blast-bare/sweep.txt', import.meta.url), out.join('\n') + '\n');
console.log(JSON.stringify({ type: 'progress', done, total: runs.length, unit: 'runs', message: 'runs: done' }));
