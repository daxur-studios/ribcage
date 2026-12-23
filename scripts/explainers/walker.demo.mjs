import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5203', route = '/web/walker.html?stepped=1';
const lines = {
  walking: 'The sky crane walker now carries a load, with a counterweight behind. Only its hinges are driven as it walks over the street, shown here at eight times speed.',
  cut: 'First, cut one leg below the knee. It comes down on the houses, which are built of beams too.',
  blast: 'Next, a very large charge at the same knee, about three hundred kilotons. The legs are heavy steel, so nothing small breaks them.',
  overload: 'Last, standing still, we keep adding weight to the hook until the whole walker tips forward.',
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
    const frames = n => { let i = 0; return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    await video.segment('walking', async () => { await press('8×'); await press('Walk'); await frames(150); });
    await video.segment('cut', async () => { await press('Start again'); await press('4×'); await press('Walk'); await frames(110); await press('Cut a leg'); await frames(230); });
    await video.segment('blast', async () => { await press('Start again'); await press('Walk'); await frames(60); await press('Blast a knee'); await frames(230); });
    await video.segment('overload', async () => { await press('Start again'); await press('8×'); await press('Overload crane'); await frames(300); });
  },
});
