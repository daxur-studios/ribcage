// Plan 040, phase 40.4: a high coast with rest in flight, once landed on the engine and once not.
// Recorded frame by frame (`?stepped=1`), so it can share the machine.
import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5199', route = '/web/planet.html?stepped=1&scene=';
const lines = {
  launch: 'This hopper climbs off a tiny planet with its engine at full. Orange beams are fully simulated, flexing and breakable.',
  rest: 'Engine off. With nothing loading it, the hopper rests. Green beams are rigid, and the solver does four passes a step instead of nineteen.',
  coast: 'Now the coast runs four times faster. In an earlier browser timing, a resting hopper cost eighteen times less per step.',
  burn: 'The landing burn wakes it, so it is flexing again well before the ground. It touches down at two metres a second, with nothing broken.',
  hit: 'Same climb, but no landing burn. It stays resting all the way down, and wakes the moment it touches.',
  end: 'Then it breaks like any other crash. Resting only changes what happens while nothing is touching or pushing it.',
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepPlanet?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: base + '/web/planet.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/planet-coast/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(route + 'coast-land&speed=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const speed = v => page.selectOption('#speed', v);
    const until = step => video.advanceUntil(() => page.evaluate(n => Number(document.documentElement.dataset.step) >= n, step), { maxFrames: 2000, timeoutMs: 600_000 });
    await video.segment('launch', async () => { await until(300); });
    await video.segment('rest', async () => { await until(700); });
    await video.segment('coast', async () => { await speed('4'); await until(2300); await speed('2'); });
    await video.segment('burn', async () => { await speed('2'); await until(2900); await speed('1'); await until(3260); });
    await video.segment('hit', async () => {
      await page.goto(route + 'coast-hit&speed=1&skip=2650');
      await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
      await until(2955);
    });
    await video.segment('end', async () => {});
  },
});
