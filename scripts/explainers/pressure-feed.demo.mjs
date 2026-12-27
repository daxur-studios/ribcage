import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5217';
let frame = 0;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5217'],
    url: baseURL + '/web/max-q.html', reuseExistingServer: false,
  },
  segments: ['launch', 'flow', 'cutoff', 'shell', 'coast'].map(id => ({
    id, audio: '../../artifacts/videos/pressure-feed/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/max-q.html?feed=1&stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  },
  stepFrame(page, ms) {
    advance(ms);
    return page.evaluate(i => window.launchShot(i, -0.24), frame);
  },
  async run({ page, video }) {
    // Fixed azimuth so camera motion cannot be confused with vehicle roll.
    async function move(to, duration) {
      const from = frame;
      let time = 0;
      advance = ms => {
        time = Math.min(duration, time + ms);
        frame = from + (to - from) * time / duration;
      };
      await video.advanceUntil(() => time >= duration, { maxFrames: 240, timeoutMs: 180000 });
    }
    async function check(expected) {
      const states = await page.locator('.status').allTextContents();
      if (states.join() !== expected) throw Error('Unexpected hull states ' + states);
    }
    const limited = page.locator('article').nth(2);
    await video.segment('launch', async () => {
      await check('Intact,Intact,Intact');
      await move(2.2, 5900);
    });
    await video.segment('flow', async () => {
      await move(6, 4700);
      if (!(await limited.innerText()).includes('Flow restricted')) throw Error('Inlet did not limit flow');
      await move(8.05, 2300);
    });
    await video.segment('cutoff', async () => {
      await move(8.15, 1200);
      if (await limited.locator('.q').innerText() !== '0%') throw Error('Thrust after cutoff');
      await video.hold(3400);
      await move(9.1, 1900);
    });
    await video.segment('shell', async () => {
      await move(11.5, 2800);
      await check('Intact,Yielded,Intact');
      await move(11.8, 4200);
      await check('Intact,Torn,Intact');
    });
    await video.segment('coast', async () => {
      await move(14, 5000);
      await check('Intact,Torn,Intact');
      await video.hold(1300);
    });
  },
});
