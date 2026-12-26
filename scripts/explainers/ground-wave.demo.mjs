import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5199', route = '/web/impacts.html?stepped=1&district=skyline&source=meteor&scale=medium';
const lines = {
  meteor: 'Impact Bay now runs our shared Ground Wave contract. First, a medium meteor strikes the ground: the fast seismic ground wave arrives first to shear foundations, followed by the air shockwave and globally capped rock ejecta.',
  airburst: 'Switch to Airburst. The same meteor detonates thirteen metres above the skyline. The aerial shock ring knocks towers down from above, with no ground crater and no rock ejecta.',
  quake: 'Now switch to Quake over the Villas. With no meteor and no explosion, the exact same Ground Wave sends P and S waves across the ground, shearing masonry foundations from the bottom up.',
  close: 'Earthquakes and tiered meteors now share one deterministic ground-wave layer—moving contact boundaries cleanly while keeping distant parked craft asleep.',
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
      await waitTicks(125);
    });

    await video.segment('airburst', async () => {
      await select('source', 'airburst');
      await play();
      await waitTicks(115);
    });

    await video.segment('quake', async () => {
      await select('district', 'villas');
      await select('source', 'quake');
      await select('scale', 'large');
      await play();
      await waitTicks(110);
    });

    await video.segment('close', async () => {
      await waitTicks(140);
    });
  },
});
