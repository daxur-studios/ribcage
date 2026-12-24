import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5209';
const lines = {
  city: "Here are a hundred skyscrapers, from three hundred metres to one point four kilometres tall. While nothing touches them, none of them is being simulated, so the physics costs almost nothing.",
  five: "Now five of the tallest lose the columns on one side. Each one goes into the simulation as real beams, and so does any building that something is about to hit.",
  beams: "With the beams showing, you can see which buildings are live. The rest stay as they were.",
  street: "Next, a whole street goes at once. More than twenty buildings are live here, which is about as much as one processor core can manage.",
};
const open = async (page, name) => {
  await page.goto(`${base}/web/${name}.html?stepped=1`);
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
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5209'],
    url: base + '/web/city.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/city/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page, 'city'); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const frames = n => { let i = 0; return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    await video.segment('city', async () => { await frames(150); });
    await video.segment('five', async () => { await press('Topple five'); await frames(420); });
    await video.segment('beams', async () => { await press('Show beams'); await frames(170); });
    await video.segment('street', async () => { await press('Show beams'); await press('Start again'); await frames(10); await press('Topple a street'); await frames(620); });
  },
});
