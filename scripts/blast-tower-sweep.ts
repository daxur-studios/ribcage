/**
 * Plan 022, phase 22.2: sweeps the "Blast near a tower" scene over yields, tower distances and tie
 * materials and prints, per run and tower, the broken frame beams, the broken wall ties on the face
 * looking at the blast and on the other faces, the walls torn fully off, the roof's largest
 * sideways travel and the hash. Tuning aid; the test pins the chosen numbers.
 * Usage: node --experimental-strip-types scripts/blast-tower-sweep.ts
 */
import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK } from '../src/core.ts';
import { blastAction, buildBlastTowers, type BlastTower } from '../src/blast-scenes.ts';
import { MEMBER, STANDARD_TOWER } from '../src/scenes3d.ts';
import { World } from '../src/world.ts';
import type { Material } from '../src/design.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const SECONDS = 8;
const ties: Record<string, Material> = {
  strong: MEMBER,
  weak: { ...MEMBER, ea: 5e7, yieldStrain: 0.002, breakStrain: 0.004 },
};
const runs: [number, number, number, string][] = [];
for (const t of ['strong', 'weak']) for (const y of [25, 100, 400]) runs.push([y, 6, -40, t]);
runs.push([100, 6, -60, 'strong'], [400, 6, -80, 'strong']);
const storeys = STANDARD_TOWER.storeys;
let done = 0;
for (const [yieldKg, nearX, farX, tName] of runs) {
  console.log(JSON.stringify({ type: 'progress', done, total: runs.length, unit: 'runs', message: `runs: ${tName} W=${yieldKg} near=${nearX} far=${farX}` }));
  const w = new World(core);
  const b = new CommandBatch();
  const lay = buildBlastTowers(b, { nearX, farX, tie: ties[tName]! });
  if (w.apply(b).rejected !== 0) throw new Error('build rejected');
  const towers: BlastTower[] = [lay.near, lay.far];
  const frame = [0, 0];
  const faceTies = [0, 0];
  const otherTies = [0, 0];
  const tiesLeft = towers.map(() => new Array<number>(4 * storeys).fill(4));
  const sway = [0, 0];
  const roof = (t: BlastTower, p: Float64Array): number => {
    let sx = 0;
    for (let c = 0; c < 4; c++) sx += p[3 * t.node(storeys, c)]!;
    return sx / 4 - t.x;
  };
  for (let s = 0; s < SECONDS * 60; s++) {
    const c = new CommandBatch();
    blastAction(c, s, yieldKg);
    w.apply(c);
    w.step();
    for (const e of w.events()) {
      if (e.kind !== EVENT_BREAK) continue;
      for (let k = 0; k < 2; k++) {
        const t = towers[k]!;
        if (e.index < t.beam0 || e.index >= t.beam0 + t.beamCount) continue;
        if (e.index < t.tie0) frame[k]!++;
        else {
          const panel = (e.index - t.tie0) >> 2;
          tiesLeft[k]![panel]!--;
          if ((panel & 3) === t.blastFace) faceTies[k]!++;
          else otherTies[k]!++;
        }
      }
    }
    const p = w.positions();
    for (let k = 0; k < 2; k++) sway[k] = Math.max(sway[k]!, Math.abs(roof(towers[k]!, p)));
  }
  const line = towers.map((t, k) => {
    const off = tiesLeft[k]!.filter((n) => n === 0).length;
    return `frame ${frame[k]} ties face ${faceTies[k]}/${4 * storeys} other ${otherTies[k]} walls off ${off} sway ${sway[k]!.toFixed(3)}`;
  });
  console.log(`${tName} W=${yieldKg} near=${nearX} far=${farX}: NEAR ${line[0]} | FAR ${line[1]} | hash ${w.stateHash.toString(16)}`);
  w.free();
  done++;
}
