// Plan 039, phase 39.10: the rotors page recorded. Each segment checks the page reached the state its
// narration describes before it ends. The recorder runs the page's own frame loop once per captured frame, so the
// scene moves only while frames are taken and a busy machine cannot drop any.
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const route = '/web/helicopters.html';
// Recordings can share the machine, so take a free port instead of a fixed one.
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = String(probe.address().port);
probe.close();
const baseURL = 'http://127.0.0.1:' + port;
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 760 }, captureFps: 30,
  captureMode: 'stepped', stepPageFrames: true,
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), port],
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
    const limits = { maxFrames: 1800, timeoutMs: 180000 };
    const until = (id, min) => video.advanceUntil(async () => await read(id) >= min, limits);
    const shattered = () => video.advanceUntil(async () => await page.locator('#spin').textContent() === 'Shattered', limits);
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
