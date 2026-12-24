import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5207';
const lines = {
  hurricane: "The tower's glass is much stronger now. In a hurricane, at eighty metres a second, every panel holds, and the frame carries the push.",
  violent: "Now a hundred and sixty metres a second. The glass goes in small patches, starting near the corners, where the wind sucks hardest. Most of the glass stays on, so the wind keeps its full grip on the building.",
  fall: "That push is more than the steel can take. The columns give way, and the tower goes over as a building, with much of its glass still on it.",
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
    const zoom = async by => { await page.mouse.move(640, 300); await page.mouse.wheel(0, by); await frames(2); };
    await video.segment('hurricane', async () => { await side(); await press('Hurricane'); await frames(230); });
    await video.segment('violent', async () => { await press('Violent wind'); await zoom(-500); await press('2×'); await frames(400); });
    await video.segment('fall', async () => { await zoom(500); await frames(400); });
  },
});
