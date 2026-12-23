// Plan 038, phase 38.5: the Rubble field page (`web/rubble.html`) in a headless browser, stepped by
// the test as a recorder steps it. With the physics in its worker, the drive and the crash end on
// the hash Node gets for the same commands; then the picker's policy clears the wreckage.
// Skips when there is no browser or no built page (`pnpm build:web`).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { rubbleScene } from '../src/rubble-scene.ts';
import { World } from '../src/world.ts';
import { browserPath, openPage } from './browser-page.ts';
import { Checkpoints } from './progress.ts';

const PIECES = 100;
const built = existsSync(new URL('../dist/web/rubble.html', import.meta.url));
const skip = browserPath === undefined || !built ? 'no browser or no built page (pnpm build:web)' : false;
interface Stats { steps: number; gone: number; wreck: number; mode: string; rover: [number, number, number]; costs: number[] }

test('the Rubble page drives, crashes and clears its wreckage', { skip, timeout: 240_000 }, async () => {
  const cp = new Checkpoints(4, 'rubble page');
  const page = await openPage(`rubble.html?stepped=1&pieces=${PIECES}`, { width: 800, height: 600 });
  try {
    const hint = (): Promise<string> => page.run(`document.getElementById('hint')?.textContent ?? ''`);
    for (const end = Date.now() + 90_000; (await page.run(`document.documentElement.dataset.ready`)) !== '1'; ) {
      const says = await hint();
      assert.ok(!/could not|stopped/i.test(says) && Date.now() < end, `the page did not start: ${says}`);
      await new Promise((ok) => setTimeout(ok, 200));
    }
    cp.next('ready');
    const stats = (): Promise<Stats> => page.run('rubble.stats()');
    const go = (steps: number): Promise<unknown> => page.run(`(async () => { for (let i = 0; i < ${steps / 4}; i++) await stepRubble(4000 / 60); })()`, 90_000);
    const key = (kind: 'down' | 'up'): Promise<unknown> => page.run(`dispatchEvent(new KeyboardEvent('key${kind}', { code: 'ArrowUp' }))`);

    const start = await stats();
    assert.equal(start.mode, 'worker', 'the physics runs off the page');
    await key('down');
    await go(120);
    await key('up');
    await go(20);
    const drove = await stats();
    assert.ok(drove.rover[0] > start.rover[0] + 4, `the rover went from ${start.rover[0]} to ${drove.rover[0]}`);
    cp.next('driven');
    await page.run(`document.getElementById('crash').click()`);
    await go(100);
    const crashed = await stats();
    assert.ok(crashed.wreck > 5, `only ${crashed.wreck} pieces of wreckage`);
    assert.equal(crashed.gone, 0, 'kept by default');
    assert.equal(crashed.costs.length, 241, 'a cost for every step since the field settled');

    // The same commands in Node: nothing the page draws or counts touches the world.
    const scene = rubbleScene(PIECES);
    const w = new World(await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
    for (let s = 0; s < crashed.steps; s++) {
      const b = s === 0 ? scene.setup : new CommandBatch();
      if (s === start.steps) scene.drive(b, 1, 0);
      if (s === start.steps + 120) scene.drive(b, 0, 0);
      if (s === start.steps + 140) scene.launch(b);
      assert.equal(w.apply(b).rejected, 0);
      w.step();
    }
    assert.equal(await page.run('rubble.hash()'), String(w.stateHash));
    w.free();
    cp.next('same hash as Node');

    await go(160);
    const before = await stats();
    await page.run(`(() => { const s = document.getElementById('policy'); s.value = 'cap'; s.dispatchEvent(new Event('change')); })()`);
    await go(120);
    const after = await stats();
    assert.ok(after.wreck <= 5, `${after.wreck} pieces are left of ${before.wreck}`);
    assert.ok(after.gone >= before.wreck - 5, `${after.gone} went`);
    assert.doesNotMatch(await hint(), /stopped/);
    cp.next('cleared');
  } finally {
    await page.close();
  }
});
