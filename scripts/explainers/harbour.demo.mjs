import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const route = '/web/harbour.html';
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
  segments: ['street','storm','sail','ship'].map(id => ({
    id, audio: '../../artifacts/videos/harbour/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    for (const [id,tab,seconds,min] of [
      ['street','Tornado',8,8],['storm','Storm',6,4],['sail','Sailboat',10,12],['ship','Airship',8,22],
    ]) {
      await video.segment(id, async () => {
        if (id!=='street') await video.click(page.getByRole('button',{name:tab,exact:true}));
        if (id==='sail') await page.check('#vectors');
        await video.click(page.locator('#play'));
        const until = s => page.waitForFunction(limit => parseFloat(document.getElementById('time').textContent)>=limit,s);
        if (id==='sail') {
          await until(3);
          await page.uncheck('#vectors');
        }
        await until(seconds);
        const read = await page.evaluate(() => ['result','result2'].map(k=>parseFloat(document.getElementById(k).textContent)));
        if (!(read[0]>=min) || (id==='street' && !(read[1]>3))) throw Error(tab+' failed '+read);
      });
    }
  },
});
