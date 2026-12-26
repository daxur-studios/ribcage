import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core } from '../src/core.ts';
import { CommandBatch } from '../src/commands.ts';
import { World } from '../src/world.ts';
import { WAVE_IMPACT, WAVE_QUAKE } from '../src/ground-wave.ts';
import { ImpactScene } from '../src/impact-scene.ts';

const core = await Core.load(
  readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)),
);

function addCrate(batch: CommandBatch, base: number, seg: number, cx: number, cz: number, lift = 0) {
  const r = 0.2;
  const y0 = r + lift;
  const y1 = y0 + 1.2;
  const half = 1.0;
  const invM = 1 / 25;
  const corners: [number, number, number][] = [
    [cx - half, y0, cz - half],
    [cx + half, y0, cz - half],
    [cx + half, y0, cz + half],
    [cx - half, y0, cz + half],
    [cx - half, y1, cz - half],
    [cx + half, y1, cz - half],
    [cx + half, y1, cz + half],
    [cx - half, y1, cz + half],
  ];
  for (const [x, y, z] of corners) batch.addNode(x, y, z, invM, r);
  const edges: [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
    [0, 5], [1, 6], [2, 7], [3, 4],
    [0, 2], [4, 6],
  ];
  for (const [a, b] of edges) {
    const pa = corners[a], pb = corners[b];
    const rest = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
    batch.addBeam(base + a, base + b, { rest, compliance: 1e-7, damping: 50, yieldStrain: 0.05, breakStrain: 0.2 });
  }
  batch.addSegment(0xffffffff, 0, 0, 0);
  for (let k = 0; k < 8; k++) batch.setNodeSegment(base + k, seg);
  batch.makeRigid(seg);
}

function runParkedWave(kind: 1 | 2, peakSpeed: number, radius: number, duration: number, steps: number) {
  const world = new World(core);
  try {
    const setup = new CommandBatch();
    setup.setTerrain(32, 32, -100, -100, 20, 0.85);
    setup.setSleeping('park');
    addCrate(setup, 0, 0, 12, 0, 0);
    addCrate(setup, 8, 1, 260, 0, 0);
    assert.equal(world.apply(setup).rejected, 0);
    for (let t = 0; t < 180; t++) world.step();

    const posBefore = Float64Array.from(world.positions());
    const nearX0 = posBefore[0];
    const farX0 = posBefore[8 * 3];

    const wave = new CommandBatch();
    wave.addGroundWave(kind, 0, 0, 0, peakSpeed, radius, duration, kind === WAVE_QUAKE ? 42 : 1);
    assert.equal(world.apply(wave).rejected, 0);

    let maxNearDisp = 0;
    for (let t = 0; t < steps; t++) {
      world.step();
      const pos = world.positions();
      const d = Math.hypot(pos[0] - nearX0, pos[1] - posBefore[1], pos[2] - posBefore[2]);
      if (d > maxNearDisp) maxNearDisp = d;
      assert.equal(pos[8 * 3], farX0, 'far parked craft must not move');
    }
    return { hash: world.stateHash, maxNearDisp };
  } finally {
    world.free();
  }
}

test('Wasm GroundWave: meteor shock and earthquake both shake near parked craft, spare far craft, and replay identically', () => {
  const m1 = runParkedWave(WAVE_IMPACT, 4.5, 90, 0.12, 45);
  const m2 = runParkedWave(WAVE_IMPACT, 4.5, 90, 0.12, 45);
  assert.ok(m1.maxNearDisp > 0.01, `meteor should move near craft, got ${m1.maxNearDisp}`);
  assert.equal(m1.hash, m2.hash, 'meteor ground wave must replay to the exact same hash');

  const q1 = runParkedWave(WAVE_QUAKE, 3.2, 120, 1.5, 90);
  const q2 = runParkedWave(WAVE_QUAKE, 3.2, 120, 1.5, 90);
  assert.ok(q1.maxNearDisp > 0.02, `quake should shake near craft, got ${q1.maxNearDisp}`);
  assert.equal(q1.hash, q2.hash, 'quake ground wave must replay to the exact same hash');
});

test('FractureCity: earthquake and meteor ground waves shear masonry foundations and respect global boulder cap', () => {
  const quake = new ImpactScene(core, { source: 'quake', scale: 'medium', district: 'villas', detail: 'coarse' });
  try {
    for (let t = 0; t < 120; t++) quake.step();
    assert.ok(quake.groundWaveHits > 0, 'quake should deliver foundation shear hits to FractureCity');
    assert.ok(quake.city.damaged.size > 0, 'quake should damage nearby masonry buildings');
  } finally {
    quake.dispose();
  }

  const cap = 16;
  const shower = new ImpactScene(core, {
    source: 'meteor',
    scale: 'medium',
    district: 'villas',
    detail: 'coarse',
    groundWaves: true,
    maxBoulders: cap,
  });
  try {
    // Drop two extra meteors for a mini-shower and check global boulder cap holds every tick.
    shower.spawnMeteor([10, 0, 0], { size: 1.4, angleDeg: 55 });
    shower.spawnMeteor([-10, 0, 10], { size: 1.4, angleDeg: 40 });
    let maxBouldersSeen = 0;
    for (let t = 0; t < 110; t++) {
      shower.step();
      const boulders = shower.stones.filter(s => !s.meteor).length;
      if (boulders > maxBouldersSeen) maxBouldersSeen = boulders;
      assert.ok(boulders <= cap, `physical boulders (${boulders}) exceeded global cap (${cap})`);
    }
    assert.ok(maxBouldersSeen > 0, 'shower should spawn some physical boulders');
    assert.ok(shower.groundWaveHits > 0, 'meteor ground wave should hit FractureCity foundations');
  } finally {
    shower.dispose();
  }

  const airburst = new ImpactScene(core, {
    source: 'airburst',
    scale: 'medium',
    district: 'skyline',
    detail: 'coarse',
    groundWaves: true,
    maxBoulders: 32,
  });
  try {
    for (let t = 0; t < 95; t++) airburst.step();
    assert.equal(airburst.explosions, 1, 'airburst should detonate once at altitude');
    assert.equal(airburst.groundWaveHits, 0, 'high airburst should not emit a ground-contact wave');
    assert.equal(airburst.ejectaHits, 0, 'high airburst should not scatter ground rock ejecta');
    assert.ok(airburst.city.damaged.size > 0, 'airburst shockwave should still damage skyline towers');
  } finally {
    airburst.dispose();
  }
});
