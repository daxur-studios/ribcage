import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5198';
let frame = 0;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5198'],
    url: baseURL + '/web/max-q.html', reuseExistingServer: false,
  },
  segments: ['fuel', 'supply', 'yield', 'tear', 'peak'].map(id => ({
    id, audio: '../../artifacts/videos/fuel-pressure/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/max-q.html?fuel=1&stepped=1');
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
    await video.segment('fuel', async () => {
      await check('Intact,Intact,Intact');
      await move(5, 6700);
    });
    await video.segment('supply', async () => {
      await move(8.9, 6100);
      await check('Intact,Intact,Intact');
      if (!(await page.locator('.note').nth(2).innerText()).includes('0.0 kg left')) throw Error('Still feeding gas');
    });
    await video.segment('yield', async () => {
      await move(10, 3100);
      await check('Intact,Yielded,Intact');
      await video.hold(2100);
      await move(11.55, 2500);
    });
    await video.segment('tear', async () => {
      await move(11.8, 4800);
      await check('Intact,Torn,Intact');
      await move(14, 1900);
    });
    await video.segment('peak', async () => {
      await move(33.78, 5100);
      const q = await page.locator('.stats .q').allTextContents();
      if (q[0] !== '66.5 kPa' || q[2] !== q[0]) throw Error('Unexpected air load ' + q);
      await video.hold(1300);
      await move(45, 2000);
      await check('Intact,Torn,Intact');
      await video.hold(800);
    });
  },
});
