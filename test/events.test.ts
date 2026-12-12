/**
 * Plan 024, phase 24.2: the TypeScript event layer (`src/events.ts`). A fake core with hand-made
 * records checks every kind's vessels, node, size, speed and place, the filters, removal and the
 * ring; real WebAssembly scenes check the live views give the same rows as the copying reads (a
 * ground drop, a beam pulled apart, a float splashing in, two craft touching and parting).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, NO_SEGMENT } from '../src/commands.ts';
import {
  Core,
  EVENT_BREAK,
  EVENT_COMPARTMENT_BREACHED,
  EVENT_CONTACT_BEGAN,
  EVENT_CONTACT_ENDED,
  EVENT_FREEZE,
  EVENT_IMPACT,
  EVENT_JOINT_BROKEN,
  EVENT_PARK,
  EVENT_SLEEP,
  EVENT_SPLASH,
  EVENT_SPLIT,
  EVENT_UNPARK,
  EVENT_VESSEL_SEGMENT,
  EVENT_WAKE,
  EVENT_YIELD,
  IMPACT_GROUND,
  NO_VESSEL,
  WAKE_CONTACT,
} from '../src/core.ts';
import { ANY_EVENT, EVENT_KIND_MAX, EVENT_NAMES, EventStream, GameEvent, NO_NODE } from '../src/events.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

// ---- A fake core: the eight reads EventStream makes, over hand-made bytes. ----

type Rec = [kind: number, index: number, step: number, value: number];
interface FakeStep {
  events: Rec[];
  impacts?: { va: number; vb: number; na: number; nb: number; impulse: number; speed: number; at: [number, number, number] }[];
  splashes?: { vessel: number; node: number; speed: number; at: [number, number, number] }[];
}

class FakeCore {
  // One buffer under every view, as wasm memory is (a view on another buffer reads as detached).
  readonly mem = new ArrayBuffer(16384);
  pos = new Float64Array(this.mem, 12288, 12);
  ends = new Uint32Array(this.mem, 12384, 4);
  nodeVessel = new Uint32Array(this.mem, 12400, 4);
  segVessel = new Uint32Array(this.mem, 12416, 3);
  fills = { beams: 0, nodes: 0, segments: 0 };
  #ev = new DataView(this.mem, 0, 0);
  #imp = new DataView(this.mem, 4096, 0);
  #spl = new DataView(this.mem, 8192, 0);
  overflow = 0;

  constructor() {
    this.pos.set([0, 0, 0, 2, 0, 0, 0, 4, 0, 10, 10, 10]);
    this.ends.set([0, 1, 1, 3]);
    this.nodeVessel.set([0, 0, 0, 1]);
    this.segVessel.set([0, 1, 1]);
  }

  load(s: FakeStep): void {
    this.#ev = new DataView(this.mem, 0, s.events.length * 24);
    s.events.forEach(([k, i, st, v], n) => {
      this.#ev.setUint32(n * 24, k, true);
      this.#ev.setUint32(n * 24 + 4, i, true);
      this.#ev.setBigUint64(n * 24 + 8, BigInt(st), true);
      this.#ev.setFloat64(n * 24 + 16, v, true);
    });
    const imp = s.impacts ?? [];
    this.#imp = new DataView(this.mem, 4096, imp.length * 64);
    imp.forEach((r, n) => {
      const o = n * 64;
      this.#imp.setUint32(o, r.va, true);
      this.#imp.setUint32(o + 4, r.vb, true);
      this.#imp.setUint32(o + 8, r.na, true);
      this.#imp.setUint32(o + 12, r.nb, true);
      this.#imp.setFloat64(o + 24, r.impulse, true);
      this.#imp.setFloat64(o + 32, r.speed, true);
      r.at.forEach((c, k) => this.#imp.setFloat64(o + 40 + k * 8, c, true));
    });
    const spl = s.splashes ?? [];
    this.#spl = new DataView(this.mem, 8192, spl.length * 48);
    spl.forEach((r, n) => {
      const o = n * 48;
      this.#spl.setUint32(o, r.vessel, true);
      this.#spl.setUint32(o + 4, r.node, true);
      this.#spl.setUint32(o + 12, r.speed > 0 ? 1 : 0, true);
      this.#spl.setFloat64(o + 16, r.speed, true);
      r.at.forEach((c, k) => this.#spl.setFloat64(o + 24 + k * 8, c, true));
    });
  }
  eventsView(): DataView {
    return this.#ev;
  }
  impactsView(): DataView {
    return this.#imp;
  }
  splashesView(): DataView {
    return this.#spl;
  }
  blastsView(): DataView {
    return new DataView(this.mem, 0, 0);
  }
  eventOverflow(): number {
    return this.overflow;
  }
  positionsView(): Float64Array {
    return this.pos;
  }
  beamEndsView(): Uint32Array {
    this.fills.beams++;
    return this.ends;
  }
  nodeVesselView(): Uint32Array {
    this.fills.nodes++;
    return this.nodeVessel;
  }
  segmentVesselView(): Uint32Array {
    this.fills.segments++;
    return this.segVessel;
  }
}

function fakeStream(capacity?: number): { fake: FakeCore; stream: EventStream } {
  const fake = new FakeCore();
  return { fake, stream: new EventStream(fake as unknown as Core, 0, capacity) };
}

/** One step with one record of every kind, and what each should read as. */
const EVERY_KIND: FakeStep = {
  events: [
    [EVENT_YIELD, 0, 7, 1.5],
    [EVENT_BREAK, 1, 7, -2.5],
    [EVENT_FREEZE, 2, 7, 3],
    [EVENT_WAKE, 1, 7, WAKE_CONTACT],
    [EVENT_SLEEP, 2, 7, 0.4],
    [EVENT_SPLIT, 1, 7, 0],
    [EVENT_VESSEL_SEGMENT, 2, 7, 1],
    [EVENT_COMPARTMENT_BREACHED, 4, 7, 0.25],
    [EVENT_CONTACT_BEGAN, 0, 7, 1],
    [EVENT_JOINT_BROKEN, 3, 7, 900],
    [EVENT_PARK, 3, 7, 12],
    [EVENT_UNPARK, 0, 7, WAKE_CONTACT],
    [EVENT_IMPACT, 0, 7, 42],
    [EVENT_SPLASH, 0, 7, -3.5],
    [EVENT_CONTACT_ENDED, 0, 7, 1],
  ],
  impacts: [{ va: 1, vb: IMPACT_GROUND, na: 3, nb: NO_NODE, impulse: 42, speed: 6, at: [1, 2, 3] }],
  splashes: [{ vessel: 1, node: 3, speed: -3.5, at: [4, 0, 5] }],
};

