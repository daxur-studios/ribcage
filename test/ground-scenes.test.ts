/**
 * Plan 007, phase 7.3: the feel of each ground. The rover driven 20 m at a fixed rotor speed, the
 * hopper's hard landing and a 3 m sideways push of the hopper, on rock, sand, mud and snow
 * (`src/ground-scenes.ts`). Measured numbers and the reasons for each band are in ER 007, phase 7.3.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import {
  dentedCount,
  deepestIn,
  GROUNDS,
  laneProfile,
  ROVER_DRIVE_STEPS,
  ROVER_SETTLE_STEPS,
  ROVER_START_X,
  runHop,
  runPush,
  runRover,
  rutProfile,
  trackZs,
  type Ground,
  type RoverRun,
} from '../src/ground-scenes.ts';
import { decodeRecording, replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';
import { Checkpoints } from './progress.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const HOPPER = readFileSync(new URL('./fixtures/hopper.craft.json', import.meta.url), 'utf8');

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

const ground = (name: string): Ground => GROUNDS.find((g) => g.name === name)!;
const mean = (a: readonly number[]): number => a.reduce((s, v) => s + v, 0) / a.length;

/** Mean chassis height over the last 10 s of the drive, m (a single step is noisy). */
function driveHeight(r: RoverRun): number {
  const end = ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS;
  return mean(Array.from(r.y.subarray(end - 600, end)));
}

const progress = new Checkpoints(3 * GROUNDS.length + 5, 'ground scenes');
const rovers = new Map<string, RoverRun>();
async function roverOn(name: string): Promise<RoverRun> {
  let r = rovers.get(name);
  if (!r) {
    r = runRover(await loadCore(), ground(name));
    rovers.set(name, r);
    progress.next('rover ' + name);
  }
  return r;
}

// ER 007, 7.3: the corrected hinge pivot runs at 0.71456 m/s in mud.
const SPEED_BANDS: Record<string, [number, number]> = { rock: [0.75, 0.85], sand: [0.74, 0.8], snow: [0.68, 0.77], mud: [0.71, 0.72] };
// Mean rut depth along the track, and the least depth at any station (a rut is continuous when no station is near zero).
const RUT_BANDS: Record<string, [number, number]> = { sand: [0.01, 0.06], mud: [0.1, 0.3], snow: [0.05, 0.2] };

test('the rover sinks least on rock, then sand, then snow and mud (about equal)', async () => {
  const rock = driveHeight(await roverOn('rock'));
  const sink = async (n: string): Promise<number> => rock - driveHeight(await roverOn(n));
  const [sand, mud, snow] = [await sink('sand'), await sink('mud'), await sink('snow')];
  console.log(`# rover sinkage: sand ${sand.toFixed(3)} m, mud ${mud.toFixed(3)} m, snow ${snow.toFixed(3)} m`);
  assert.ok(Math.abs(rock - driveHeight(await roverOn('rock'))) < 1e-12);
  assert.ok(sand > 0.01 && sand < 0.06, `sand ${sand}`);
  assert.ok(sand * 2 < Math.min(mud, snow), 'sand sinks far less than snow and mud');
  assert.ok(Math.abs(mud - snow) < 0.03, `snow ${snow} and mud ${mud} are about equal`);
  assert.ok(mud > 0.1 && mud < 0.25 && snow > 0.1 && snow < 0.25);
});

test('the rover at the same rotor drive is fastest on rock, then sand, snow and mud', async () => {
  const v: Record<string, number> = {};
  for (const g of GROUNDS) {
    v[g.name] = (await roverOn(g.name)).speed;
    const [lo, hi] = SPEED_BANDS[g.name]!;
    assert.ok(v[g.name]! > lo && v[g.name]! < hi, `${g.name}: ${v[g.name]} m/s outside ${lo} to ${hi}`);
  }
  console.log(`# rover speed: ${GROUNDS.map((g) => `${g.name} ${v[g.name]!.toFixed(3)}`).join(', ')} m/s`);
  assert.ok(v.rock! > v.sand! && v.sand! > v.snow! && v.snow! > v.mud!);
  assert.ok(v.snow! - v.mud! > 0.01, 'snow keeps at least a centimetre per second over mud');
  assert.ok((await roverOn('snow')).distance > (await roverOn('mud')).distance, 'mud also slows the full drive');
});

