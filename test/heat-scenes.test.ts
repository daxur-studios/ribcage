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
const marks = new Checkpoints(4, 'scenes');

function run(id: HeatSceneId, craft: string, seconds: number, coolAt = -1): HeatReading[] {
  const w = new World(core);
  try {
    const scene = buildHeatScene(id, craft, HEAT_RANGE[id].start);
    assert.equal(w.apply(scene.setup).rejected, 0);
    const watch = new HeatWatch(scene);
    for (let i = 1; i <= seconds * 60; i++) {
      if (i === coolAt * 60) {
        const b = new CommandBatch();
        setLevel(scene, b, HEAT_RANGE[id].min);
        w.apply(b);
      }
      w.step();
      watch.after(w, i);
      heartbeat(i / 60);
    }
    return watch.read(w);
  } finally { w.free(); marks.next(`${id}${coolAt > 0 ? ' cooled' : ''}`); }
}

test('a rocket with a fire at its foot gives way, and its cold twin does not', () => {
  const [hot, cold] = run('fire', ROCKET, 40);
  assert.ok(hot!.firstBreak > 10 && hot!.firstBreak < 35, `first break ${hot!.firstBreak} s`);
  assert.ok(hot!.drop > 1, `top came down ${hot!.drop} m`);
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
