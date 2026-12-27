import { fileURLToPath } from 'node:url';
import short from './shorts/liner.mjs';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5216';
const open = async page => {
  await page.goto(`${base}/web/liner.html?stepped=1`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepColony?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5216'],
    url: base + '/web/liner.html',
    reuseExistingServer: false,
  },
  segments: short.segments.map(([id, text]) => ({ id, audio: `../../artifacts/videos/liner/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const seconds = s => { let i = 0; const n = Math.round(s * 24); return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    await video.segment('afloat', async () => { await seconds(4); });
    await video.segment('hit', async () => { await press('Hit the iceberg'); await press('Bow'); await seconds(9); });
    await video.segment('sink', async () => { await press('Whole'); await seconds(5); });
    await video.segment('below', async () => { await press('Under water'); await seconds(13); });
    await open(page);
    await video.segment('strong', async () => { await press('Hit it, stronger hull'); await seconds(17); });
    await open(page);
    await video.segment('ram', async () => { await press('Ram it head-on'); await seconds(11); });
    await video.segment('back', async () => { await press('Under water'); await seconds(9); });
    await video.segment('end', async () => { await press('Whole'); await seconds(3); });
  },
});
