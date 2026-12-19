/**
 * Plan 035: the Heat page's scenes, run as the page runs them. The burning rocket gives way and comes
 * down while its cold twin stands untouched. On a world as hot as Venus the hopper's legs give way
 * from the air alone, unless it cools in time, and the rocket stands.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { buildHeatScene, HEAT_RANGE, HeatWatch, setLevel, type HeatReading, type HeatSceneId } from '../src/heat-scenes.ts';
import { World } from '../src/world.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const [ROCKET, HOPPER] = ['tall-rocket', 'hopper'].map((n) => readFileSync(new URL(`./fixtures/${n}.craft.json`, import.meta.url), 'utf8')) as [string, string];
const marks = new Checkpoints(7, 'scenes');

/** The first craft's fastest node sideways in the 5 s after its first break, m/s, over the last `run`. */
let fastest = 0;

function run(id: HeatSceneId, craft: string, seconds: number, coolAt = -1): HeatReading[] {
  fastest = 0;
  const w = new World(core);
  try {
    const scene = buildHeatScene(id, craft, HEAT_RANGE[id].start);
    assert.equal(w.apply(scene.setup).rejected, 0);
    const watch = new HeatWatch(scene);
    const hot = scene.crafts[0]!;
    let was = Float64Array.from(w.positions());
    for (let i = 1; i <= seconds * 60; i++) {
      if (i === coolAt * 60) {
        const b = new CommandBatch();
        setLevel(scene, b, HEAT_RANGE[id].min);
        w.apply(b);
      }
      w.step();
      watch.after(w, i);
      const now = Float64Array.from(w.positions());
      const first = watch.read(w)[0]!.firstBreak;
      const since = first < 0 ? -1 : i / 60 - first;
      if (since >= 0 && since < 5) for (let n = 3 * hot.firstNode; n < 3 * (hot.firstNode + hot.nodes); n += 3) {
        fastest = Math.max(fastest, 60 * Math.hypot(now[n]! - was[n]!, now[n + 2]! - was[n + 2]!));
      }
      was = now;
      heartbeat(i / 60);
    }
    return watch.read(w);
  } finally { w.free(); marks.next(`${id}${coolAt > 0 ? ' cooled' : ''}`); }
}

test('a rocket with a fire at its foot gives way, and its cold twin does not', () => {
  const [hot, cold] = run('fire', ROCKET, 40);
  assert.ok(hot!.firstBreak > 10 && hot!.firstBreak < 35, `first break ${hot!.firstBreak} s`);
  assert.ok(hot!.drop > 1, `top came down ${hot!.drop} m`);
  // It crumples where it stands: the melted-off foot is not flung out from under it (4.5 m/s before).
  assert.ok(fastest < 0.5, `a piece moved sideways at ${fastest} m/s`);
  assert.equal(cold!.broken, 0);
  assert.ok(Math.abs(cold!.drop) < 0.1);
  assert.equal(cold!.weakest, 1);
});

test('on a world as hot as Venus the hopper gives way unless the air cools in time, and the rocket stands', () => {
  const [left] = run('planet', HOPPER, 45);
  assert.ok(left!.firstBreak > 20 && left!.firstBreak < 45, `first break ${left!.firstBreak} s`);
  assert.ok(left!.drop > 1, `top came down ${left!.drop} m`);
  const [saved] = run('planet', HOPPER, 60, 20);
  assert.equal(saved!.broken, 0);
  assert.ok(saved!.hottest < 100, `${saved!.hottest} C left`);
  const [rocket] = run('planet', ROCKET, 60);
  assert.equal(rocket!.broken, 0);
  assert.ok(rocket!.weakest < 0.2);
});

test('a slow tank fire brings a rocket down in two long before its tank bursts, and its twin only leaks', () => {
  const w = new World(core);
  try {
    const scene = buildHeatScene('tank', ROCKET, HEAT_RANGE.tank.start);
    assert.equal(w.apply(scene.setup).rejected, 0);
    const watch = new HeatWatch(scene);
    for (let i = 1; i <= 30 * 60; i++) { w.step(); watch.after(w, i); heartbeat(i / 60); }
    const [hot, cold] = watch.read(w);
    assert.ok(hot!.firstBreak > 5 && hot!.firstBreak < 25, `first break ${hot!.firstBreak} s`);
    assert.ok(hot!.drop > 3, `top came down ${hot!.drop} m`);
    assert.equal(hot!.tank!.burst, -1);
    assert.equal(w.tankFire(scene.crafts[0]!.tank!.index)?.state, 'burning');
    // In two: the top of the rocket is no longer joined to its foot.
    const { nodes, firstNode } = scene.crafts[0]!;
    const sizes = new Map<number, number>();
    for (const v of w.vessels().nodeVessel.slice(firstNode, firstNode + nodes)) sizes.set(v, (sizes.get(v) ?? 0) + 1);
    const big = [...sizes.values()].filter((n) => n > 0.15 * nodes);
    assert.ok(big.length >= 2, `pieces of ${[...sizes.values()]} nodes`);
    assert.equal(cold!.broken, 0);
    assert.ok(Math.abs(cold!.hottest - 15) < 1 && cold!.tank!.fuel < scene.crafts[1]!.tank!.fuel - 50);
  } finally { w.free(); marks.next('tank'); }
});

test('putting a tank fire out saves the craft', () => {
  const [hot] = run('tank', HOPPER, 60, 20);
  assert.equal(hot!.broken, 0);
  assert.ok(hot!.drop < 0.2 && hot!.weakest < 0.95 && hot!.tank!.fuel > 400);
});

test('a rocket that crumples on a very hot world keeps its crushed shape once the air cools', () => {
  const w = new World(core);
  try {
    const scene = buildHeatScene('planet', ROCKET, 600);
    assert.equal(w.apply(scene.setup).rejected, 0);
    const watch = new HeatWatch(scene);
    const at = (seconds: number, from: number): { read: HeatReading; crushed: number } => {
      for (let i = from * 60 + 1; i <= seconds * 60; i++) {
        w.step();
        watch.after(w, i);
        heartbeat(i / 60);
      }
      w.snapshot();
      return { read: { ...watch.read(w)[0]! }, crushed: w.beamStrains().filter((s) => s < -0.02).length };
    };
    at(63, 0);
    const b = new CommandBatch();
    setLevel(scene, b, HEAT_RANGE.planet.min);
    w.apply(b);
    const warm = at(68, 63);
    const cold = at(105, 68);
    assert.ok(warm.crushed > 10, `${warm.crushed} beams crushed`);
    assert.ok(cold.read.hottest < warm.read.hottest - 150, `${cold.read.hottest} C left`);
    assert.equal(cold.crushed, warm.crushed);
    assert.equal(cold.read.broken, warm.read.broken);
    assert.ok(Math.abs(cold.read.drop - warm.read.drop) < 0.02, `${warm.read.drop} m down, then ${cold.read.drop} m`);
  } finally { w.free(); marks.next('crumple and cool'); }
});
