// Purpose: record the Characters short (plan 028, phase 28.4): walkers on flat ground, a knock down
// and get up, a slope, rocks, the cat tossed, and an arm pulled off at its breaking pin.
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs characters`).
// Usage: node scripts/explainers/run.mjs characters
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here; Chrome (channel 'chrome').
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/characters/audio/';
const IDS = ['intro', 'knock', 'slope', 'rocks', 'cat', 'arm', 'close'];

export default defineVideo({
  baseURL: 'http://127.0.0.1:5188',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5188'],
    url: 'http://127.0.0.1:5188/web/characters.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/characters.html');
    await page.waitForFunction(() => typeof window.advance === 'function', null, { timeout: 60000 });
  },
  async run({ page, video }) {
    await video.segment('intro', async () => { await video.hold(6000); });
    await video.segment('knock', async () => {
      await video.click(page.locator('#knock'));
      await page.waitForFunction(() => /human: [^\n]*[1-9]\d* get-ups/.test(document.getElementById('plain').textContent), null, { timeout: 60000 });
      await video.hold(1500);
    });
    await video.segment('slope', async () => {
      await page.selectOption('#scene', 'slope');
      await video.hold(8000);
    });
    await video.segment('rocks', async () => {
      await page.selectOption('#scene', 'rocks');
      await video.hold(8000);
    });
    await video.segment('cat', async () => {
      await page.selectOption('#scene', 'flat');
      await page.selectOption('#follow', 'cat');
      await video.hold(1500);
      await video.click(page.locator('#toss'));
      await video.hold(4000);
    });
    await video.segment('arm', async () => {
      await page.selectOption('#follow', 'human');
      await page.selectOption('#who', 'human');
      await video.hold(1500);
      await video.click(page.locator('#pull'));
      await page.waitForFunction(() => /human: [^\n]*1 arms off/.test(document.getElementById('plain').textContent), null, { timeout: 60000 });
      await video.hold(3000);
    });
    await video.segment('close', async () => { await video.hold(500); });
  },
});
