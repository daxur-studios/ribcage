import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5237';
let frame = 0;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5237'],
    url: baseURL + '/web/fuel-pickup.html', reuseExistingServer: false,
  },
  segments: ['turn', 'switch', 'return', 'brake', 'empty', 'larger'].map(id => ({
    id, audio: '../../artifacts/videos/fuel-pickup/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/fuel-pickup.html?stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
  },
  stepFrame(page, ms) {
    advance(ms);
    return page.evaluate(i => window.pickupShot(i), frame);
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
      if (states.join() !== expected) throw Error('Unexpected pickup states ' + states);
    }
    await video.segment('turn', async () => {
      await check('Firing,Firing,Firing');
      await move(42, 5300);
    });
    await video.segment('switch', async () => {
      await move(99, 7100);
      await check('Cutoff,Firing,On reserve');
    });
    await video.segment('return', async () => {
      await move(130, 2500);
      await check('Cutoff,Firing,Firing');
      await move(280, 3500);
      await check('Firing,Firing,Firing');
    });
    await video.segment('brake', async () => {
      await page.click('[data-drive=brake]');
      frame = 0;
      await move(146, 6500);
      await check('Cutoff,Firing,On reserve');
    });
    await video.segment('empty', async () => {
      await move(180, 1200);
      await check('Cutoff,Firing,Cutoff');
      await video.hold(1400);
      await move(329, 2900);
      await check('Firing,Firing,Firing');
    });
    await video.segment('larger', async () => {
      await page.selectOption('#size', '2');
      frame = 0;
      await move(184, 4100);
      await check('Cutoff,Firing,On reserve');
      await move(329, 3000);
      await check('Firing,Firing,Firing');
      if (await page.locator('.out').last().innerText() !== '0.00 s off') throw Error('Lost thrust');
      await video.hold(650);
    });
  },
});
