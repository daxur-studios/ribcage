import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5198';
let frame = 0, yaw = -0.45;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5198'],
    url: baseURL + '/web/tanks.html', reuseExistingServer: false,
  },
  segments: ['start', 'weak', 'sealed', 'vent', 'release', 'limits'].map(id => ({
    id, audio: '../../artifacts/videos/tanks/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/tanks.html?stepped=1&stock=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  stepFrame(page, ms) {
    advance(ms);
    return page.evaluate(([i, a]) => window.tankShot(i, a), [frame, yaw]);
  },
  async run({ page, video }) {
    // Scrub the same fixed-step recording as the slider. Only the view and
    // replay speed change. Hold briefly on both first openings.
    async function move(to, angle, duration) {
      const from = frame, start = yaw;
      let time = 0;
      advance = ms => {
        time = Math.min(duration, time + ms);
        frame = Math.round(from + (to - from) * time / duration);
        yaw = start + (angle - start) * time / duration;
      };
      await video.advanceUntil(() => time >= duration, { maxFrames: 180, timeoutMs: 180000 });
    }
    await video.segment('start', () => move(7, -1.04, 4100));
    await video.segment('weak', async () => {
      await move(11, -1.36, 2500);
      await video.hold(1200);
      await move(17, -1.59, 2700);
      if (!(await page.locator('.status').last().innerText()).includes('2.03')) throw Error('Missing early tear');
    });
    await video.segment('sealed', async () => {
      await move(23, -1.18, 2600);
      await video.hold(1200);
      await move(27, -0.9, 2600);
      if (!(await page.locator('.status').first().innerText()).includes('3.15')) throw Error('Missing sealed tear');
    });
    await video.segment('vent', async () => {
      await move(30, -1.31, 1800);
      await move(44, -1.65, 3300);
    });
    await video.segment('release', async () => {
      await move(60, -1.12, 2100);
      await move(120, -1.25, 2900);
      if (await page.locator('#outside').innerText() !== '1.00 bar' ||
          await page.locator('.legend .red').nth(1).innerText() !== '0 broken') throw Error('Unloading mismatch');
    });
    await video.segment('limits', async () => {
      await video.click(page.locator('#beams'));
      await move(120, -0.27, 5100);
    });
  },
});
