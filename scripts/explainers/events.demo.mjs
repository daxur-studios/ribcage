// Purpose: record the Events page demo (plan 024, phase 24.6): a crash replaying with the log
// filling, a filter and a vessel filter, sound turned on, and the replay-twice match.
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs events`); the
// segment holds until its clip has played.
// Usage: node scripts/explainers/run.mjs events
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here.
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/events/audio/';
const IDS = ['intro', 'play', 'filter', 'vessel', 'sound', 'twice', 'close'];
const URL_PATH = '/web/events.html?scene=catch-ram-crush&speed=0.5&paused=1';

export default defineVideo({
  baseURL: 'http://127.0.0.1:5186',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5186'],
    url: 'http://127.0.0.1:5186/web/events.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto(URL_PATH);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const ended = () => page.waitForFunction(() => /end of the recording/.test(document.getElementById('plain').textContent), null, { timeout: 60000 });
    await video.segment('intro', async () => { await video.hold(500); });
    await video.segment('play', async () => {
      await video.click(page.locator('#pause'));
      await ended();
    });
    await video.segment('filter', async () => {
      await video.click(page.locator('#kinds input[data-kind="1"]'));
      await video.click(page.locator('#kinds input[data-kind="2"]'));
      await video.click(page.locator('#minsize'));
      await page.keyboard.type('1000', { delay: 120 });
      await video.hold(800);
    });
    await video.segment('vessel', async () => {
      await video.click(page.locator('#vessel'));
      await page.selectOption('#vessel', '1');
      await video.hold(800);
    });
    await video.segment('sound', async () => {
      // Back to every impact, then sound on and the same crash again.
      await page.selectOption('#vessel', 'any');
      await video.click(page.locator('#sound'));
      await video.click(page.locator('#restart'));
      await ended();
    });
    await video.segment('twice', async () => {
      await video.click(page.locator('#twiceBtn'));
      await page.waitForFunction(() => document.getElementById('twice').dataset.match === 'true', null, { timeout: 60000 });
      await video.hold(1200);
    });
    await video.segment('close', async () => { await video.hold(500); });
  },
});
