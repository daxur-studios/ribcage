// Purpose: record the catch tower explainer short (plan 014, phase 14.8).
// The page is web/explainers/catch.html, replaying the engine's own frames.
// Usage: node scripts/explainers/run.mjs catch
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here.
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/explainers/catch/audio/';
const HOLD = [11000, 14000, 14000, 14000, 12000, 9000];
const IDS = ['intro', 'stock', 'full', 'over', 'shove', 'close'];

export default defineVideo({
  baseURL: 'http://127.0.0.1:5184',
  viewport: { width: 720, height: 1280 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5184'],
    url: 'http://127.0.0.1:5184/web/explainers/catch.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/explainers/catch.html');
    await page.waitForFunction(() => window.__explainerReady === true);
  },
  async run({ page, video }) {
    for (let i = 0; i < IDS.length; i++) {
      await page.evaluate((phase) => window.showPhase(phase), i);
      await video.segment(IDS[i], async () => { await video.hold(HOLD[i]); });
    }
  },
});
