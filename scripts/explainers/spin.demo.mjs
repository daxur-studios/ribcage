import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5204', route = '/web/spin.html?stepped=1';
const lines = {
  launch: "This is a spin launcher. A motor on one hinge swings a hundred and fifty metre arm up to speed, and it lets the payload go through a gap in the casing, at over three hundred metres a second.",
  early: "Let go a third of a turn early, and the payload smashes into the casing, breaks up, and comes down only half a kilometre away.",
  cut: "Cut the arm near the hub at full speed, and the loose arm thrashes round inside the casing.",
  over: "Drive it past its limit. At about one and a half times launch speed, the payload end tears off.",
  blast: "Last, a charge of about three hundred kilotons beside one frame. The frames are heavy and stay up. The casing does not.",
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepColony?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5204'],
    url: base + '/web/spin.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/spin/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const frames = n => { let i = 0; return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    // Each take starts at launch speed: 110 frames at eight times speed is over 36 s of spinning up.
    const take = async name => { await press('Start again'); await press('8×'); await frames(110); await press(name); };
    await video.segment('launch', async () => { await press('8×'); await frames(110); await press('1×'); await press('Launch'); await frames(70); await press('Far'); await frames(120); });
    await video.segment('early', async () => { await press('Whole'); await take('Let go early'); await press('1×'); await frames(150); });
    await video.segment('cut', async () => { await take('Cut the arm'); await press('1×'); await frames(200); });
    await video.segment('over', async () => { await take('Overspeed'); await frames(100); });
    await video.segment('blast', async () => { await take('Set off a charge'); await press('1×'); await frames(200); });
  },
});
