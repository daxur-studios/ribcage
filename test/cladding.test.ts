/** Cladding: the wind's push on a closed block is the usual one, one hole lets it press from inside, and on the tower it goes in patches before the frame fails. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Cladding, pressureShare, type Around } from '../src/cladding.ts';
import { Core } from '../src/core.ts';
import { FACES, FINE, HEIGHT, ROUND, SIDE, STOREY, STOREYS, TowerCrash, floor, tower } from '../src/tower-crash.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const EACH = FINE * FINE;

/** The tower's own cladding on a frame that cannot move, and the total push on it. */
const still = (strength: number, wind: number, sea = -Infinity): { clad: Cladding; step(n: number): [number, number, number] } => {
  const hull = tower();
  const clad = new Cladding({ cells: FACES, fine: FINE, strength, rooms: FACES.map((_, c) => Math.min(STOREYS - 1, Math.floor(c / ROUND))) }, hull, new Float64Array(hull.mass.length));
  return { clad, step(n) {
    const total: [number, number, number] = [0, 0, 0];
    const around: Around = { wind: () => [0, 0, wind], sea: () => sea, push: (_, x, y, z) => { total[0] += x; total[1] += y; total[2] += z; } };
    for (let i = 0; i < n; i++) { total.fill(0); clad.press(hull.nodes, hull.nodes, 1 / 30, around); }
    return total;
  } };
};

test('a closed block is pushed downwind by 1.3 times the wind pressure on its face, and lifted by its roof', () => {
  const [x, y, z] = still(Infinity, 50).step(1), pressure = 0.5 * 1.225 * 50 * 50;
  assert.ok(Math.abs(z / (1.3 * pressure * SIDE * HEIGHT) - 1) < 1e-9, `${z} N`);
  assert.ok(Math.abs(x) < 1, `${x} N sideways`);
  assert.ok(Math.abs(y / (0.7 * pressure * SIDE * SIDE) - 1) < 1e-9, `${y} N up`);
  assert.deepEqual([pressureShare(1), pressureShare(-1), pressureShare(0)].map(v => +v.toFixed(9)), [0.8, -0.5, -0.7]);
});

test('once the windward glass goes, the wind inside blows out panels that would have held', () => {
  // 0.8 of the wind pressure on the windward face and 0.7 on the sides: neither breaks this glass alone, both together do.
  const block = still(2000, 50), storey = 10;
  block.step(300);
  assert.equal(block.clad.goneCount, 0);
  const hull = tower(), opened = hull.nodes.slice();
  // Draws one windward cell out of shape, which loses it its glass.
  const cell = FACES.findIndex((c, i) => i >= storey * ROUND && c.every(n => hull.nodes[n * 3 + 2]! < 1 - SIDE / 2));
  opened[FACES[cell]![2] * 3] = opened[FACES[cell]![2] * 3]! + 400;
  block.clad.shake(opened, []);
  const lost = block.clad.goneCount;
  assert.ok(lost >= EACH);
  block.step(300);
  assert.ok(block.clad.goneCount > lost + EACH, `${block.clad.goneCount - lost} more went`);
  const storeys = new Set([...block.clad.gone.keys()].filter(p => block.clad.gone[p]).map(p => Math.floor(p / EACH / ROUND)));
  assert.ok(storeys.size <= 3, 'floors keep the wind out of the other storeys');
});

test('a flood breaks the glass below it and none above', () => {
  const block = still(7000, 0, 60);
  block.step(60);
  assert.ok(block.clad.goneCount > 0);
  for (const [p, gone] of block.clad.gone.entries()) if (gone) assert.ok(Math.floor(p / EACH) < ROUND && 3 + (p % FINE) * STOREY / FINE < 60, `panel ${p}`);
});

const storm = (glass: number | undefined, wind: number, seconds: number): { hash: bigint; broken: number; gone: number; load: number; before: number } => {
  const c = new TowerCrash(core, glass === undefined ? {} : { glass });
  try {
    c.wind(0, wind, 0.3);
    /** `before` is the share of the glass gone when the first beam broke. */
    let load = 0, before = 0;
    for (let i = 0; i < seconds / c.dt; i++) {
      c.step(); heartbeat(c.tick * c.dt);
      if (i % 10 === 0) load = Math.max(load, c.load);
      if (!c.brokenCount) before = c.clad!.goneCount / c.clad!.gone.length;
    }
    return { hash: c.world.stateHash, broken: c.brokenCount, gone: c.clad!.goneCount / c.clad!.gone.length, load, before };
  } finally { c.dispose(); }
};

test('a hurricane leaves the glass and the frame whole', () => {
  const { gone, broken, load } = storm(undefined, 80, 30);
  assert.deepEqual([gone, broken], [0, 0]);
  assert.ok(load < 1, `load ${load}`);
});

test('at twice that the glass goes in patches and the frame is what fails, the same way twice', () => {
  const once = storm(undefined, 160, 42);
  assert.ok(once.before > 0.02 && once.before < 0.2, `${once.before} of the glass gone before a beam broke`);
  assert.ok(once.broken > 0);
  assert.deepEqual(storm(undefined, 160, 42), once);
});

test('a tower with glass weak enough to go first stands where one that keeps it all breaks', () => {
  const sheds = storm(7000, 160, 35), holds = storm(Infinity, 160, 35);
  assert.ok(sheds.gone > 0.9 && sheds.broken === 0, `${sheds.gone} gone, ${sheds.broken} beams broken`);
  assert.ok(holds.broken > 0 && holds.load > 2 * sheds.load, `${holds.broken} beams broken, load ${holds.load} against ${sheds.load}`);
});

test('without weather the panels only follow the frame, and change nothing about it', () => {
  assert.equal(floor(STOREYS).length, FACES.length - STOREYS * ROUND);
  const fall = (glass: number): [bigint, number] => {
    const c = new TowerCrash(core, { glass });
    try { c.cut(c.supports('side')); for (let i = 0; i < 20 / c.dt; i++) c.step(); return [c.world.stateHash, c.clad!.goneCount]; } finally { c.dispose(); }
  };
  const weak = fall(1), strong = fall(Infinity);
  assert.deepEqual(weak, strong);
  assert.ok(weak[1] > 0);
});
