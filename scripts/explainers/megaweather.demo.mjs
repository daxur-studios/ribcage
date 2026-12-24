import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5206';
const lines = {
  bridge: "Wind and water now push on the megastructures. This is the two kilometre bridge, in a hurricane at eighty metres a second, over a sixty metre flood. It sways, and it holds.",
  break: "Now two hundred and twenty metres a second, beyond any storm on Earth. That is over seven times the force, and the bridge tears apart.",
  tower: "The same wind on the one point six kilometre tower. It leans, its steel gives way, and it comes down.",
  walker: "The walker is heavy, and shows the wind little. It keeps walking through the hurricane and the flood.",
  spin: "The spin launcher is the weak one. Its thin casing faces the wind like a sail, and folds.",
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
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5206'],
    url: base + '/web/megabridge.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/megaweather/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page, 'megabridge'); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const frames = n => { let i = 0; return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    await video.segment('bridge', async () => { await press('Flood'); await press('Hurricane'); await frames(300); });
    await video.segment('break', async () => { await press('Extreme wind'); await frames(500); });
    await open(page, 'tower');
    await video.segment('tower', async () => { await press('2×'); await press('Extreme wind'); await frames(620); });
    await open(page, 'walker');
    await video.segment('walker', async () => { await press('Flood'); await press('Hurricane'); await press('Walk'); await frames(260); });
    await open(page, 'spin');
    await video.segment('spin', async () => { await press('Hurricane'); await frames(300); });
  },
});
