/**
 * Plan 022, phase 22.6: the built Explosions page runs each of its scenes in a headless browser and ends on
 * the hash Node ends on, with the effects on; the tower scene ends on it with them off as well.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { buildExplosionScene, EXPLOSION_SCENE_IDS, type ExplosionSceneId } from '../src/explosion-scenes.ts';
import { World } from '../src/world.ts';
import { browserPath, pageDom } from './browser-page.ts';
import { Checkpoints } from './progress.ts';

const built = existsSync(fileURLToPath(new URL('../dist/web/explosions.html', import.meta.url)));
const skip = browserPath === undefined || !built ? 'no browser or no built page (pnpm build:web)' : false;
const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const PLANE = readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8');

/** Node's end hash for scene `id` at its default yield; the page's checkers only read, so the world alone gives it. */
function nodeHash(id: ExplosionSceneId): string {
  const world = new World(core);
  const b = new CommandBatch();
  const scene = buildExplosionScene(b, id, undefined, false, PLANE);
  world.apply(b);
  for (const more of scene.more) world.apply(more);
  for (let step = 0; step < scene.steps; step++) {
    const c = new CommandBatch();
    scene.script(step, c);
    world.apply(c);
    world.step();
  }
  const hash = world.stateHash.toString(16).padStart(16, '0');
  world.free();
  return `0x${hash}`;
}

test("each scene on the page ends on Node's hash, and the tower with the effects off too", { skip, timeout: 900_000 }, async () => {
  const runs: [ExplosionSceneId, string][] = [...EXPLOSION_SCENE_IDS.map((id): [ExplosionSceneId, string] => [id, '']), ['tower', '&fx=0']];
  runs.push(['tower','&wind=10'],['tower','&wind=-10']);
  const marks = new Checkpoints(runs.length, 'scenes');
  for (const [id, more] of runs) {
    const dom = await pageDom(`scene=${id}&jump=1${more}`, { page: 'explosions', timeoutMs: 300_000 });
    const want = nodeHash(id);
    assert.ok(dom.includes(`hash ${want}`), `the page and Node differ on ${id}${more}: Node ${want}`);
    marks.next(`${id}${more}`);
  }
});
