import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5199', route = '/web/impacts.html?stepped=1&district=skyline&source=meteor&scale=medium';
const lines = {
  meteor: 'Stage 3 adds tiered meteor dynamics on top of our shared Ground Wave and new Shared Air blast wind. First, a medium meteor leaves a luminous plasma trail, a scorched crater, a seismic ring, and directional ejecta.',
  airburst: 'Switch to Airburst. The meteor detonates thirteen metres above the skyline, delivering an aerial shock front and strong outward wind with no ground crater and no rock ejecta.',
  quake: 'Switch to Quake over the Villas. With no meteor and no explosion, the shared Ground Wave sends continuous P and S waves across the ground to shear masonry foundations.',
  large: 'Finally, a Large meteor over the Villas carves a wide molten crater floor that slowly cools, while Shared Air drives an inward dust rush, rising mushroom column, and delayed fiery fallout.',
};

export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepImpacts?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: base + '/web/impacts.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({
    id,
    audio: `../../artifacts/videos/explainers/ground-wave/audio/${id}.wav`,
    narration: text,
    caption: text,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const select = (id, val) => page.selectOption(`#${id}`, val);
    const play = () => video.click(page.locator('#go'));
    const waitTicks = n => video.advanceUntil(
      () => page.evaluate(target => Number(document.querySelector('canvas')?.dataset.tick ?? '0') >= target, n),
      { maxFrames: 260, timeoutMs: 300_000 },
    );

    await video.segment('meteor', async () => {
      await play();
      await waitTicks(115);
    });

    await video.segment('airburst', async () => {
      await select('source', 'airburst');
      await play();
      await waitTicks(105);
    });

    await video.segment('quake', async () => {
      await select('district', 'villas');
      await select('source', 'quake');
      await select('scale', 'large');
      await play();
      await waitTicks(105);
    });

    await video.segment('large', async () => {
      await select('source', 'meteor');
      await select('scale', 'large');
      await play();
      await waitTicks(155);
    });
  },
});
