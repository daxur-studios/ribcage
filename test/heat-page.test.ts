/**
 * Plan 035: the built Heat page runs a burning rocket and a burning tank in a headless browser and ends
 * on the hash Node ends on, so drawing the heat and the flames never changes it.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Core } from '../src/core.ts';
import { buildHeatScene, HEAT_RANGE } from '../src/heat-scenes.ts';
import { World } from '../src/world.ts';
import { browserPath, pageDom } from './browser-page.ts';

const built = existsSync(fileURLToPath(new URL('../dist/web/heat.html', import.meta.url)));
const skip = browserPath === undefined || !built ? 'no browser or no built page (pnpm build:web)' : false;

for (const [id, steps, says] of [
  ['fire', 1500, /On fire: hottest [\d,]+ °C, weakest beam at \d+% strength, \d+ beams broken/],
  ['tank', 600, /On fire: hottest [\d,]+ °C.* kg in the tank\.\s+Leaking, not lit: hottest 15 °C/],
] as const) test(`the Heat page ends on Node's hash in the ${id} scene`, { skip, timeout: 300_000 }, async () => {
  const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
  const w = new World(core);
  w.apply(buildHeatScene(id, readFileSync(new URL('./fixtures/tall-rocket.craft.json', import.meta.url), 'utf8'), HEAT_RANGE[id].start).setup);
  for (let i = 0; i < steps; i++) w.step();
  const want = w.stateHash.toString(16).padStart(16, '0');
  w.free();
  const dom = await pageDom(`scene=${id}&steps=${steps}&paused=1`, { page: 'heat', timeoutMs: 240_000 });
  assert.ok(dom.includes(`hash 0x${want}`), `Node ended on ${want}`);
  assert.match(dom, says);
});
