import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BEAM_BROKEN, Core } from '../src/core.ts';
import { DEPTH, HEIGHT, RADIUS, frame, launch, masonry, type Shot } from '../src/masonry.ts';

const core = await Core.load(new Uint8Array(readFileSync(
  new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

function run(shot: Shot | 'rest') {
  const wall = masonry(core);
  const { world, stones, joints, rock } = wall;
  try {
    const start = frame(wall);
    assert.equal(start.broken, 0);
    assert.equal(start.detached, 0);
    if (shot !== 'rest') launch(wall, shot);
    let nearest = Infinity;
    for (let i = 0; i < 180; i++) {
      world.step();
      nearest = Math.min(nearest, world.positions()[rock * 3 + 2]);
    }
    const end = frame(wall);
    const p = end.positions;
    assert.ok(p.every(Number.isFinite));
    const broken = world.snapshot().beams.flags.filter(f => f & BEAM_BROKEN).length;
    assert.equal(broken, joints[0].length * end.broken, 'only whole mortar joints broke');
    const fallen = stones.filter(s => {
      let y = 0;
      for (let c = 0; c < 8; c++) y += p[(s.node + c) * 3 + 1] / 8;
      return s.y - y > HEIGHT;
    });
    return { ...end, nearest, z: p[rock * 3 + 2], fallen };
  } finally {
    world.free();
  }
}

test('masonry stands under gravity', () => {
  const rest = run('rest');
  assert.equal(rest.broken, 0);
  assert.equal(rest.fallen.length, 0);
});

test('a light impact rebounds without breaking the mortar', () => {
  const hit = run('light');
  assert.ok(hit.nearest > 0 && hit.nearest < 1 && hit.z > hit.nearest + 0.2);
  assert.equal(hit.broken, 0);
});

test('a medium impact dislodges the middle stone and passes through', () => {
  const hit = run('medium');
  assert.ok(hit.z < -DEPTH / 2 - RADIUS);
  assert.equal(hit.detached, 1);
  assert.equal(hit.fallen.length, 1);
  assert.equal(hit.fallen[0].x, 0);
  assert.equal(hit.fallen[0].y, HEIGHT * 2.5);
});

test('a heavy impact opens a breach through several courses', () => {
  const hit = run('heavy');
  assert.ok(hit.z < -DEPTH / 2 - RADIUS);
  assert.ok(hit.detached >= 6);
  assert.ok(new Set(hit.fallen.map(s => s.y)).size >= 3);
});