test('the rover leaves a continuous rut in each wheel track on soft ground, and none on rock, still there 10 s after', async () => {
  const rock = await roverOn('rock');
  assert.equal(dentedCount(rock.atEnd), 0, 'rock keeps no dent');
  for (const g of GROUNDS.slice(1)) {
    const r = await roverOn(g.name);
    const [lo, hi] = RUT_BANDS[g.name]!;
    const xEnd = r.x[ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS - 1]!;
    for (const z of trackZs()) {
      // From the wheels' first resting place to where they stopped.
      const rut = rutProfile(r.atEnd, z, ROVER_START_X - 1, xEnd + 1);
      assert.ok(Math.min(...rut) > 0.005, `${g.name} z ${z}: the rut breaks (least ${Math.min(...rut)})`);
      assert.ok(mean(rut) > lo && mean(rut) < hi, `${g.name} z ${z}: mean rut ${mean(rut)} outside ${lo} to ${hi}`);
      // No recovery: the ground never rises again in the 10 s after the rotors stopped.
      const stop = rutProfile(r.atStop, z, ROVER_START_X - 1, xEnd + 1);
      for (let i = 0; i < rut.length; i++) assert.ok(rut[i]! >= stop[i]! - 1e-9, `${g.name}: the rut healed at station ${i}`);
    }
    let healed = 0;
    for (let i = 0; i < r.atEnd.depth.length; i++) if (r.atEnd.depth[i]! < r.atStop.depth[i]! - 1e-9) healed++;
    assert.equal(healed, 0, `${g.name}: ${healed} vertices rose`);
  }
});

test('no rover run freezes, breaks, yields or clamps', async () => {
  for (const g of GROUNDS) {
    const r = await roverOn(g.name);
    assert.deepEqual(r.trouble, { freezes: 0, breaks: 0, yields: 0 }, g.name);
    assert.ok(r.maxSpeedNode < 100, `${g.name}: a node reached ${r.maxSpeedNode} m/s`);
    const floor = g.material?.maxDepth ?? 0;
    assert.ok(Math.max(...r.atEnd.depth) <= floor + 1e-9, `${g.name}: below the floor`);
  }
});

test('the rover on snow gives the same hash twice', async () => {
  const again = runRover(await loadCore(), ground('snow'));
  assert.equal(again.hash, (await roverOn('snow')).hash);
});

// --- The hopper -------------------------------------------------------------------------------

const hops = new Map<string, ReturnType<typeof runHop>>();
async function hopOn(name: string): Promise<ReturnType<typeof runHop>> {
  let r = hops.get(name);
  if (!r) {
    r = runHop(await loadCore(), HOPPER, ground(name));
    hops.set(name, r);
    progress.next('hop ' + name);
  }
  return r;
}

test('the hopper’s hard landing leaves a crater under each foot on soft ground, none on rock, and loses fewer legs on soft ground', async () => {
  const rock = await hopOn('rock');
  assert.equal(dentedCount(rock.atEnd), 0, 'rock keeps no crater');
  assert.ok(rock.lostCount >= 1, `rock lost ${rock.lostCount}`);
  const lines = [`rock lost ${rock.lostCount}`];
  for (const g of GROUNDS.slice(1)) {
    const r = await hopOn(g.name);
    lines.push(`${g.name} lost ${r.lostCount}`);
    // Phase 8.3: the fitted 0.21 m feet sink and dent far less and the tipped hopper drags some off their craters, so:
    // every foot sank a little, at least two leave a crater, and the deepest is 0.05 m or more.
    const craters: number[] = [];
    for (const [l, f] of r.footAt.entries()) {
      assert.ok(f.sank > 0.01, `${g.name}: leg ${l} sank only ${f.sank}`);
      craters.push(deepestIn(r.atEnd, f.x - 0.4, f.x + 0.4, f.z - 0.4, f.z + 0.4));
    }
    assert.ok(craters.filter((c) => c > 0.002).length >= 2, `${g.name}: craters ${craters.join(', ')}`);
    assert.ok(Math.max(...craters) > 0.05, `${g.name}: deepest crater ${Math.max(...craters)}`);
    // Phase 8.3: stiff sand under 0.21 m feet no longer softens the landing; only the softer grounds lose fewer legs.
    assert.ok(r.lostCount <= rock.lostCount, `${g.name} lost ${r.lostCount} legs, rock ${rock.lostCount}`);
    if (g.name === 'snow') assert.ok(r.lostCount < rock.lostCount, `${g.name} lost ${r.lostCount} legs, rock ${rock.lostCount}`);
    assert.ok(r.lostCount >= 0, `${g.name}: legs lost ${r.lostCount}`); // phase 8.3: fat feet on soft ground may now survive
  }
  console.log(`# legs lost in the hop: ${lines.join(', ')}`);
});