type Want = Partial<Pick<GameEvent, 'size' | 'vesselA' | 'vesselB' | 'node' | 'speed' | 'x' | 'y' | 'z'>>;
const N = NaN;
const WANT: Record<number, Want> = {
  [EVENT_YIELD]: { size: 1.5, vesselA: 0, vesselB: NO_VESSEL, node: 0, speed: N, x: 1, y: 0, z: 0 },
  [EVENT_BREAK]: { size: 2.5, vesselA: 0, vesselB: 1, node: 1, x: 6, y: 5, z: 5 },
  [EVENT_FREEZE]: { size: 0, vesselA: 0, vesselB: NO_VESSEL, node: 2, x: 0, y: 4, z: 0 },
  [EVENT_WAKE]: { size: 0, vesselA: 1, vesselB: NO_VESSEL, node: NO_NODE, x: N },
  [EVENT_SLEEP]: { size: 0, vesselA: 1, x: N },
  [EVENT_SPLIT]: { size: 0, vesselA: 1, vesselB: 0, x: N },
  [EVENT_VESSEL_SEGMENT]: { vesselA: 1, vesselB: NO_VESSEL, x: N },
  [EVENT_COMPARTMENT_BREACHED]: { size: 0.25, vesselA: NO_VESSEL, x: N },
  [EVENT_CONTACT_BEGAN]: { size: 0, vesselA: 0, vesselB: 1, x: N },
  [EVENT_JOINT_BROKEN]: { size: 900, vesselA: NO_VESSEL, x: N },
  [EVENT_PARK]: { size: 0, vesselA: 1, node: 3, x: 10, y: 10, z: 10 },
  [EVENT_UNPARK]: { vesselA: 0, node: 0, x: 0, y: 0, z: 0 },
  [EVENT_IMPACT]: { size: 42, vesselA: 1, vesselB: IMPACT_GROUND, node: 3, speed: 6, x: 1, y: 2, z: 3 },
  [EVENT_SPLASH]: { size: 3.5, vesselA: 1, vesselB: NO_VESSEL, node: 3, speed: -3.5, x: 4, y: 0, z: 5 },
  [EVENT_CONTACT_ENDED]: { vesselA: 0, vesselB: 1, x: N },
};

