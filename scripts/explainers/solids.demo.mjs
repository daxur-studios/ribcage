import { fileURLToPath } from 'node:url';
import short from './shorts/solids.mjs';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5203', route = '/web/solids.html?stepped=1';
const DONE = () => document.getElementById('play').textContent === 'Replay';
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 760 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate((t) => window.stepSolids?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5203'],
    url: base + '/web/solids.html',
    reuseExistingServer: false,
  },
  segments: short.segments.map(([id, text]) => ({ id, audio: `../../artifacts/videos/solids/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const click = (id) => video.click(page.locator('#' + id));
    const done = () => video.advanceUntil(() => page.evaluate(DONE), { maxFrames: 400, timeoutMs: 300_000 });
    const torn = () => page.locator('#numbers div:nth-child(2) dd').textContent();
    await video.segment('fly', async () => { await click('play'); });
    await video.segment('rock', async () => {
      await click('rock');
      await click('play');
      await done();
      if (await torn() !== 'right') throw Error('The right wing should come off, not: ' + await torn());
    });
    await video.segment('lattice', async () => { await click('lattice'); await click('play'); await done(); });
    await video.segment('chain', async () => { await click('chain'); await click('play'); });
    await video.segment('end', async () => {});
  },
});
