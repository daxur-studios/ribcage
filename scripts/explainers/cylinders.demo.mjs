import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5199';
let frame = 0, yaw = 0.12;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: baseURL + '/web/tanks.html', reuseExistingServer: false,
  },
  segments: ['frames', 'load', 'wall', 'fold', 'release'].map(id => ({
    id, audio: '../../artifacts/videos/cylinders/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/tanks.html?cylinders=1&stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  stepFrame(page, ms) {
    advance(ms);
    return page.evaluate(([i, a]) => window.tankShot(i, a), [frame, yaw]);
  },
  async run({ page, video }) {
    // Scrub the same fixed-step recording as the slider. Only the view and
    // replay speed change.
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
    async function spans(expected) {
      const values = await page.locator('.stats span:last-child b').allInnerTexts();
      if (values.join() !== expected) throw Error('Unexpected spans ' + values);
    }
    await video.segment('frames', async () => {
      await spans('3.00 m,3.00 m,3.00 m');
      await video.hold(5100);
    });
    await video.segment('load', async () => {
      await move(18, 0.12, 3600);
      await move(29, 0.12, 2800);
      await spans('2.99 m,2.00 m,1.87 m');
      await video.hold(900);
    });
    await video.segment('wall', async () => {
      await video.click(page.locator('#focus'));
      await move(29, -1.35, 4700);
    });
    await video.segment('fold', async () => {
      await move(33, -2.45, 3200);
      await video.click(page.locator('#focus'));
      await move(33, -3.02, 2100);
    });
    await video.segment('release', async () => {
      await move(60, -3.02, 3400);
      await move(120, -3.02, 2300);
      await spans('3.00 m,2.64 m,2.73 m');
      await video.hold(1000);
    });
  },
});
