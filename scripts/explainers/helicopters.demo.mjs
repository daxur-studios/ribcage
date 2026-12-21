// Plan 039, phase 39.10: the rotors page recorded. Each segment checks the page reached the state its
// narration describes before it ends.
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
  segments: ['wash', 'cut', 'tandem', 'blast', 'lowpass', 'crash'].map((id) => ({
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
    const shattered = () => page.waitForFunction(() => document.getElementById('spin').textContent === 'Shattered', null, { timeout: 60000 });
    /** Runs on for some seconds of the scene's own time. */
    const further = async (seconds) => until('time', await read('time') + seconds);
    await video.segment('wash', async () => {
      await click('play');
      await until('time', 1);
      if (await read('wash') < 50) throw Error('No wash at lift-off');
      await until('time', 6);
      if (await read('height') < 8) throw Error('Not climbing');
    });
    await video.segment('cut', async () => {
      await click('cut');
      await shattered();
      await further(2);
      if (await read('breaks') < 5) throw Error('The crash broke too little');
    });
    await video.segment('tandem', async () => {
      await click('tandem');
      await click('play');
      await until('time', 5);
      await click('cut');
      await shattered();
      await further(2);
      if (await read('breaks') < 5) throw Error('The crash broke too little');
    });
    await video.segment('blast', async () => {
      await click('blast');
      await click('play');
      await until('time', 7);
      if (await read('wash') < 100) throw Error('No propeller blast');
    });
    await video.segment('lowpass', async () => {
      await click('lowpass');
      await click('play');
      await shattered();
      await further(1.5);
    });
    await video.segment('crash', async () => {
      await click('crash');
      await click('play');
      await shattered();
      await until('time', 6.5);
      if (await read('breaks') < 15) throw Error('The plane did not break up');
    });
  },
});
