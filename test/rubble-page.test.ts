// Plan 038, phase 38.5: the Rubble field page (`web/rubble.html`) in a headless browser, stepped by
// the test as a recorder steps it. With the physics in its worker, the drive and the crash end on
// the hash Node gets for the same commands; then the picker's policy clears the wreckage.
// Skips when there is no browser or no built page (`pnpm build:web`).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { rubbleScene, RUBBLE_BLAST_KG, RUBBLE_BLAST_REACH, RUBBLE_LOOSE } from '../src/rubble-scene.ts';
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
    for (const end = Date.now() + 90_000; (await page.run(`document.documentElement?.dataset.ready`)) !== '1'; ) {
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

test('automatic slow motion draws dear steps slowly and changes nothing in the world', { skip, timeout: 240_000 }, async () => {
  const cp = new Checkpoints(3, 'rubble slow motion');
  const page = await openPage(`rubble.html?stepped=1&pieces=${PIECES}`, { width: 800, height: 600 });
  try {
    for (const end = Date.now() + 90_000; (await page.run(`document.documentElement?.dataset.ready`)) !== '1'; ) {
      assert.ok(Date.now() < end, 'the page did not start');
      await new Promise((ok) => setTimeout(ok, 200));
    }
    cp.next('ready');
    const stats = (): Promise<{ steps: number; shown: number; speed: number }> => page.run('rubble.stats()');
    const live = (frames: number): Promise<unknown> => page.run(`(async () => { for (let i = 0; i < ${frames}; i++) await liveRubble(1000 / 60); })()`, 90_000);
    // Half a second of steps that each cost 35 ms, played back as a 60 Hz page would live them.
    await page.run(`replayRubble(new Array(30).fill(35)), document.getElementById('blast').click()`);
    const from = await stats();
    await live(40);
    const slow = await stats();
    assert.ok(slow.speed < 0.7 && slow.speed > 0.3, `drawn at ${slow.speed}`);
    assert.ok(slow.shown <= slow.steps && slow.steps - slow.shown <= 4, `${slow.steps} run, ${slow.shown} drawn`);
    await live(140);
    const after = await stats();
    assert.ok(after.speed > 0.97, `back to ${after.speed}`);
    cp.next('slowed and back');

    const w = new World(await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
    const scene = rubbleScene(PIECES);
    for (let k = 0; k < after.steps; k++) {
      const b = k === 0 ? scene.setup : new CommandBatch();
      if (k === from.steps) b.blast(0, 0.3, 0, RUBBLE_BLAST_KG, RUBBLE_BLAST_REACH);
      assert.equal(w.apply(b).rejected, 0);
      w.step();
    }
    assert.equal(await page.run('rubble.hash()'), String(w.stateHash));
    w.free();
    cp.next('same hash as Node');
  } finally {
    await page.close();
  }
});

test('picking solid rocks lays the same field out again, and the blast throws them as in Node', { skip, timeout: 240_000 }, async () => {
  const cp = new Checkpoints(3, 'rubble solid rocks');
  const page = await openPage(`rubble.html?stepped=1&pieces=${PIECES}`, { width: 800, height: 600 });
  try {
    const until = async (what: string, why: string): Promise<void> => {
      for (const end = Date.now() + 90_000; (await page.run(what)) !== true; ) {
        assert.ok(Date.now() < end, why);
        await new Promise((ok) => setTimeout(ok, 200));
      }
    };
    await until(`document.documentElement?.dataset.ready === '1'`, 'the page did not start');
    cp.next('ready');
    await page.run(`(() => { const s = document.getElementById('rocks'); s.value = 'solid'; s.dispatchEvent(new Event('change')); })()`);
    await until(`!document.getElementById('blast').disabled`, 'the solid field was not laid out');
    const stats = (): Promise<{ steps: number }> => page.run('rubble.stats()');
    const from = (await stats()).steps;
    await page.run(`document.getElementById('blast').click()`);
    await page.run(`(async () => { for (let i = 0; i < 15; i++) await stepRubble(4000 / 60); })()`, 90_000);
    const steps = (await stats()).steps;
    assert.doesNotMatch(await page.run(`document.getElementById('hint').textContent`), /stopped/);
    cp.next('blown');

    const w = new World(await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
    const scene = rubbleScene(PIECES, RUBBLE_LOOSE, 'solid');
    const rocks = scene.pieces.filter((p) => p.solid !== undefined).map((p) => p.solid!.body);
    assert.equal(rocks.length, rubbleScene(PIECES).pieces.filter((p) => p.rock).length);
    let before: Float64Array = new Float64Array(0);
    for (let k = 0; k < steps; k++) {
      const b = k === 0 ? scene.setup : new CommandBatch();
      if (k === from) { b.blast(0, 0.3, 0, RUBBLE_BLAST_KG, RUBBLE_BLAST_REACH); before = w.bodies().centre; }
      assert.equal(w.apply(b).rejected, 0);
      w.step();
    }
    assert.equal(await page.run('rubble.hash()'), String(w.stateHash));
    const now = w.bodies().centre;
    const thrown = rocks.filter((r) => Math.hypot(now[3 * r]! - before[3 * r]!, now[3 * r + 2]! - before[3 * r + 2]!) > 0.2).length;
    assert.ok(thrown > 5, `the blast threw ${thrown} rocks`);
    w.free();
    cp.next('same hash as Node');
  } finally {
    await page.close();
  }
});
