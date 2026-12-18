// Plan 034. Check the game-facing commands through the real Wasm step.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_UNPARK, NODE_PARKED, WAKE_WIND } from '../src/core.ts';
import { prepareFlight } from '../src/flight.ts';
import { placeCraft } from '../src/landing.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { decodeRecording, encodeRecording, Recorder, replayRecording } from '../src/recording.ts';
import { Merger } from '../src/scale-merge.ts';
import { SimHost, stepWithLanes } from '../src/sim-host.ts';
import { World } from '../src/world.ts';
import { heartbeat } from './progress.ts';

const wasm = readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url));
const core = await Core.load(wasm);

test('two ordinary hoppers share the weather, with only one inside the column', () => {
  const hopper = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
  const fleet = new Merger();
  for (const x of [0, 100]) {
    const { loaded } = prepareFlight(placeCraft(hopper, { x, y: 50, z: 0, yaw: 0 }));
    const parts = new CommandBatch();
    compileCraft(parts, loaded.craft, { segments: true, aero: 'world' });
    fleet.add(parts.bytes);
  }
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setAir(1.2, 0, [0, 0, 1], 340);
    b.setWeather({ east: 5, north: 2 });
    b.setThermal({ base: [0, 0, 0], radius: 60, rise: 7 });
    fleet.add(b.bytes);
    const setup = CommandBatch.fromBytes(fleet.bytes());
    const recorder = new Recorder(w, 1);
    assert.equal(recorder.setup(setup).rejected, 0);
    const hash = w.stateHash;
    assert.deepEqual(w.windAt(0, 50, 0), [5, 7, -1]);
    assert.deepEqual(w.windAt(100, 50, 0), [5, 0, -1]);
    assert.equal(w.stateHash, hash);
    recorder.step();
    const { flow, force } = w.aero();
    assert.ok(flow.length > 0 && force.some(f => Math.abs(f) > 1));
    for (let k = 0; k < flow.length; k += 3) {
      assert.equal(flow[k], 5);
      assert.equal(flow[k + 2], -1);
      assert.ok(k < flow.length / 2 ? flow[k + 1]! > 6 : flow[k + 1] === 0);
    }
    const gust = new CommandBatch();
    gust.setWeather({ east: 4, north: 0, gust: 0.5, seed: 13, shear: 0.5 });
    recorder.step(gust);
    for (let i = 0; i < 15; i++) recorder.step();
    const clear = new CommandBatch();
    clear.setThermal(null);
    clear.setWeather(null);
    recorder.step(clear);
    assert.deepEqual(w.windAt(0, 50, 0), [0, 0, 1]);
    const tape = decodeRecording(encodeRecording(recorder.finish()));
    assert.ok(replayRecording(() => new World(core), tape).ok);
  } finally { w.free(); }
});

test('a narrow updraft wakes one entire parked hopper and leaves the other alone', () => {
  const hopper = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');
  const fleet = new Merger();
  for (const x of [0, 100]) {
    const { loaded } = prepareFlight(placeCraft(hopper, { x, y: 0, z: 0, yaw: 0 }));
    const craft = loaded.craft;
    const low = Math.min(...craft.nodes.map(n => n.y - n.radius));
    const b = new CommandBatch();
    compileCraft(b, { ...craft, nodes: craft.nodes.map(n => ({ ...n, y: n.y - low })) },
      { segments: true, rigid: true, aero: 'world' });
    fleet.add(b.bytes);
  }
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setTerrain(2, 2, -20, -20, 150, 0.8);
    b.setSleeping('park');
    fleet.add(b.bytes);
    assert.equal(w.apply(CommandBatch.fromBytes(fleet.bytes())).rejected, 0);
    const flags = () => w.snapshot().nodeFlags;
    const parked = (f: number) => (f & NODE_PARKED) !== 0;
    for (let i = 0; i < 600 && !flags().every(parked); i++) {
      w.step();
      heartbeat(i / 60);
    }
    assert.ok(flags().every(parked), 'both vehicles at rest');
    b.clear();
    b.setWeather({ east: 0.1, north: 0, gust: 0.5 });
    assert.equal(w.apply(b).rejected, 0);
    w.step();
    assert.ok(flags().every(parked));
    b.clear();
    b.setThermal({ base: [0, 0, 0], radius: 40, rise: 20 });
    assert.equal(w.apply(b).rejected, 0);
    w.step();
    const wake = w.events().filter(e => e.kind === EVENT_UNPARK);
    assert.equal(wake.length, 1);
    assert.equal(wake[0]!.value, WAKE_WIND);
    assert.ok(flags().every((f, i) => parked(f) === (i >= w.nodeCount / 2)));
  } finally { w.free(); }
});

