import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5241';
let frame = 0;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5241'],
    url: baseURL + '/web/rocket-settling.html', reuseExistingServer: false,
  },
  segments: ['coast', 'brake', 'settle', 'ignition', 'retry', 'quiet'].map(id => ({
    id, audio: '../../artifacts/videos/rocket-settling/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/rocket-settling.html?stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
    await page.check('#retry');
  },
  stepFrame(page, ms) {
    advance(ms);
    return page.evaluate(i => window.settlingShot(i), frame);
  },
  async run({ page, video }) {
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
      const states = await page.locator('article b').allTextContents();
      if (states.join() !== expected) throw Error('Unexpected engine states ' + states);
    }
    await video.segment('coast', async () => {
      await check('Main burn,Main burn,Main burn');
      await move(115, 5700);
      await check('Coasting,Coasting,Coasting');
    });
    await video.segment('brake', async () => {
      await move(158, 2300);
      await check('Braking,Braking,Braking');
      await move(327, 4100);
    });
    await video.segment('settle', async () => {
      await move(367, 2200);
      await check('Coasting,Settling,Settling');
      await move(478, 4600);
    });
    await video.segment('ignition', async () => {
      await move(492, 1400);
      await check('Start failed,Start failed,Restarted');
      await video.hold(2800);
      await move(531, 2300);
      if (await page.locator('article small').nth(1).innerText() !== 'Pickup wet') throw Error('Still dry');
      await check('Start failed,Start failed,Restarted');
    });
    await video.segment('retry', async () => {
      await video.hold(1600);
      await move(599, 3200);
      await check('Start failed,Restarted,Restarted');
      await video.hold(1300);
    });
    await video.segment('quiet', async () => {
      await page.uncheck('#reverse');
      frame = 0;
      await move(468, 4100);
      await move(585, 2100);
      await check('Restarted,Restarted,Restarted');
      await video.hold(1200);
    });
  },
});
