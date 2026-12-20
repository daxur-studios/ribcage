// Plan 038, phase 38.5: the helicopter page recorded. Each segment checks the page reached the
// state its narration describes before it ends.
import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const route = '/web/helicopters.html';
const baseURL = 'http://127.0.0.1:5197';
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 760 }, captureFps: 15,
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5197'],
    url: baseURL + route, reuseExistingServer: false,
  },
  segments: ['single', 'cut', 'drive', 'tandem', 'pylon'].map((id) => ({
    id, audio: '../../artifacts/videos/helicopters/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => !document.getElementById('play').disabled);
  },
  async run({ page, video }) {
    const click = (id) => video.click(page.locator('#' + id));
    const read = async (id) => parseFloat(await page.locator('#' + id).textContent());
    const until = (id, min) => page.waitForFunction(([id, min]) => parseFloat(document.getElementById(id).textContent) >= min, [id, min], { timeout: 60000 });
    async function hover(seconds) {
      await click('play');
      await until('time', seconds);
      if (await read('height') < 9 || await read('tilt') > 5) throw Error('Not hovering');
    }
    await video.segment('single', async () => { await hover(10); });
    await video.segment('cut', async () => {
      await click('cut');
      const at = await read('time');
      await until('tilt', 30);
      if (await read('breaks') < 1 || await read('time') > at + 3) throw Error('Tail cut did not upset it');
      await until('time', at + 6);
    });
    await video.segment('drive', async () => {
      await click('reset');
      await hover(9);
      await click('drive');
      const at = await read('time');
      await until('time', at + 7);
      if (await read('turned') < 180 || await read('height') < 8) throw Error('Tail rotor stop did not spin it');
    });
    await video.segment('tandem', async () => {
      await click('tandem');
      await hover(10);
    });
    await video.segment('pylon', async () => {
      await click('cut');
      const at = await read('time');
      await until('tilt', 45);
      if (await read('time') > at + 3) throw Error('Pylon cut did not pitch it over');
      await until('time', at + 5);
    });
  },
});
