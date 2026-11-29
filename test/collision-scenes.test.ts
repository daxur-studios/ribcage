/**
 * Plan 008, phase 8.10: two craft collide and damage each other (`src/collision-scenes.ts`). The
 * hopper dropped on the rover, two rovers head-on, the plane into the tall rocket and the raft rammed
 * by a tank. Measured numbers and the reasons for each speed and band are in ER 008, phase 8.10.
 *
 * Where the damage is: for each yield or break after the first contact, `dist` is the distance on the
 * craft (in its shape at the contact step) from its touching node to the beam. Each craft must be
 * damaged within `NEAR` of where it was touched, and nothing on it beyond its own `far` (a band per
 * craft, about the craft's reach from the touch, so damage that runs along a frame passes and damage
 * on the far side does not). No beam yields or breaks before the contact.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  COLLISION_FIXTURES,
  headOnLaunched,
  hopperOnRover,
  HOPPER_FILE,
  PLANE_HEIGHT,
  PLANE_SPEED,
  planeIntoRocket,
  raftRammed,
  runScene,
  type Metrics,
  type Scene,
} from '../src/collision-scenes.ts';
import { Core, EVENT_BREAK, EVENT_YIELD } from '../src/core.ts';
import { preparePlaneFlight } from '../src/plane-flight.ts';
import { decodeRecording, encodeRecording, replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const fixtureText = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const fixtureBytes = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

/** Every craft is damaged this close to where it was touched, m. */
const NEAR = 1.0;
/** The core clamps a node at 1000 m/s; no node comes near it. */
const FASTEST = 200;

/** No yield or break before the contact, no freeze, no node near the clamp, and each craft damaged within `NEAR` and nothing beyond `far[k]`. */
/**
 * `fromCraft` keeps only the hits the band is about; by default all of them. The plane-into-rocket
 * check drops ground strikes: since break groups (13.5b) the wing comes off whole at the hit, falls
 * the 8 m and breaks a member where it lands, which is not damage spread from the touch.
 */
function assertDamage(scene: Scene, m: Metrics, far: readonly number[], fromCraft: (h: Metrics['hits'][number]) => boolean = () => true): void {
  assert.ok(m.contactStep >= 0, `${scene.name}: the craft touch`);
  assert.equal(m.before, 0, `${scene.name}: nothing yields or breaks before the contact`);
  assert.equal(m.freezes, 0, `${scene.name}: no node freezes`);
  assert.ok(m.fastest < FASTEST, `${scene.name}: fastest node ${m.fastest.toFixed(1)} m/s`);
  for (const [k, span] of scene.spans.slice(0, 2).entries()) {
    const hits = m.hits.filter((h) => h.craft === k && fromCraft(h));
    assert.ok(hits.some((h) => h.kind === EVENT_BREAK), `${scene.name}: the ${span.name} breaks a member`);
    const nearest = Math.min(...hits.map((h) => h.dist));
    const furthest = Math.max(...hits.map((h) => h.dist));
    assert.ok(nearest <= NEAR, `${scene.name}: the ${span.name}'s nearest damage is ${nearest.toFixed(2)} m from the touch`);
    assert.ok(furthest <= far[k]!, `${scene.name}: the ${span.name}'s furthest damage is ${furthest.toFixed(2)} m from the touch (band ${far[k]} m)`);
  }
}

test('the fixtures are what this build records, and replay in WebAssembly', async () => {
  const core = await loadCore();
  for (const f of COLLISION_FIXTURES) {
    const fixture = fixtureBytes(f.file);
    const { recording } = f.scene(core, fixtureText);
    assert.deepEqual(encodeRecording(recording), fixture, `${f.file} is what this build records (run scripts/collision-recordings.mjs after a change)`);
    assert.ok(fixture.length < 150_000, `${f.file}: ${fixture.length} bytes`);
    const replay = replayRecording(() => new World(core), decodeRecording(fixture));
    assert.ok(replay.ok, `${f.file} replays: ${JSON.stringify(replay.mismatch, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v))}`);
    assert.equal(replay.hash, recording.finalHash);
  }
});

