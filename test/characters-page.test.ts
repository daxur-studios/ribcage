/**
 * Plan 028, phase 28.10: the built Characters page plays a scripted scene in a headless browser and
 * ends on the hash Node ends on.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHARACTER_SCENE_IDS, characterScene, type CharacterSceneId } from '../src/character-scenes.ts';
import { CommandBatch } from '../src/commands.ts';
import { Core, type CoreEvent } from '../src/core.ts';
import { World } from '../src/world.ts';
import { browserPath, pageDom } from './browser-page.ts';

const built = existsSync(fileURLToPath(new URL('../dist/web/characters.html', import.meta.url)));
const skip = browserPath === undefined || !built ? 'no browser or no built page (pnpm build:web)' : false;

async function nodeHash(id: CharacterSceneId): Promise<string> {
  const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
  const world = new World(core);
  const setup = new CommandBatch();
  const scene = characterScene(id, setup);
  world.apply(setup);
  let events: CoreEvent[] = [];
  for (let step = 0; step < scene.steps; step++) {
    const b = new CommandBatch();
    scene.script(step, b, events);
    world.apply(b);
    world.step();
    events = world.events().map((e) => ({ ...e }));
  }
  const hash = world.stateHash.toString(16).padStart(16, '0');
  world.free();
  return `0x${hash}`;
}

for (const id of CHARACTER_SCENE_IDS) {
  test(`the ${id} scene on the page ends on Node's hash`, { skip, timeout: 300_000 }, async () => {
    const dom = await pageDom(`scene=${id}&jump=1`, { page: 'characters' });
    assert.ok(dom.includes(`hash ${await nodeHash(id)}`), `the page and Node differ on ${id}`);
  });
}
