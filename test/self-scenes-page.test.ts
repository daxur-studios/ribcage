// Purpose: plan 016, phase 16.7: the craft page's self-collision scenes (src/self-scenes.ts) play on
// the real core, with self-collision on they list and push self pairs and with it off they list
// none, and the two runs differ. Value: the page's group and toggle stand on this.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { scenarioFor, type Scenario } from '../src/craft-page.ts';
import { SELF_LEG_CUT_STEP, SELF_LEG_SPEED } from '../src/self-scenes.ts';
import { EVENT_BREAK } from '../src/core.ts';
import { World } from '../src/world.ts';
import { touchStep } from './self-collision-scenes.ts';
import { loadCore } from './stability-support.ts';
import { prepareDrop, PAD } from '../src/landing.ts';
import { compactHopperText } from '../src/mech-scenes.ts';

const core = await loadCore();
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

interface Played {
  maxPairs: number;
  maxActive: number;
  hash: bigint;
  broken: number;
}

function play(s: Scenario, steps: number): Played {
  const world = new World(core);
  try {
    assert.equal(world.apply(s.flight.setup).rejected, 0);
    let [maxPairs, maxActive, broken] = [0, 0, 0];
    for (let step = 0; step < steps; step++) {
      const b = new CommandBatch();
      s.script?.(b, step);
      if (b.count > 0) assert.equal(world.apply(b).rejected, 0);
      world.step();
      const st = world.selfStats();
      maxPairs = Math.max(maxPairs, st.pairs);
      maxActive = Math.max(maxActive, st.active);
      broken += world.events().filter((e) => e.kind === EVENT_BREAK).length;
    }
    return { maxPairs, maxActive, hash: world.stateHash, broken };
  } finally {
    world.free();
  }
}

test('the leg scene cuts three steps before the foot touches down', () => {
  const f = prepareDrop(compactHopperText(HOPPER), PAD, SELF_LEG_SPEED);
  assert.equal(touchStep(core, f.setup, f.loaded.craft) - 3, SELF_LEG_CUT_STEP);
});

for (const [kind, text, steps] of [['selfleg', HOPPER, 450], ['selfwing', PLANE, 150]] as const) {
  test(`${kind}: self-collision on lists self pairs, off lists none, and the runs differ`, () => {
    const on = play(scenarioFor(kind, text, { selfOn: true }), steps);
    const off = play(scenarioFor(kind, text, { selfOn: false }), steps);
    assert.ok(on.maxActive > 0, `${kind}: the cut activates a part`);
    assert.ok(on.maxPairs > 0, `${kind}: self pairs listed (${on.maxPairs})`);
    assert.equal(off.maxPairs, 0);
    assert.notEqual(on.hash, off.hash);
    assert.equal(scenarioFor(kind, text, { selfOn: true }).self, true);
    assert.equal(scenarioFor(kind, text, { selfOn: false }).self, false);
  });
}
