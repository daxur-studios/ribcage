import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5205', route = '/web/driver.html?stepped=1';
const lines = {
  launch: "This is a mass driver. Coils push a two hundred tonne sled down two kilometres of track, and it leaves the raised tip at about four hundred and seventy metres a second.",
  over: "Now far more thrust than the curve was built to turn. The sled shakes itself apart, and takes pieces of the track with it.",
  cut: "Cut a two hundred metre span out of the track ahead. The sled hits what is left, and breaks up.",
  blast: "Last, a charge at the foot of one pylon. The track comes down, and the sled never reaches the tip.",
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepColony?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5205'],
    url: base + '/web/driver.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/driver/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const frames = n => { let i = 0; return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    // A trap is shown from the whole view first, then from beside the sled.
    const take = async name => { await press('Start again'); await press(name); };
    const trap = async name => { await press('Whole'); await take(name); await frames(70); await press('Follow'); await frames(230); };
    await video.segment('launch', async () => { await press('Launch'); await frames(280); });
    await video.segment('over', async () => { await take('Overspeed'); await frames(220); });
    await video.segment('cut', async () => { await trap('Cut the track'); });
    await video.segment('blast', async () => { await trap('Set off a charge'); });
  },
});
