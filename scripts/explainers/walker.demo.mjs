import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5203', route = '/web/walker.html?stepped=1';
const lines = {
  standing: 'This is a first look at the sky crane walker. It is two hundred and ten metres high, on four legs, made of the same beams as the other megastructures.',
  walking: 'Now it walks. Only the hinges are driven. It leans its weight clear, lifts one foot, sets it down ahead, and goes on to the next. This is eight times real speed.',
  low: 'It is slow on purpose. When I rushed it, the feet skidded and it twisted round. Destruction and the crane load come next.',
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepColony?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5203'],
    url: base + '/web/walker.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/walker/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const walked = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /, (\d+) s so far/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    await video.segment('standing', async () => {});
    await video.segment('walking', async () => { await press('8×'); await press('Walk'); await walked(100); });
    await video.segment('low', async () => { await press('Low'); await walked(170); });
  },
});
