/** The liner on the shared crash module: it floats at its own draught, rights itself, rides a swell and lets the sea in where its plates break. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { DRAFT, SEA, ShipCrash, type Trial } from '../src/ship-crash.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const run = (c: ShipCrash, seconds: number, each = (): void => {}): void => { for (let i = 0; i < seconds / c.dt; i++) { c.step(); each(); heartbeat(c.tick * c.dt); } };

test('its compartments are closed and hold the volume of the hull', () => {
  const c = new ShipCrash(core);
  try {
    const { rooms, panels } = c.hull.floats, p = c.hull.nodes;
    for (let room = 0; room < rooms.length; room++) {
      const edges = new Map<string, number>();
      let volume = 0;
      for (const { a, b, c: d } of panels.filter(t => t.room === room)) {
        for (const [u, v] of [[a, b], [b, d], [d, a]]) edges.set(`${u} ${v}`, (edges.get(`${u} ${v}`) ?? 0) + 1);
        const [i, j, k] = [a * 3, b * 3, d * 3];
        volume += (p[i]! * (p[j + 1]! * p[k + 2]! - p[j + 2]! * p[k + 1]!) + p[i + 1]! * (p[j + 2]! * p[k]! - p[j]! * p[k + 2]!) + p[i + 2]! * (p[j]! * p[k + 1]! - p[j + 1]! * p[k]!)) / 6;
      }
      for (const [edge, count] of edges) assert.ok(count === 1 && edges.get(edge.split(' ').reverse().join(' ')) === 1, `room ${room}: edge ${edge} is open`);
      assert.ok(volume > 0 && Math.abs(volume - rooms[room]!) < 1e-6 * volume, `room ${room}: ${volume} m3 outward, ${rooms[room]} given`);
    }
  } finally { c.dispose(); }
});

test('in still water it sits level at its draught', () => {
  const c = new ShipCrash(core);
  try {
    run(c, 60);
    assert.equal(c.brokenCount, 0);
    for (const i of [0, 8, 16]) assert.ok(Math.abs(c.draft(i) - DRAFT) < 0.1, `frame ${i} draws ${c.draft(i)} m`);
    assert.ok(Math.abs(c.heel) < 0.5 && Math.abs(c.trim) < 0.05, `heel ${c.heel}, trim ${c.trim}`);
    assert.ok(c.load < 0.5, `load ${c.load}`);
  } finally { c.dispose(); }
});

test('pushed over it rolls back, about once every 24 s, and settles', () => {
  const c = new ShipCrash(core), ups: number[] = [];
  try {
    c.hull.frames.forEach(r => { c.push(0, 1.5, 0, r.slice(0, 3)); c.push(0, -1.5, 0, r.slice(3)); });
    let was = 0, first = 0, last = 0;
    run(c, 90, () => {
      if (was < 0 && c.heel >= 0) ups.push(c.tick * c.dt);
      was = c.heel;
      if (c.tick * c.dt < 24) first = Math.max(first, Math.abs(was));
      if (c.tick * c.dt > 66) last = Math.max(last, Math.abs(was));
    });
    const period = (ups.at(-1)! - ups[0]!) / (ups.length - 1);
    assert.ok(period > 20 && period < 28, `rolls every ${period} s`);
    assert.ok(first > 10 && last < 0.7 * first, `${first} degrees, then ${last}`);
    assert.equal(c.brokenCount, 0);
  } finally { c.dispose(); }
});

test('it rides a 12 m head sea in one piece, the same way twice', () => {
  const ride = (): bigint => {
    const c = new ShipCrash(core);
    try {
      let trim = 0;
      c.flood(SEA, [{ x: 1, z: 0, length: 250, height: 12, steepness: 0.5 }], 20);
      run(c, 60, () => { trim = Math.max(trim, Math.abs(c.trim)); });
      assert.equal(c.brokenCount, 0);
      assert.ok(trim > 2 && trim < 8, `pitches ${trim} degrees`);
      return c.world.stateHash;
    } finally { c.dispose(); }
  };
  assert.equal(ride(), ride());
});

test('a torn side floods its own compartments, and the ship settles towards them', () => {
  const c = new ShipCrash(core);
  try {
    const { frames, beams } = c.hull;
    const open = beams.flatMap((s, k) => [1, 2].some(i => (s.a === frames[i]![3] && s.b === frames[i + 1]![4]) || (s.a === frames[i]![4] && s.b === frames[i + 1]![3]) || (s.a === frames[i]![4] && s.b === frames[i + 1]![4])) ? [k] : []);
    assert.ok(open.length >= 2);
    c.cut(open);
    run(c, 60);
    assert.ok(c.flooded(1) > 0 && c.flooded(2) > 0, `${c.flooded(1)} ${c.flooded(2)}`);
    for (let room = 4; room < 16; room++) assert.equal(c.flooded(room), 0);
    assert.ok(c.trim > 0.3 && c.draft(0) > DRAFT + 1, `trim ${c.trim}, bow draws ${c.draft(0)} m`);
  } finally { c.dispose(); }
});

/** Runs a collision and says how the ship and the ice came out of it. */
const hit = (trial: Trial, seconds: number): { torn: number; ice: number; rooms: number; keel: number[]; stern: number; hash: bigint; ahead: number } => {
  const c = new ShipCrash(core, { trial });
  try {
    let ahead = 0, stern = Infinity;
    run(c, seconds, () => {
      if (c.steaming) ahead = c.ahead;
      stern = Math.min(stern, c.draft(16));
    });
    return { torn: c.torn, ice: c.brokenCount - c.torn, rooms: c.hull.floats.rooms.slice(0, 16).filter((_, r) => c.flooded(r) > 0.5).length, keel: [0, 8, 16].map(i => c.draft(i)), stern, hash: c.world.stateHash, ahead };
  } finally { c.dispose(); }
};

