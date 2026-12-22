// Plan 034, phase 34.8: engines blow into the shared air. The recorder runs the page's own frame loop
// once per captured frame, so a busy machine drops nothing. Each segment checks the page reached the
// state its narration describes.
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const route = '/web/helicopters.html';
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
  segments: ['chutes', 'pad', 'tandem'].map((id) => ({
    id, audio: '../../artifacts/videos/air-streams/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto(route + '?scene=chutes');
    await page.waitForFunction(() => !document.getElementById('play').disabled);
  },
  async run({ page, video }) {
    const click = (id) => video.click(page.locator('#' + id));
    const read = async (id) => parseFloat(await page.locator('#' + id).textContent());
    const until = (id, min) => video.advanceUntil(async () => await read(id) >= min, { maxFrames: 1800, timeoutMs: 180000 });
    await video.segment('chutes', async () => {
      await click('play');
      await until('time', 3.1);
      // Falling in still air reads 34 N; in the blast, over 100 N.
      if (await read('wash') < 80) throw Error('The blast missed the parachute');
      await until('time', 6.5);
    });
    await video.segment('pad', async () => {
      await click('single');
      await click('play');
      await until('time', 1);
      if (await read('wash') < 50) throw Error('No wash at lift-off');
      await until('time', 6);
      if (await read('height') < 8) throw Error('Not climbing');
    });
    await video.segment('tandem', async () => {
      await click('tandem');
      await click('play');
      await until('time', 5);
      await click('cut');
      await video.advanceUntil(async () => await page.locator('#spin').textContent() === 'Shattered', { maxFrames: 1800, timeoutMs: 180000 });
      await until('time', await read('time') + 1.5);
    });
  },
});
