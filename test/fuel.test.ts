// Plan 021, phase 21.1: fuel through the WebAssembly build. core/tests/fuel.rs proves the flow,
// the flameout step, energy and the in-place body refresh natively; this checks the TypeScript
// commands reach the core: a fed rocket burns its tank to empty, flames out at the stated step,
// and its levels read back through `World.tankFuel`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_FLAMEOUT } from '../src/core.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

test('a fed rocket burns to empty and flames out at step 601', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    const spec = { rest: 2, compliance: 1e-7, damping: 5, yieldStrain: 0.2, breakStrain: 0.5 };
    b.addNode(0, 100, 0, 1 / 20, 0.1);
    b.addNode(2, 100, 0, 1 / 95, 0.1);
    b.addBeam(0, 1, spec);
    b.addThruster(0, 1, 3000);
    b.addTank(75, 75);
    b.addTankNodes(0, [[1, 1]]);
    b.addFeed(0, 7.5, [0]);
    b.setThrottle(0, 1);
    const r = w.apply(b);
    assert.ok(!r.results.includes(0xffff_ffff), `a record was rejected: ${r.results}`);
    let flameout = -1n;
    for (let s = 0; s < 650 && flameout < 0n; s++) {
      w.step();
      const e = w.events().find((x) => x.kind === EVENT_FLAMEOUT);
      if (e) flameout = e.step;
      if (s === 299) assert.equal(w.tankFuel()[0], 37.5);
    }
    assert.equal(flameout, 601n);
    assert.deepEqual([...w.tankFuel()], [0]);
  } finally {
    w.free();
  }
});
