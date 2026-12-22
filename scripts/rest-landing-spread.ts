// Purpose: Plan 040, phase 40.1: how much a hard landing's damage varies from hairline changes in the
// touchdown speed alone, next to how much resting on the way down changes it.
// Value: tells a real effect of rest in flight from a landing that sits on a knife edge.
// Usage (needs the release WebAssembly build):
//   node --experimental-strip-types scripts/rest-landing-spread.ts <craft> <speed> [runs]
// Modes: off = never sleeps; park = live in flight, may sleep on the ground (today); coast = rests in
// flight; flat = no planet with sleeping, which already rests on the way down today.
import { readFileSync } from 'node:fs';
import { Core, EVENT_BREAK, EVENT_YIELD } from '../src/core.ts';
import { PAD, prepareDrop } from '../src/landing.ts';
import { World } from '../src/world.ts';

const [craft, speedArg, runsArg = '9'] = process.argv.slice(2);
if (!craft || !speedArg) throw new Error('usage: rest-landing-spread.ts <craft> <speed> [runs]');
const read = (p: string): Buffer => readFileSync(new URL(p, import.meta.url));
const core = await Core.load(new Uint8Array(read('../target/wasm32-unknown-unknown/release/beam_core.wasm')));
const text = read(`../test/fixtures/${craft}.craft.json`).toString('utf8');
const speed = Number(speedArg);
const runs = Number(runsArg);

for (const mode of ['off', 'park', 'coast', 'flat'] as const) {
  const broken: number[] = [];
  const yielded: number[] = [];
  for (let k = 0; k < runs; k++) {
    // 0, then ±0.001%, ±0.002% and so on of the touchdown speed.
    const nudge = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 1e-5;
    const f = prepareDrop(text, PAD, speed * (1 + nudge), undefined, { aero: false });
    if (mode !== 'flat') f.setup.setPlanet({ centre: [0, -600_000, 0], radius: 600_000, g0: 9.81 });
    f.setup.setSleeping(mode === 'off' ? false : mode === 'flat' ? 'park' : mode);
    const world = new World(core);
    world.apply(f.setup);
    const [b, y] = [new Set<number>(), new Set<number>()];
    for (let s = Math.round((speed / 9.81) * 60) + 180; s > 0; s--) {
      world.step();
      for (const e of world.events()) {
        if (e.kind === EVENT_BREAK) b.add(e.index);
        if (e.kind === EVENT_YIELD) y.add(e.index);
      }
    }
    world.free();
    broken.push(b.size);
    yielded.push(y.size);
  }
  const mean = (a: number[]): string => (a.reduce((x, v) => x + v, 0) / a.length).toFixed(1);
  console.log(`${craft} ${speed} m/s ${mode.padEnd(5)} broken ${broken.join(' ')} (mean ${mean(broken)}); yielded ${yielded.join(' ')} (mean ${mean(yielded)})`);
}
