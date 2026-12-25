import { fileURLToPath } from 'node:url';
import short from './shorts/spill.mjs';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5198', route = '/web/spill.html?stepped=1';
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepSpill?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5198'],
    url: base + '/web/spill.html',
    reuseExistingServer: false,
  },
  segments: short.segments.map(([id, text]) => ({ id, audio: `../../artifacts/videos/spill/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const until = (id, n) => video.advanceUntil(() => page.evaluate(([i, k]) => parseInt(document.getElementById(i).textContent.replace(/,/g, '')) >= k, [id, n]), { maxFrames: 1500, timeoutMs: 600_000 });
    const since = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /, (\d+) s ago/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    await video.segment('inside', async () => { await press('Inside'); });
    await video.segment('spin', async () => { await press('Whole'); await press('Spin it apart'); await until('broken', 40); });
    await video.segment('torn', async () => { await press('Close'); await until('flying', 45); });
    await video.segment('cloud', async () => { await press('Whole'); await press('4×'); await until('flying', 84); });
    await video.segment('fall', async () => { await press('1×'); await press('Over the Moon'); await press('Drop it'); await since(1); });
    await video.segment('crash', async () => { await press('From the ground'); await since(14); await press('4×'); await since(35); });
    await video.segment('lake', async () => { await press('Above'); await since(110); });
    await video.segment('end', async () => { await press('1×'); });
  },
});
