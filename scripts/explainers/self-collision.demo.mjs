// Purpose: record the self-collision short (plan 016, phase 16.8): the craft page's leg and wing scenes, each with
// self-collision off and then on, live in the page, with the core step time and self pair counts on its status line.
// Usage: node scripts/explainers/run.mjs selfcollision
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here; Chrome (channel 'chrome').
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/explainers/self-collision/audio/';
/** id, craft page query, the step the page stops at. */
const CASES = [
  ['legoff', 'scene=selfleg&self=0', 450],
  ['legon', 'scene=selfleg', 450],
  ['wingoff', 'scene=selfwing&self=0', 180],
  ['wingon', 'scene=selfwing', 180],
];
const IDS = ['intro', ...CASES.map((c) => c[0]), 'close'];

export default defineVideo({
  baseURL: 'http://127.0.0.1:5184',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5184'],
    url: 'http://127.0.0.1:5184/web/craft.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/craft.html?scene=selfleg&self=0&stopat=1');
    await page.waitForFunction(() => document.body.innerText.includes('Craft lab'));
  },
  async run({ page, video }) {
    await video.segment('intro', async () => { await video.hold(7000); });
    for (const [id, query, stop] of CASES) {
      await video.segment(id, async () => {
        await page.goto(`/web/craft.html?${query}&stopat=${stop}`);
        await page.waitForFunction((s) => document.body.innerText.includes(`step ${s}`), stop, { timeout: 120000 });
        await page.getByText('details', { exact: true }).evaluate((el) => { const d = el.closest('details'); if (d) d.open = true; });
        await video.hold(4000);
      });
    }
    await video.segment('close', async () => { await video.hold(12000); });
  },
});