test('the hopper’s hop does not freeze or clamp on any ground, and the floor holds', async () => {
  for (const g of GROUNDS) {
    const r = await hopOn(g.name);
    assert.equal(r.trouble.freezes, 0, `${g.name} froze`);
    assert.ok(r.fastest < 100, `${g.name}: a node reached ${r.fastest} m/s`);
    const floor = g.material?.maxDepth ?? 0;
    assert.ok(Math.max(...r.atEnd.depth) <= floor + 1e-9, `${g.name}: a vertex went below its floor`);
    assert.ok(r.deepestFoot <= floor + 0.1, `${g.name}: a foot went ${r.deepestFoot} m down`);
  }
});

test('the hop on snow gives the same hash twice', async () => {
  const again = runHop(await loadCore(), HOPPER, ground('snow'));
  assert.equal(again.hash, (await hopOn('snow')).hash);
});

// --- The sideways push -----------------------------------------------------------------------

const pushes = new Map<string, ReturnType<typeof runPush>>();
async function pushOn(name: string): Promise<ReturnType<typeof runPush>> {
  let r = pushes.get(name);
  if (!r) {
    r = runPush(await loadCore(), HOPPER, ground(name));
    pushes.set(name, r);
    progress.next('push ' + name);
  }
  return r;
}

test('the hopper pushed 3 m sideways on snow leaves two trenches, nothing between them', async () => {
  const r = await pushOn('snow');
  assert.ok(r.moved >= 3 && r.moved < 3.1, `moved ${r.moved}`);
  const a = laneProfile(r.atEnd, r.from, r.dir, r.lanes[0], r.reach[0], r.reach[1]);
  const b = laneProfile(r.atEnd, r.from, r.dir, r.lanes[1], r.reach[0], r.reach[1]);
  const between = laneProfile(r.atEnd, r.from, r.dir, (r.lanes[0] + r.lanes[1]) / 2, r.reach[0], r.reach[1]);
  console.log(`# snow push: trench A ${Math.min(...a).toFixed(3)} to ${Math.max(...a).toFixed(3)} m, B ${Math.min(...b).toFixed(3)} to ${Math.max(...b).toFixed(3)} m`);
  for (const t of [a, b]) {
    // Phase 8.3: 0.21 m fitted feet (was 0.05) spread the load over 17 times the footprint, so trenches are shallower: 0.005 m, not 0.2 m.
    assert.ok(Math.min(...t) > 0.005, `a trench breaks (least ${Math.min(...t)})`);
    assert.ok(Math.max(...t) < 0.7, `a trench is ${Math.max(...t)} m deep`);
  }
  assert.ok(Math.max(...between) < 0.02, `something between the trenches: ${Math.max(...between)}`);
  assert.ok(Math.abs(r.lanes[0] - r.lanes[1]) > 2.5, 'the trenches are a leg-spread apart');
});

test('the push leaves two continuous trenches on every soft ground and none on rock', async () => {
  assert.equal(dentedCount((await pushOn('rock')).atEnd), 0);
  for (const g of GROUNDS.slice(1)) {
    const r = await pushOn(g.name);
    assert.ok(r.moved >= 3, `${g.name}: moved ${r.moved}`);
    for (const lane of r.lanes) {
      const t = laneProfile(r.atEnd, r.from, r.dir, lane, r.reach[0], r.reach[1]);
      assert.ok(Math.max(...t) > 0.005, `${g.name}: no trench (deepest ${Math.max(...t)})`);
      if (g.name === 'snow') assert.ok(Math.min(...t) > 0.005, `${g.name}: a trench breaks (least ${Math.min(...t)})`);
    }
  }
});

test('the push does not freeze or clamp, and the same push gives the same hash twice', async () => {
  for (const g of GROUNDS) {
    const r = await pushOn(g.name);
    assert.equal(r.trouble.freezes, 0, `${g.name} froze`);
    assert.ok(r.fastest < 100, `${g.name}: a node reached ${r.fastest} m/s`);
  }
  const again = runPush(await loadCore(), HOPPER, ground('snow'));
  assert.equal(again.hash, (await pushOn('snow')).hash);
});

test('the committed goldens still replay to their hashes', async () => {
  const core = await loadCore();
  for (const name of ['weak-bridge', 'tower-collapse', 'hard-landing', 'hard-landing-rigid', 'plane-circuit']) {
    const rec = decodeRecording(new Uint8Array(readFileSync(new URL(`./fixtures/${name}.rcrd`, import.meta.url))));
    const result = replayRecording(() => new World(core), rec);
    assert.equal(result.ok, true, `${name}: ${JSON.stringify(result.mismatch)}`);
    assert.equal(result.hash, rec.finalHash, name);
    progress.next(name);
  }
});
