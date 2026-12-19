import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const route = '/web/parafoil.html';
export default defineVideo({
  baseURL: 'http://127.0.0.1:5196',
  viewport: { width: 1280, height: 760 },
  captureFps: 15,
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs',import.meta.url)), '5196'],
    url: 'http://127.0.0.1:5196' + route,
    reuseExistingServer: false,
  },
  segments: ['brakes','glide','pull','speed'].map(id => ({
    id, audio: '../../artifacts/videos/flare/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const finish = async () => {
      await page.waitForFunction(() => document.querySelector('#play').textContent === 'Fly again');
      return page.evaluate(() => ['climb','speed'].map(id => parseFloat(document.getElementById(id).textContent)));
    };
    await video.segment('brakes', async () => {
      await page.keyboard.down('b');
      await page.waitForFunction(() => document.querySelector('#pull').textContent === '50%' &&
        parseFloat(document.querySelector('#speed').textContent) < 12);
      await page.keyboard.up('b');
      await video.hold(800);
    });
    await video.segment('glide', async () => {
      await page.keyboard.press('r');
      await page.selectOption('#camera','Side');
      await video.click(page.locator('#play'));
      const [vertical,speed] = await finish();
      if (!(vertical < -4.5 && speed > 13)) throw Error('Unexpected glide');
      await video.hold(1500);
    });
    await video.segment('pull', async () => {
      await video.click(page.locator('#play'));
      await page.waitForFunction(() => parseFloat(document.querySelector('#alt').textContent) <= 6.9 &&
        document.querySelector('#play').textContent === 'Pause');
      await page.keyboard.down('ArrowDown');
      const [vertical,speed] = await finish();
      await page.keyboard.up('ArrowDown');
      if (!(vertical > -2 && speed < 11 && speed > 6)) throw Error('Missed flare');
    });
    await video.segment('speed', async () => { await video.hold(4100); });
  },
});
