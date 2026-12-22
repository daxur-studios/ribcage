import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5198', route = '/web/colony.html?stepped=1&wreck=';
const lines = {
  before: 'This is how the crash used to end. The pieces fell straight through each other, and left a flat mat with hard edges.',
  crash: 'Now the hull lands on itself. With the dust and plating hidden, you can see the upper beams come down on the wreckage underneath.',
  settle: 'Pieces that stop moving leave the physics and become ground, with the same mass. So the crash gets cheaper as it settles, instead of staying expensive.',
  ground: 'From the ground, the edge is now a bank of rubble. Anything that lands later lands on top of it.',
  end: 'The rubble heights are real ground. The small lumps, loose plates and dust are only drawn.',
};
const open = async (page, wreck) => {
  await page.goto(base + route + wreck);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await page.evaluate(() => document.getElementById('drop').click());
};
/** Runs the crash on without filming it. */
const skip = async (page, seconds) => { for (let s = 0; s < seconds; s++) await page.evaluate(() => { for (let k = 0; k < 15; k++) window.stepColony(1000 / 15); }); };
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepColony?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5198'],
    url: base + '/web/colony.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/wreckage/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page, 'plain'); await skip(page, 100); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const since = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /, (\d+) s ago/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    await video.segment('before', async () => {});
    await open(page, 'both');
    await skip(page, 9);
    await video.segment('crash', async () => { await since(5); await press('Show beams'); await since(24); });
    await video.segment('settle', async () => { await press('Show beams'); await press('4×'); await since(95); });
    await video.segment('ground', async () => { await press('1×'); await press('From the ground'); });
    await video.segment('end', async () => { await press('Whole'); });
  },
});
