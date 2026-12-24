import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5207';
const lines = {
  hurricane: "The tower's glass is now part of the physics. Each panel holds the wind out until the pressure is too much for it. In a hurricane, at eighty metres a second, the corners go first, because the wind sucks hardest there.",
  violent: "Now a hundred and sixty metres a second. The windward glass blows in, the wind gets inside, and it pushes the other sides out. With its glass gone, the bare frame catches far less wind, so the tower stands.",
  windproof: "Here is the same tower in the same wind, with glass the wind cannot break. Every panel holds, so the frame has to take the full push. Its steel gives way, and the whole tower goes over.",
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
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5207'],
    url: base + '/web/tower.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/cladding/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page, 'tower'); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const frames = n => { let i = 0; return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    // Round to the side, so the wind blows across the picture.
    const side = async () => { await page.mouse.move(800, 300); await page.mouse.down(); await page.mouse.move(600, 300, { steps: 5 }); await page.mouse.up(); await frames(2); };
    await video.segment('hurricane', async () => { await side(); await press('Hurricane'); await frames(340); });
    await video.segment('violent', async () => { await press('Violent wind'); await frames(460); });
    await open(page, 'tower');
    await video.segment('windproof', async () => { await press('Windproof glass'); await side(); await press('2×'); await press('Violent wind'); await frames(620); });
  },
});