test('every kind reads with its vessels, node, size, speed and place', () => {
  const { fake, stream } = fakeStream();
  fake.load(EVERY_KIND);
  const seen: GameEvent[] = [];
  for (let k = 1; k <= EVENT_KIND_MAX; k++) stream.on(k, (e) => seen.push(e.copy()));
  assert.equal(stream.pull(), 15);
  assert.deepEqual(seen.map((e) => e.kind), EVERY_KIND.events.map((r) => r[0]), 'in the core order');
  for (const e of seen) {
    const rec = EVERY_KIND.events.find((r) => r[0] === e.kind)!;
    assert.equal(e.index, rec[1], EVENT_NAMES[e.kind]);
    assert.equal(e.step, 7);
    assert.equal(e.value, rec[3]);
    for (const [field, want] of Object.entries(WANT[e.kind])) {
      assert.deepEqual(e[field as keyof Want], want, `${EVENT_NAMES[e.kind]}.${field}`);
    }
  }
  assert.equal(EVENT_NAMES.length, EVENT_KIND_MAX + 1);
  assert.deepEqual(fake.fills, { beams: 1, nodes: 1, segments: 1 }, 'each side buffer filled once');
});

test('a step with no beam, node or segment events fills no side buffer', () => {
  const { fake, stream } = fakeStream();
  fake.load({ events: [[EVENT_CONTACT_BEGAN, 0, 1, 1], [EVENT_IMPACT, 0, 1, 5]], impacts: EVERY_KIND.impacts });
  assert.equal(stream.pull(), 2);
  fake.load({ events: [] });
  assert.equal(stream.pull(), 0);
  assert.deepEqual(fake.fills, { beams: 0, nodes: 0, segments: 0 });
});

test('filters by vessel and size, ANY_EVENT, and removal during a call', () => {
  const { fake, stream } = fakeStream();
  fake.load(EVERY_KIND);
  const v1: number[] = [];
  const big: number[] = [];
  const any: number[] = [];
  let once = 0;
  stream.on(ANY_EVENT, (e) => v1.push(e.kind), { vessel: 1 });
  stream.on(ANY_EVENT, (e) => big.push(e.kind), { minSize: 3 });
  stream.on(ANY_EVENT, (e) => any.push(e.kind));
  const off = stream.on(EVENT_YIELD, () => {
    once++;
    off();
  });
  stream.pull();
  stream.pull();
  // Vessel 1: break's far end, wake and sleep (segments 1, 2), split, segment list, both contacts, park, impact, splash.
  const ONE = [EVENT_BREAK, EVENT_WAKE, EVENT_SLEEP, EVENT_SPLIT, EVENT_VESSEL_SEGMENT, EVENT_CONTACT_BEGAN, EVENT_PARK, EVENT_IMPACT, EVENT_SPLASH, EVENT_CONTACT_ENDED];
  assert.deepEqual(v1, [...ONE, ...ONE]);
  assert.deepEqual(big, [EVENT_JOINT_BROKEN, EVENT_IMPACT, EVENT_SPLASH, EVENT_JOINT_BROKEN, EVENT_IMPACT, EVENT_SPLASH]);
  assert.equal(any.length, 30);
  assert.equal(once, 1, 'removed inside its own call, it never runs again');
  assert.throws(() => stream.on(99, () => {}));
});

