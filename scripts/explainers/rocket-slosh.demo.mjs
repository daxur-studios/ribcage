import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5243';
let frame = 0;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5243'],
    url: baseURL + '/web/rocket-slosh.html', reuseExistingServer: false,
  },
  segments: ['load', 'slew', 'stop', 'drift', 'control'].map(id => ({
    id, audio: '../../artifacts/videos/rocket-slosh/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/rocket-slosh.html?stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  },
  stepFrame(page, ms) {
    advance(ms);
    return page.evaluate(i => window.sloshShot(i), frame);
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
    async function gap(expected) {
      const value = await page.locator('#gap').innerText();
      if (value !== expected) throw Error('Unexpected pointing gap ' + value);
    }
    await video.segment('load', async () => {
      await video.hold(1800);
      await move(70, 5400);
      await gap('0.00°');
    });
    await video.segment('slew', async () => {
      await move(105, 3100);
      await move(143, 3400);
    });
    await video.segment('stop', async () => {
      await move(179, 3200);
      await gap('2.30°');
      await video.hold(3600);
    });
    await video.segment('drift', async () => {
      await move(479, 7100);
      await gap('0.78°');
    });
    await video.segment('control', async () => {
      await page.click('button[data-mode=turn]');
      frame = 0;
      await move(179, 5400);
      await gap('0.17°');
      await video.hold(2200);
    });
  },
});
