import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5203';
const segments = [
  ['intro', 'This base hangs from six gas cells. Every cell, mount and deck beam can break.'],
  ['cell', 'A plane hits a cell. The fabric tears, the gas rushes out, and the lift goes with it. The wreck then damages the cell behind.'],
  ['mount', 'This time it hits the mounts. The cells stay full, but nothing ties them to the deck. They fly away, and the base sinks.'],
  ['deck', 'Hit the deck itself, and it snaps. Each half hangs from the cells it still has.'],
  ['venus', 'Now hydrogen, on Venus. It leaks, but there is no oxygen outside, so it cannot burn.'],
  ['earth', 'The same crash on Earth. Here the hydrogen catches fire, and the flames eat through the fabric.'],
];
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate((t) => window.stepCrash?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5203'],
    url: base + '/web/balloon-crash.html',
    reuseExistingServer: false,
  },
  segments: segments.map(([id, text]) => ({ id, audio: `../../artifacts/videos/balloon-crash/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto('/web/balloon-crash.html?stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const tap = (q) => page.evaluate((s) => document.querySelector(s).click(), q);
    const wait = async (seconds) => {
      let frames = 0;
      await video.advanceUntil(() => ++frames > seconds * 24, { maxFrames: seconds * 24 + 48, timeoutMs: 600_000 });
    };
    /** Full speed in, quarter speed through the hit, then full speed again. */
    const crash = async (slowFor, after) => {
      await tap('#go');
      await wait(0.75);
      await tap('#slow');
      await wait(slowFor);
      await tap('#slow');
      await wait(after);
    };
    await video.segment('intro', async () => { await wait(4); });
    await video.segment('cell', async () => { await crash(5, 3); });
    await video.segment('mount', async () => { await tap('[data-v=mount]'); await crash(4, 3.5); });
    await video.segment('deck', async () => { await tap('[data-v=deck]'); await crash(3, 3); });
    await video.segment('venus', async () => { await tap('[data-v=cell]'); await tap('[data-v=hydrogen]'); await crash(4, 2); });
    await video.segment('earth', async () => { await tap('[data-v=earth]'); await crash(4, 3); });
  },
});