test('ice on the starboard bow opens a riveted hull, and it goes down by the bow with its stern in the air, the same way twice', () => {
  const one = hit('side', 45), two = hit('side', 45);
  assert.ok(one.ahead > 10 && one.ahead < 13, `steams at ${one.ahead} m/s`);
  assert.ok(one.torn > 20 && one.rooms >= 6, `${one.torn} beams torn, ${one.rooms} rooms flooded`);
  assert.ok(one.stern < 5, `the stern came up to ${one.stern} m`);
  assert.ok(one.keel.every(d => d > 40), `keel at ${one.keel} m`);
  assert.equal(one.hash, two.hash);
});

test('with plating as strong as the frame the same blow floods a few rooms and it stays afloat', () => {
  const { torn, rooms, keel } = hit('strong', 60);
  assert.ok(torn > 0 && rooms > 0 && rooms <= 4, `${torn} beams torn, ${rooms} rooms flooded`);
  assert.ok(keel.every(d => d < 20), `keel at ${keel} m`);
});

test('head-on it stops against the ice, and sinks', () => {
  const { torn, rooms, keel } = hit('ram', 45);
  assert.ok(torn > 20 && rooms >= 6, `${torn} beams torn, ${rooms} rooms flooded`);
  assert.ok(keel[0]! > 40, `keel at ${keel} m`);
});

test('an iceberg floats by itself, most of it under water, without rolling over', () => {
  const c = new ShipCrash(core, { trial: 'side', speed: 0 }), { nodes, mass } = c.hull;
  try {
    run(c, 60);
    assert.equal(c.brokenCount, 0);
    let low = Infinity, high = -Infinity;
    for (let n = c.ice.joint; n < mass.length; n++) {
      assert.ok(Math.abs(c.pos[n * 3 + 1]! - nodes[n * 3 + 1]!) < 6, `joint ${n} went from ${nodes[n * 3 + 1]} to ${c.pos[n * 3 + 1]} m`);
      low = Math.min(low, c.pos[n * 3 + 1]!); high = Math.max(high, c.pos[n * 3 + 1]!);
    }
    assert.ok(high - SEA > 10 && SEA - low > 25, `from ${low - SEA} to ${high - SEA} m`);
  } finally { c.dispose(); }
});
