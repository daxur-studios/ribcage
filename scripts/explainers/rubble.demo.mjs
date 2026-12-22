// The Rubble field page (Plan 038, phase 38.5): the field asleep, a drive through it, a crash, a blast,
// and the wreckage cleared by policy. Stepped: the recorder draws every frame, and the page waits for
// the physics, so the film runs at full speed even where the live page would slow down.
import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const { SHORTS } = await import('./run.mjs');
const base = 'http://127.0.0.1:5199', route = '/web/rubble.html?stepped=1';
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 30,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepRubble?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: base + '/web/rubble.html',
    reuseExistingServer: false,
  },
  segments: SHORTS.rubble.segments.map(([id, text]) => ({ id, audio: `../../artifacts/videos/rubble/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180_000 });
  },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const until = (test, arg) => video.advanceUntil(() => page.evaluate(test, arg), { maxFrames: 900, timeoutMs: 600_000 });
    /** Lets the scene run on for `n` steps of physics. */
    const run = async n => { const from = await page.evaluate(() => window.rubble.stats().steps); await until(to => window.rubble.stats().steps >= to, from + n); };
    await video.segment('field', async () => {});
    await video.segment('drive', async () => {
      await page.keyboard.down('ArrowUp');
      await run(420);
      await page.keyboard.up('ArrowUp');
      await run(60);
    });
    await video.segment('crash', async () => { await press('Crash two rovers'); await run(240); });
    await video.segment('blast', async () => { await press('Blast'); await run(300); });
    await video.segment('clear', async () => {
      await page.locator('#policy').selectOption('cap');
      await run(150);
    });
  },
});
