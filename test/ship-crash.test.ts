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
    assert.ok(c.load < 0.7, `load ${c.load}`);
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

/** How the ship and the ice are now. `breaks`: beams broken in each room's length. */
const state = (c: ShipCrash): { torn: number; ice: number; rooms: number; keel: number[]; breaks: number[] } => {
  const { frames, cabins, beams, floats } = c.hull, breaks = Array<number>(16).fill(0);
  const frame = (n: number): number => frames.findIndex((r, i) => r.includes(n) || cabins[i]?.includes(n));
  for (let k = 0; k < c.ice.beam; k++) if (c.broken[k]) breaks[Math.min(15, frame(beams[k]!.a), frame(beams[k]!.b))]!++;
  return { torn: c.torn, ice: c.brokenCount - c.torn, rooms: floats.rooms.slice(0, 16).filter((_, r) => c.flooded(r) > 0.5).length, keel: [0, 8, 16].map(i => c.draft(i)), breaks };
};
const hit = (trial: Trial, seconds: number): ReturnType<typeof state> & { hash: bigint } => {
  const c = new ShipCrash(core, { trial });
  try { run(c, seconds); return { ...state(c), hash: c.world.stateHash }; } finally { c.dispose(); }
};

test('ice along the bow opens a few rooms, water spills aft over the bulkheads, and the ship breaks in the middle as it goes down', () => {
  const c = new ShipCrash(core, { trial: 'side' });
  try {
    let ahead = 0;
    run(c, 30, () => { if (c.steaming) ahead = c.ahead; });
    const scraped = state(c);
    assert.ok(ahead > 10 && ahead < 13, `steams at ${ahead} m/s`);
    assert.ok(scraped.torn >= 4 && scraped.torn <= 20 && scraped.breaks.slice(4).every(n => n === 0), `torn by room: ${scraped.breaks}`);
    for (let room = 4; room < 16; room++) assert.equal(c.flooded(room), 0, `room ${room} has no hole`);
    run(c, 85);
    const low = state(c);
    assert.equal(low.torn, scraped.torn, 'nothing more breaks while it fills');
    assert.ok(c.flooded(4) > 0.5 && c.flooded(5) > 0 && c.flooded(10) < 0.01, `spilled: ${c.flooded(4)}, ${c.flooded(5)}, ${c.flooded(10)}`);
    assert.ok(c.trim > 5 && low.keel[2]! < 2, `trim ${c.trim}, keel at ${low.keel} m`);
    run(c, 40);
    const parted = state(c), middle = parted.breaks.slice(8, 11).reduce((s, n) => s + n, 0);
    assert.ok(middle >= 15 && middle >= 0.9 * (parted.torn - low.torn), `broken by room: ${parted.breaks}`);
    // The stern falls back towards level while the bow hangs under it.
    assert.ok(parted.keel[0]! > 100 && parted.keel[2]! > 2 && parted.keel[2]! < 20, `keel at ${parted.keel} m`);
  } finally { c.dispose(); }
});

test('the same collision twice is the same to the bit', () => {
  assert.equal(hit('side', 25).hash, hit('side', 25).hash);
});

test('a hull equally strong all over takes the same blow and stays dry', () => {
  const { torn, rooms, keel } = hit('strong', 45);
  assert.equal(torn, 0);
  assert.equal(rooms, 0);
  assert.ok(keel.every(d => Math.abs(d - DRAFT) < 2), `keel at ${keel} m`);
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
