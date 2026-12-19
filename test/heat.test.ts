// Plan 035. Heat through the game-facing commands and the real Wasm step: an ordinary craft on a hot
// world weakens and breaks, the same craft cold does not, and recordings, saves and workers agree.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, NO_HEAT_MATERIAL } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_MELTED } from '../src/core.ts';
import { EVENT_KIND_MAX, EVENT_NAMES } from '../src/events.ts';
import { prepareFlight } from '../src/flight.ts';
import { placeCraft } from '../src/landing.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { compileHeat, HEAT_ROW, heatMaterials } from '../src/parts/heat.ts';
import { MATERIALS } from '../src/parts/material.ts';
import { decodeRecording, encodeRecording, Recorder, replayRecording } from '../src/recording.ts';
import { Merger } from '../src/scale-merge.ts';
import { SimHost } from '../src/sim-host.ts';
import { World } from '../src/world.ts';
import { heartbeat } from './progress.ts';

const wasm = readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url));
const core = await Core.load(wasm);
const hopper = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');

/** Two hoppers stood on rock, 40 m apart. Both can heat; the caller decides which does. */
function pair(hot: (first: number, count: number, b: CommandBatch, capacity: (i: number) => number) => void): CommandBatch {
  const fleet = new Merger();
  for (const x of [0, 40]) {
    const { loaded } = prepareFlight(placeCraft(hopper, { x, y: 0, z: 0, yaw: 0 }));
    const low = Math.min(...loaded.craft.nodes.map((n) => n.y - n.radius));
    const craft = { ...loaded.craft, nodes: loaded.craft.nodes.map((n) => ({ ...n, y: n.y - low })) };
    const b = new CommandBatch();
    compileCraft(b, craft, { segments: true });
    if (x === 0) heatMaterials(b);
    compileHeat(b, craft);
    if (x === 0) hot(0, craft.nodes.length, b, (i) => craft.nodes[i]!.mass * 600);
    fleet.add(b.bytes);
  }
  const b = new CommandBatch();
  b.setTerrain(2, 2, -20, -20, 100, 0.8);
  b.setHeat({});
  fleet.raw(b.bytes);
  return CommandBatch.fromBytes(fleet.bytes());
}

test('a burning hopper weakens and breaks while its cold twin stands, and the recording replays', () => {
  const setup = pair((first, count, b, capacity) => {
    for (let i = first; i < first + count; i++) b.setHeatPower(i, capacity(i) * 25);
  });
  const w = new World(core);
  try {
    const recorder = new Recorder(w, 60);
    assert.equal(recorder.setup(setup).rejected, 0);
    const half = w.nodeCount / 2;
    const beams = w.snapshot().beams.flags.length;
    let broke = 0, melted = 0;
    for (let i = 0; i < 60 * 60 && broke === 0; i++) {
      recorder.step();
      heartbeat(i / 60);
      for (const e of w.events()) {
        if (e.kind === EVENT_BREAK) { broke++; assert.ok(e.index < beams / 2, 'only the hot one breaks'); }
        if (e.kind === EVENT_MELTED) melted++;
      }
    }
    assert.ok(broke > 0);
    const t = w.temperatures(), s = w.beamStrengths();
    assert.equal(t.length, w.nodeCount);
    assert.ok(Math.max(...t.slice(0, half)) > 500);
    assert.ok(t.slice(half).every((k) => k === 288));
    assert.ok(s.slice(0, beams / 2).some((v) => v < 0.9));
    assert.ok(s.slice(beams / 2).every((v) => v === 1));
    assert.ok(w.hotCount > 0 && w.hotCount <= half);
    const tape = decodeRecording(encodeRecording(recorder.finish()));
    assert.ok(replayRecording(() => new World(core), tape).ok);
  } finally { w.free(); }
});

test('a save taken mid-burn carries on to the same hash, and a worker reads the same numbers', async () => {
  const setup = pair((first, _count, b, capacity) => {
    b.setHeatPower(first, capacity(first) * 40);
    b.setTemperature(first + 1, 900);
  });
  const a = new World(core), host = new SimHost(core, []);
  const c = host.world;
  try {
    assert.equal(a.apply(setup).rejected, 0);
    for (let i = 0; i < 200; i++) a.step();
    c.load(a.save());
    for (let i = 0; i < 100; i++) { a.step(); c.step(); }
    assert.equal(c.stateHash, a.stateHash);
    assert.deepEqual(await host.call('read', ['temperatures']), a.temperatures());
    assert.deepEqual(await host.call('read', ['beamStrengths']), a.beamStrengths());
  } finally { a.free(); c.free(); }
});

test('a bar past its melting point reports it once, breaks, and pausing holds the heat', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.addNode(0, 0, 0, 0, 0.1);
    b.addNode(1, 0, 0, 0, 0.1);
    b.addBeam(0, 1, { rest: 1, compliance: 1e-6, damping: 100, yieldStrain: 0.01, breakStrain: 0.1 });
    heatMaterials(b);
    for (const i of [0, 1]) b.setNodeHeat(i, 1000, 0);
    b.setBeamHeat(0, HEAT_ROW.aluminium, 1e-4);
    b.setHeat({});
    for (const i of [0, 1]) b.setTemperature(i, 900);
    assert.equal(w.apply(b).rejected, 0);
    const kinds: number[] = [];
    for (let i = 0; i < 60; i++) { w.step(); kinds.push(...w.events().map((e) => e.kind)); }
    assert.deepEqual(kinds, [EVENT_MELTED, EVENT_BREAK]);
    assert.equal(w.beamStrengths()[0], 0);
    b.clear();
    b.setHeat(null);
    b.setTemperature(0, 400);
    assert.equal(w.apply(b).rejected, 0);
    const before = w.temperatures();
    for (let i = 0; i < 120; i++) w.step();
    assert.deepEqual(w.temperatures(), before);
    b.clear();
    b.setHeatPower(0, NaN);
    b.setTemperature(0, -1);
    b.setBeamHeat(0, 7, 1e-4);
    assert.equal(w.apply(b).rejected, 3);
    b.clear();
    b.setBeamHeat(0, NO_HEAT_MATERIAL, 0);
    assert.equal(w.apply(b).rejected, 0);
  } finally { w.free(); }
});

test('the event layer names melting, and every part material has a usable table', () => {
  assert.equal(EVENT_KIND_MAX, EVENT_MELTED);
  assert.equal(EVENT_NAMES[EVENT_MELTED], 'melted');
  for (const m of Object.values(MATERIALS)) {
    const s = m.heatStrength;
    assert.equal(s[s.length - 1]![1], 0);
    for (let i = 1; i < s.length; i++) assert.ok(s[i]![0] > s[i - 1]![0] && s[i]![1] <= s[i - 1]![1]);
  }
});