test('the hopper dropped on the rover breaks its legs and the rover under it', async () => {
  const scene = hopperOnRover(fixtureText(HOPPER_FILE));
  const { metrics: m } = runScene(await loadCore(), scene);
  // The rover is touched on its deck and damaged down its frame; the hopper from its feet up its legs.
  // The hopper's band was 5 m; with structural damping on (13.5) its furthest yield is 5.02 m (ER 013, 13.5).
  assertDamage(scene, m, [3.0, 5.25]);
  const rover = m.hits.filter((h) => h.craft === 0);
  assert.ok(rover.some((h) => h.kind === EVENT_YIELD), 'the rover yields');
  // Heights in the hopper's shape at the contact, from its lowest node: every break is in the legs,
  // the bottom third (a piece knocked about after does not count as high).
  const q = m.shape!;
  const hopper = scene.spans[1]!;
  const ys = Array.from({ length: hopper.nodes }, (_, i) => q[3 * (hopper.node0 + i) + 1]!);
  const bottom = Math.min(...ys);
  const third = (Math.max(...ys) - bottom) / 3;
  const heights = m.hits
    .filter((h) => h.craft === 1 && h.kind === EVENT_BREAK)
    .map((h) => Math.min(q[3 * scene.ends[2 * h.beam]! + 1]!, q[3 * scene.ends[2 * h.beam + 1]! + 1]!) - bottom);
  assert.ok(heights.length > 0 && heights.every((y) => y <= third), `the hopper breaks in its legs (below ${third.toFixed(2)} m): ${heights.map((y) => y.toFixed(2)).join(', ')}`);
  assert.ok(m.splits > 0, 'a piece comes off');
});

test('two rovers head-on crumple at the front and stop', async () => {
  const scene = headOnLaunched();
  const { metrics: m } = runScene(await loadCore(), scene);
  assertDamage(scene, m, [2.0, 2.0]);
  const n = scene.steps;
  for (const k of [0, 1]) {
    const com = m.com[k]!;
    const x = (s: number): number => com[3 * s]!;
    const toward = k === 0 ? 1 : -1;
    const x0 = x(m.contactStep);
    let past = 0;
    for (let s = m.contactStep; s < n; s++) past = Math.max(past, toward * (x(s) - x0));
    const name = scene.spans[k]!.name;
    assert.ok(past <= 0.5, `the ${name} goes ${past.toFixed(2)} m past where it touched`);
    assert.ok(Math.abs(x(n - 1) - x0) <= 1.5, `the ${name} ends ${(x(n - 1) - x0).toFixed(2)} m from where it touched`);
    assert.ok(Math.abs(x(n - 1) - x(n - 2)) * 60 < 0.05, `the ${name} ends at rest`);
  }
});

/** A hit whose lower end is this close to the ground (m) is a piece landing; node radii are 0.22 m. */
const GROUND_STRIKE = 0.5;

test("the plane's wing hits the rocket and comes off as its own vessel", async () => {
  const planeText = fixtureText('plane.craft.json');
  const scene = planeIntoRocket(planeText, fixtureText('tall-rocket.craft.json'));
  const marks = preparePlaneFlight(planeText, { speed: PLANE_SPEED, height: PLANE_HEIGHT, sleeping: false }).marks;
  let vessel: Uint32Array | undefined;
  const { metrics: m } = runScene(await loadCore(), scene, (world, s) => {
    if (s === scene.steps - 1) vessel = Uint32Array.from(world.vessels().nodeVessel);
  });
  assertDamage(scene, m, [5.5, 7.0], (h) => h.low > GROUND_STRIKE);
  const p0 = scene.spans[0]!.node0;
  // The plane is its tail: since break groups (13.5b) the nose seam, with 4 of 12 gone in the hit,
  // loses two more when the plane lands from 8 m and lets go at the share of a half.
  const plane = vessel![p0 + marks.tail]!;
  const left = vessel![p0 + marks.left]!;
  assert.equal(vessel![p0 + marks.right], plane, 'the right wing stays on the plane');
  assert.notEqual(left, plane, 'the left wing is off the plane');
  assert.notEqual(left, vessel![scene.spans[1]!.node0], 'and is not part of the rocket');
});

test('the tank rams the raft, breaches a compartment and floods it', async () => {
  const scene = raftRammed(fixtureText('raft.craft.json'));
  const flooded: number[] = [];
  const { metrics: m } = runScene(await loadCore(), scene, (world) => flooded.push(world.compartmentFlooded(0)));
  // The tank's nose is touched; the raft's float and the deck frame above it.
  assertDamage(scene, m, [1.5, 1.0]);
  const breach = m.breaches.find((b) => b.compartment === 0);
  assert.ok(breach !== undefined && breach.step - m.contactStep <= 5, `compartment 0 is breached at the hit: ${JSON.stringify(m.breaches)}`);
  for (let s = breach!.step + 1; s < flooded.length; s++) assert.ok(flooded[s]! >= flooded[s - 1]!, `flooding never falls (step ${s})`);
  assert.ok(flooded[breach!.step + 90]! > 0.5, `water comes in: ${flooded[breach!.step + 90]!.toFixed(3)} 1.5 s after`);
  assert.ok(flooded[flooded.length - 1]! > 0.99, `the compartment fills: ${flooded[flooded.length - 1]!.toFixed(3)}`);
});
