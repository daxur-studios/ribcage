import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5199';
let frame = 0, yaw = -0.24;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: baseURL + '/web/max-q.html', reuseExistingServer: false,
  },
  segments: ['launch', 'vent', 'peak', 'shear', 'fold', 'save'].map(id => ({
    id, audio: '../../artifacts/videos/max-q/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/max-q.html?stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  },
  stepFrame(page, ms) {
    advance(ms);
    return page.evaluate(([i, a]) => window.launchShot(i, a), [frame, yaw]);
  },
  async run({ page, video }) {
    // Scrub the same fixed-step recording as the slider. Only the view and
    // replay speed change.
    async function move(to, angle, duration) {
      const from = frame, start = yaw;
      let time = 0;
      advance = ms => {
        time = Math.min(duration, time + ms);
        frame = from + (to - from) * time / duration;
        yaw = start + (angle - start) * time / duration;
      };
      await video.advanceUntil(() => time >= duration, { maxFrames: 240, timeoutMs: 180000 });
    }
    async function check(expected) {
      const states = await page.locator('.status').allTextContents();
      if (states.join() !== expected) throw Error('Unexpected hull states ' + states);
    }
    await video.segment('launch', async () => {
      await check('Intact,Intact,Intact');
      await move(28, -0.24, 6200);
    });
    await video.segment('vent', async () => {
      await move(32.7, -0.24, 5700);
      await check('Intact,Yielded,Intact');
    });
    await video.segment('peak', async () => {
      await move(33.78, -0.24, 3500);
      await check('Intact,Yielded,Yielded');
      const values = await page.locator('.stats .q').allTextContents();
      if (values[0] !== '66.5 kPa' || values[1] !== values[0]) throw Error('Unexpected Q ' + values);
      await video.hold(3700);
    });
    await video.segment('shear', async () => {
      await move(34.3, -0.24, 2200);
      await move(35, -0.7, 3100);
    });
    await video.segment('fold', async () => {
      await move(35.33, -0.24, 3800);
      await check('Intact,Torn,Yielded');
      await move(35.85, 0.46, 3200);
      await check('Intact,Torn,Torn');
      await video.hold(750);
    });
    await video.segment('save', async () => {
      await video.click(page.locator('#rescue'));
      await check('Intact,Torn,Intact');
      frame = 28;
      yaw = -0.24;
      await move(33.78, -0.24, 4100);
      await check('Intact,Yielded,Intact');
      await move(45, -0.24, 3300);
      await check('Intact,Torn,Intact');
      await video.hold(1700);
    });
  },
});