test('same weather on the ordinary step, split step and mid-gust save as core/tests/weather.rs', async () => {
  const b = new CommandBatch();
  for (let i = 0; i < 16; i++) {
    b.addNode(i * 8, 50, 0, 1, 1);
    b.addNode(i * 8, 49, 0, 0, 0);
    b.addAeroElement(1, [1, 1, 0, 1, 0]);
    b.addAeroNode(i, 2 * i, 1);
    b.setAeroFrame(i, [2 * i + 1, 2 * i]);
  }
  b.setWeather({ east: 4, north: -3, shear: 0.5, gust: 0.3, seed: 173 });
  b.setThermal({ base: [8, 0, 0], radius: 60, rise: 7 });
  const a = new World(core), split = new World(core), lane = new World(await Core.load(wasm));
  let tasks = 0;
  try {
    for (const w of [a, split]) assert.equal(w.apply(b).rejected, 0);
    for (let i = 0; i < 60; i++) {
      if (i === 23) split.load(a.save());
      const probe = a.windAt(8, 50, 0);
      assert.deepEqual(split.windAt(8, 50, 0), probe);
      a.step();
      await stepWithLanes(split, [{
        async solve(packets) {
          tasks += packets.length;
          return packets.map(p => lane.core.taskRun(lane.host, p)!);
        },
        close() {},
      }]);
      if (i === 0) assert.deepEqual(Array.from(a.aero().flow.slice(3, 6)), probe);
      assert.equal(split.stateHash, a.stateHash);
    }
    assert.ok(tasks > 0);
    assert.equal(a.stateHash, 0xaf8df6ca320c74a6n);
  } finally { a.free(); split.free(); lane.free(); }
});

test('radial up and tangent wind survive a planet rebase, with no antipodal column', async () => {
  const host = new SimHost(core, []);
  const w = host.world;
  try {
    const b = new CommandBatch();
    const r = 6_371_000;
    b.setPlanet({ centre: [-r, 0, 0], radius: r, g0: 9.81 });
    b.setWeather({ east: 4, north: 0, gust: 0.3, seed: 42, shear: 0.5 });
    b.setThermal({ base: [0, 0, 0], radius: 60, rise: 7 });
    assert.equal(w.apply(b).rejected, 0);
    const here = w.windAt(50, 0, 0);
    assert.equal(here[0], 7);
    assert.ok(here[1] < 0);
    assert.equal(w.windAt(-2 * r - 50, 0, 0)[0], 0);
    const shift = new CommandBatch();
    shift.shiftGround([-1024, 2048, 0]);
    assert.equal(w.apply(shift).rejected, 0);
    assert.deepEqual(w.windAt(50 - 1024, 2048, 0), here);
    assert.deepEqual(await host.call('read', ['windAt', 50 - 1024, 2048, 0]), here);
  } finally { w.free(); }
});

test('invalid edits are atomic, and removing both layers recovers the untouched hash', () => {
  const w = new World(core);
  try {
    const initial = w.stateHash;
    const b = new CommandBatch();
    b.setWeather({ east: 3, north: 0, gust: 2 });
    b.setThermal({ base: [0, 0, 0], radius: 0, rise: 10 });
    b.setThermal({ base: [NaN, 0, 0], radius: 60, rise: 10 });
    assert.equal(w.apply(b).rejected, 3);
    assert.equal(w.stateHash, initial);
    b.clear();
    b.setWeather({ east: 3, north: 0 });
    b.setThermal({ base: [0, 0, 0], radius: 60, rise: 7 });
    assert.equal(w.apply(b).rejected, 0);
    assert.notEqual(w.stateHash, initial);
    b.clear();
    b.setWeather(null);
    b.setThermal(null);
    assert.equal(w.apply(b).rejected, 0);
    assert.equal(w.stateHash, initial);
  } finally { w.free(); }
});
