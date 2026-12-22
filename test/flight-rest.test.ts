/**
 * Plan 040, phase 40.1: the real craft resting in flight around a planet (`setSleeping('coast')`),
 * each compared with the same drop kept live in flight (`setSleeping('park')`). They must coast at
 * the 4 substep floor, wake before the ground is solved, and break and yield as the live craft does.
 * core/tests/flight_rest.rs holds the small scenes: orbit, air, engine, hit, blast, save, threads.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, EVENT_BREAK, EVENT_WAKE, EVENT_YIELD } from '../src/core.ts';
import { clearance, PAD, prepareDrop } from '../src/landing.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}.craft.json`, import.meta.url), 'utf8');

interface Drop {
  touch: number;
  firstYield: number;
  yielded: Set<number>;
  broken: Set<number>;
  /** Substeps on the step before touchdown, and wakes before it. */
  coastSubsteps: number;
  coastWakes: number;
  restedAtTouch: boolean;
}

function drop(name: string, speed: number, mode: 'park' | 'coast'): Drop {
  const f = prepareDrop(fixture(name), PAD, speed, undefined, { aero: false });
  f.setup.setPlanet({ centre: [0, -600_000, 0], radius: 600_000, g0: 9.81 });
  f.setup.setSleeping(mode);
  const world = new World(core);
  assert.equal(world.apply(f.setup).rejected, 0);
  const out: Drop = { touch: -1, firstYield: -1, yielded: new Set(), broken: new Set(), coastSubsteps: 0, coastWakes: 0, restedAtTouch: false };
  const end = Math.round((speed / 9.81) * 60) + 240;
  for (let s = 0; s < end; s++) {
    const asleep = world.sleep().asleep.some((a) => a !== 0);
    const sub = world.step();
    let wakes = 0;
    for (const e of world.events()) {
      if (e.kind === EVENT_WAKE) wakes++;
      if (e.kind === EVENT_YIELD) {
        if (out.firstYield < 0) out.firstYield = s;
        out.yielded.add(e.index);
      }
      if (e.kind === EVENT_BREAK) out.broken.add(e.index);
    }
    if (out.touch < 0) {
      if (clearance(f.loaded.craft, world.positions(), f.field) < 0.002) {
        out.touch = s;
        out.restedAtTouch = asleep;
      } else {
        out.coastSubsteps = sub;
        out.coastWakes += wakes;
      }
    }
  }
  world.free();
  return out;
}

const show = (d: Drop): string => `touch ${d.touch}, first yield ${d.firstYield}, ${d.yielded.size} yielded, ${d.broken.size} broken, ${d.coastSubsteps} substeps and ${d.coastWakes} wakes before touchdown`;

// The last number is how far the broken beam count may differ. The hopper at 30 m/s breaks 152 beams
// after resting and 144 live, every time, as a craft resting on the way down over flat ground does
// today (scripts/rest-landing-spread.ts, ER 040). The tall rocket at 20 m/s is left out: hairline
// changes in speed alone move the live craft between 0 and 28 broken beams.
for (const [name, speed, allowed] of [['hopper', 12, 0], ['hopper', 20, 0], ['hopper', 30, 8], ['tall-rocket', 12, 0], ['two-stage', 20, 0]] as const) {
  test(`${name} resting on the way down lands at ${speed} m/s as the live one does`, () => {
    const live = drop(name, speed, 'park');
    const rest = drop(name, speed, 'coast');
    console.log(`${name} ${speed} m/s live: ${show(live)}\n${name} ${speed} m/s rest: ${show(rest)}`);
    assert.ok(live.touch > 0 && !live.restedAtTouch && live.coastSubsteps > 4, 'the live craft pays for its flex');
    assert.equal(rest.coastSubsteps, 4);
    assert.equal(rest.coastWakes, 0);
    assert.equal(rest.touch, live.touch);
    assert.equal(rest.firstYield, live.firstYield);
    assert.ok(Math.abs(rest.broken.size - live.broken.size) <= allowed, `${rest.broken.size} broken after resting, ${live.broken.size} live`);
  });
}
