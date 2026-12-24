import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5203', route = '/web/solids.html?stepped=1';
const DONE = () => document.getElementById('play').textContent === 'Replay';
// The words of shorts/solids.mjs: a take copies this file alone, so it cannot import them.
const lines = {
  fly: 'The white parts of this plane are now one solid piece. They never bend. The amber wings are still live beams, and the tips move by more than ten centimetres as it turns.',
  rock: 'Here it clips a rock at seventy metres a second, shown ten times slower. The right wing tears off. The solid fuselage glances away without a dent.',
  lattice: 'This is the same crash with the old plane, made only of beams. Here the body breaks up too, and both wings come off.',
  chain: 'And here a soft link hangs between two solid ones. The swing passes through all three, and nothing breaks.',
  end: 'Solid parts never crumple or snap. So use them for the parts that should stay whole, and keep beams for the parts that should bend and break.',
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 760 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate((t) => window.stepSolids?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5203'],
    url: base + '/web/solids.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/solids/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const click = (id) => video.click(page.locator('#' + id));
    const done = () => video.advanceUntil(() => page.evaluate(DONE), { maxFrames: 400, timeoutMs: 300_000 });
    const torn = () => page.locator('#numbers div:nth-child(2) dd').textContent();
    await video.segment('fly', async () => { await click('play'); });
    await video.segment('rock', async () => {
      await click('rock');
      await click('play');
      await done();
      if (await torn() !== 'right') throw Error('The right wing should come off, not: ' + await torn());
    });
    await video.segment('lattice', async () => { await click('lattice'); await click('play'); await done(); });
    await video.segment('chain', async () => { await click('chain'); await click('play'); });
    await video.segment('end', async () => {});
  },
});
