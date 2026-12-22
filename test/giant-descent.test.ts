import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { decks, descent, storms } from '../src/giant-descent.ts';
import { giantWind } from '../src/giant-wind.ts';

test('the probe sinks past one bar and all three decks advect with their own sampled wind', async () => {
  const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
  const path = descent(core);
  assert.deepEqual(descent(core), path);
  const start = path[0], end = path.at(-1)!;
  assert.ok(start.km[1] > decks[0] && end.km[1] < decks[2]);
  assert.ok(start.bar < 1 && end.bar > 3);
  assert.ok(Math.hypot(end.km[0], end.km[2]) > 5);
  for (let i = 1; i < path.length; i++) {
    assert.ok(path[i].bar > path[i - 1].bar);
    assert.ok(path[i].km[1] < path[i - 1].km[1]);
  }
  const field = giantWind(0, storms);
  decks.forEach((h, i) => {
    const v = field({ x: 0, y: 0, z: 1 }, Math.max(0, h * 1000), h * 1000);
    assert.deepEqual(path[1].cloudKm[i], [v.x / 6000, -v.y / 6000]);
  });
  assert.ok(Math.abs(end.cloudKm[0][1] - end.cloudKm[2][1]) > 2);
});
