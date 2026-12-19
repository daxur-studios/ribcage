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
  segments: ['approach','rise','turn'].map(id => ({
    id, audio: '../../artifacts/videos/parafoil/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    await page.selectOption('#weather','lift');
  },
  async run({ page, video }) {
    await video.segment('approach', async () => {
      await video.click(page.locator('#play'));
      await page.waitForFunction(() => document.querySelector('#play').textContent === 'Pause');
      await video.hold(7400);
    });
    await video.segment('rise', async () => {
      await page.waitForFunction(() => parseFloat(document.querySelector('#climb').textContent) > 1);
      await video.hold(4200);
    });
    await video.segment('turn', async () => {
      await page.keyboard.down('ArrowRight');
      await page.waitForFunction(() => parseInt(document.querySelector('#bearing').textContent) > 108);
      await page.keyboard.up('ArrowRight');
      await video.hold(4200);
    });
  },
});
