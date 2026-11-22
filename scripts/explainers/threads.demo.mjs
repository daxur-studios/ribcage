// Purpose: record the "same bits, any thread" explainer short (plan 008, phases 8.1 to 8.11).
// The page is web/explainers/threads.html: a diagram of the measured runs, not footage of a sim.
// Value: the milestone's headline claim in about 40 seconds, with the real hash on screen.
// Usage: node scripts/explainers/run.mjs threads   (narrates, serves dist/, then records)
// Needs: STOP_MOTION_CLI (the stop-motion-ui bin) and STOP_MOTION_LIB (its lib/index.mjs) when the
// package is not installed here; both are local paths, so they are read from the environment
// rather than committed.
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/explainers/threads/audio/';
const HOLD = [8000, 8000, 10000, 11000, 6000];

export default defineVideo({
  baseURL: 'http://127.0.0.1:5183',
  viewport: { width: 720, height: 1280 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5183'],
    url: 'http://127.0.0.1:5183/web/explainers/threads.html',
    reuseExistingServer: true,
  },
  segments: [
    { id: 'intro', audio: A + 'intro.wav', narration: 'Sixteen hoppers land on sand. Each one is its own island, so each one can be solved on its own.', caption: '16 hoppers, 16 islands. Each solved on its own.' },
    { id: 'step', audio: A + 'step.wav', narration: 'One step packs each island into bytes, solves it anywhere, and merges the answers back in one fixed order.', caption: 'One step: pack, solve, merge in a fixed island order' },
    { id: 'lanes', audio: A + 'lanes.wav', narration: 'Run it on one lane, two, four or eight. The islands move between lanes. The numbers do not.', caption: '1, 2, 4 or 8 lanes. Copies cost 5.6 to 7.9% of a step.' },
    { id: 'hash', audio: A + 'hash.wav', narration: 'Six hundred steps later, every run ends on the same hash. Reversed, shuffled, natively or in the browser.', caption: '600 steps: 0x4e99db58a2cae94e on every run' },
    { id: 'close', audio: A + 'close.wav', narration: 'Same bits, every thread count. That is what lets the game use every core without ever changing the outcome.', caption: 'Same bits. Every thread count.' },
  ],
  async ready(page) {
    await page.goto('/web/explainers/threads.html');
    await page.waitForFunction(() => window.__explainerReady === true);
  },
  async run({ page, video }) {
    for (let i = 0; i < HOLD.length; i++) {
      await page.evaluate(phase => window.showPhase(phase), i);
      await video.segment(['intro', 'step', 'lanes', 'hash', 'close'][i], async () => { await video.hold(HOLD[i]); });
    }
  },
});