test('the ring keeps the last events, listeners see a step longer than the ring, and the event object is reused', () => {
  const { fake, stream } = fakeStream(8);
  assert.equal(stream.capacity, 8);
  const objects = new Set<GameEvent>();
  const kinds: number[] = [];
  stream.on(ANY_EVENT, (e) => {
    objects.add(e);
    kinds.push(e.kind);
  });
  fake.overflow = 2;
  fake.load(EVERY_KIND);
  stream.pull();
  fake.load({ events: [[EVENT_CONTACT_BEGAN, 0, 8, 1], [EVENT_CONTACT_ENDED, 0, 8, 1]] });
  stream.pull();
  assert.equal(objects.size, 1, 'one event object for every call');
  assert.deepEqual(kinds, [...EVERY_KIND.events.map((r) => r[0]), EVENT_CONTACT_BEGAN, EVENT_CONTACT_ENDED], 'all 15 of a step longer than the ring of 8');
  assert.equal(stream.total, 17);
  assert.equal(stream.oldest, 9);
  assert.equal(stream.overflow, 4);
  const out = new GameEvent();
  assert.equal(stream.read(8, out), false, 'overwritten');
  assert.equal(stream.read(17, out), false, 'not yet');
  assert.ok(stream.read(9, out));
  assert.equal(out.kind, EVENT_JOINT_BROKEN, 'the tenth record of the first step');
  assert.ok(stream.read(16, out));
  assert.deepEqual([out.kind, out.step, out.vesselA, out.vesselB], [EVENT_CONTACT_ENDED, 8, 0, 1]);
});

// ---- Real scenes through WebAssembly. ----

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

test('a ground drop: impacts carry the table row and allocate no views per step', async () => {
  const world = new World(await loadCore());
  const b = new CommandBatch();
  b.setTerrain(2, 2, -100, -100, 200, 0.5);
  b.addNode(0, 1.5, 0, 0.5, 0.1);
  assert.equal(world.apply(b).rejected, 0);
  const stream = EventStream.of(world);
  const hits: GameEvent[] = [];
  stream.on(EVENT_IMPACT, (e) => hits.push(e.copy()));
  let rows = 0;
  for (let s = 0; s < 240; s++) {
    world.step();
    const table = world.core.impacts(world.host);
    stream.pull();
    for (let k = 0; k < table.length; k++) {
      const e = hits[rows + k]!;
      assert.deepEqual([e.index, e.size, e.vesselA, e.vesselB, e.node, e.speed, e.x, e.y, e.z], [k, table[k]!.impulse, table[k]!.vesselA, IMPACT_GROUND, 0, table[k]!.speed, table[k]!.x, table[k]!.y, table[k]!.z]);
      assert.equal(e.step, Number(world.stepCount));
    }
    rows += table.length;
  }
  assert.ok(rows >= 1 && rows === hits.length);
  // Steady scene: the same live view object step after step.
  const v1 = world.core.positionsView(world.host);
  world.step();
  assert.equal(world.core.positionsView(world.host), v1);
});

test('a beam pulled apart: yield then break at its midpoint, on the ends\' vessel', async () => {
  const world = new World(await loadCore());
  const b = new CommandBatch();
  b.addNode(0, 10, 0, 0, 0.05); // pinned
  b.addNode(0, 9, 0, 1, 0.05);
  b.addBeam(0, 1, { rest: 1, compliance: 1e-4, damping: 0, yieldStrain: 0.002, breakStrain: 0.02 });
  assert.equal(world.apply(b).rejected, 0);
  const stream = EventStream.of(world);
  const got: GameEvent[] = [];
  stream.on(EVENT_YIELD, (e) => got.push(e.copy()));
  stream.on(EVENT_BREAK, (e) => got.push(e.copy()));
  for (let s = 0; s < 240 && !got.some((e) => e.kind === EVENT_BREAK); s++) {
    const f = new CommandBatch();
    f.addForce(1, 0, -2 * s, 0); // a slow ramp: yield first, break later
    world.apply(f);
    world.step();
    stream.pull();
  }
  const kinds = got.map((e) => e.kind);
  assert.ok(kinds.includes(EVENT_YIELD), `kinds ${kinds}`);
  assert.equal(kinds.at(-1), EVENT_BREAK);
  const brk = got.at(-1)!;
  const p = world.positions();
  const v = world.vessels().nodeVessel;
  assert.equal(brk.index, 0);
  assert.equal(brk.node, 0);
  assert.equal(brk.vesselA, v[0]);
  assert.ok(brk.size > 0);
  assert.ok(Math.abs(brk.y - (p[1]! + p[4]!) / 2) < 1e-9, 'midpoint as the step ended');
});

