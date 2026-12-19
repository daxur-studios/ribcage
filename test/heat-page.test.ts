/**
 * Plan 035: the built Heat page runs a burning rocket in a headless browser past its first break and ends
 * on the hash Node ends on, so drawing the heat never changes it.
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
const STEPS = 1500;

test("the Heat page ends on Node's hash with a rocket mid-collapse", { skip, timeout: 300_000 }, async () => {
  const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
  const w = new World(core);
  w.apply(buildHeatScene('fire', readFileSync(new URL('./fixtures/tall-rocket.craft.json', import.meta.url), 'utf8'), HEAT_RANGE.fire.start).setup);
  for (let i = 0; i < STEPS; i++) w.step();
  const want = w.stateHash.toString(16).padStart(16, '0');
  w.free();
  const dom = await pageDom(`scene=fire&steps=${STEPS}&paused=1`, { page: 'heat', timeoutMs: 240_000 });
  assert.ok(dom.includes(`hash 0x${want}`), `Node ended on ${want}`);
  assert.match(dom, /On fire: hottest [\d,]+ °C, weakest beam at \d+% strength, \d+ beams broken/);
});
