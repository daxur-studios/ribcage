import { fileURLToPath } from 'node:url';
import short from './shorts/sky-base.mjs';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5203';
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate((t) => window.stepSky?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5203'],
    url: base + '/web/sky-base.html',
    reuseExistingServer: false,
  },
  segments: short.segments.map(([id, text]) => ({ id, audio: `../../artifacts/videos/sky-base/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto('/web/sky-base.html?stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const mode = (id) => video.click(page.locator(`#modes button[data-mode="${id}"]`));
    const wind = (v) => page.evaluate((n) => { const s = document.getElementById('speed'); s.value = String(n); s.dispatchEvent(new Event('input')); }, v);
    const wait = async (seconds) => {
      let frames = 0;
      await video.advanceUntil(() => ++frames > seconds * 24, { maxFrames: seconds * 24 + 48, timeoutMs: 600_000 });
    };
    await video.segment('drift', async () => { await wind(12); await wait(5); });
    await video.segment('zone', async () => { await mode('zone'); await wait(8); });
    await video.segment('hold', async () => { await mode('hold'); await wait(4); await wind(20); await wait(4); });
    await video.segment('drop', async () => { await wind(8); await mode('anchor'); await wait(9); });
    await video.segment('storm', async () => { await wind(15); await wait(6); await wind(24); await wait(6); });
    await video.segment('free', async () => { await mode('drift'); await wait(6); });
  },
});