test('a float splashing in names its vessel, speed and a place at the surface', async () => {
  const world = new World(await loadCore());
  const b = new CommandBatch();
  b.setWater(0);
  b.addNode(0, 3, 0, 0.01, 0.1);
  assert.equal(world.apply(b).rejected, 0);
  const stream = EventStream.of(world);
  const got: GameEvent[] = [];
  stream.on(EVENT_SPLASH, (e) => got.push(e.copy()), { minSize: 1 });
  for (let s = 0; s < 120; s++) {
    world.step();
    stream.pull();
  }
  const first = got[0]!;
  assert.ok(first, 'splashed');
  assert.ok(first.speed > 1 && first.size === first.speed, 'entering is positive');
  assert.equal(first.node, 0);
  assert.equal(first.vesselA, world.vessels().nodeVessel[0]);
  assert.ok(Math.abs(first.y) < 0.5, `y ${first.y}`);
});

test('two craft touch then part: began and ended name the same pair', async () => {
  const world = new World(await loadCore());
  const b = new CommandBatch();
  b.addNode(0, 50, 0, 1, 0.3);
  b.addNode(1, 50, 0, 1, 0.3);
  for (const n of [0, 1]) {
    b.addSegment(NO_SEGMENT, 0, 0.01, 1e-5);
    b.setNodeSegment(n, n);
  }
  b.setCollide('nodes', 0, [true, true]);
  b.addForce(0, 60, 0, 0);
  b.addForce(1, -60, 0, 0);
  assert.equal(world.apply(b).rejected, 0);
  const stream = EventStream.of(world);
  const log: [number, number, number, number][] = [];
  stream.on(EVENT_CONTACT_BEGAN, (e) => log.push([e.kind, e.step, e.vesselA, e.vesselB]), { vessel: 1 });
  stream.on(EVENT_CONTACT_ENDED, (e) => log.push([e.kind, e.step, e.vesselA, e.vesselB]), { vessel: 0 });
  for (let s = 0; s < 180; s++) {
    if (s === 30) {
      const push = new CommandBatch();
      push.addForce(0, -180, 0, 0);
      push.addForce(1, 180, 0, 0);
      world.apply(push);
    }
    world.step();
    stream.pull();
  }
  assert.equal(log.length, 2, JSON.stringify(log));
  assert.equal(log[0]![0], EVENT_CONTACT_BEGAN);
  assert.equal(log[1]![0], EVENT_CONTACT_ENDED);
  assert.ok(log[1]![1] > log[0]![1]);
  assert.deepEqual(log[0]!.slice(2), log[1]!.slice(2));
  assert.deepEqual(log[0]!.slice(2), [0, 1]);
});

test('reading the stream never moves the hash', async () => {
  const core = await loadCore();
  const run = (read: boolean): bigint => {
    const world = new World(core);
    const b = new CommandBatch();
    b.setTerrain(2, 2, -100, -100, 200, 0.5);
    b.addNode(0, 1.5, 0, 0.5, 0.1);
    b.addNode(0.3, 2.5, 0, 0.5, 0.1);
    b.addBeam(0, 1, { rest: Math.hypot(0.3, 1), compliance: 1e-6, damping: 0.5, yieldStrain: 0.001, breakStrain: 0.01 });
    assert.equal(world.apply(b).rejected, 0);
    const stream = read ? EventStream.of(world) : null;
    let seen = 0;
    stream?.on(ANY_EVENT, () => seen++);
    for (let s = 0; s < 180; s++) {
      world.step();
      stream?.pull();
    }
    if (read) assert.ok(seen > 0, 'the stream saw events');
    const h = world.stateHash;
    world.free();
    return h;
  };
  assert.equal(run(true), run(false));
});
